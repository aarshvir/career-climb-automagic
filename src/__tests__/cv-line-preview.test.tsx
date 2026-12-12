import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CvLinePreview from '@/pages/CvLinePreview';
import { EXAMPLE_CV } from '@/lib/cv-check-example';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const job = () => screen.getByLabelText('Job requirement');
const line = () => screen.getByLabelText('Your CV line');
const type = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const compare = () => fireEvent.click(screen.getByText('Compare wording'));

describe('local CV excerpt preview', () => {
  it('shows the words in each excerpt instead of an internal synonym such as produce', () => {
    render(<CvLinePreview />);
    type(job(), 'Prepare weekly sales reports.');
    type(line(), 'Prepared the weekly sales report in Excel.');
    compare();
    expect(screen.getByRole('group', { name: 'Covered' })).toHaveFocus();
    fireEvent.click(screen.getByText('Shared terms (4)'));
    const table = screen.getByRole('table', { name: 'Wording compared' });
    expect(within(table).getAllByRole('row').map(row =>
      Array.from(row.children, cell => cell.textContent))).toEqual([
      ['Job', 'CV line'], ['Prepare', 'Prepared'], ['weekly', 'weekly'], ['sales', 'sales'], ['reports', 'report'],
    ]);
    expect(table).not.toHaveTextContent(/produce|excel/i);
  });
  it.each([
    ['Build Python dashboards.', 'Built Python dashboards.', 'Build', 'Built'],
    ['Experience using Power BI.', 'I used PowerBI and Excel.', 'Power BI', 'PowerBI'],
    ['Experience with AWS.', 'I use Amazon Web Services.', 'AWS', 'Amazon Web Services'],
    ['Experience with JS.', 'I use JavaScript.', 'JS', 'JavaScript'],
    ['Experience with C++.', 'I use C++.', 'C++', 'C++'],
    ['Lead the forecasting process.', 'Supported demand-forecasting projects.', 'forecasting', 'forecasting'],
  ])('keeps source forms for %s', (requirement, cv, left, right) => {
    render(<CvLinePreview />);
    type(job(), requirement);
    type(line(), cv);
    compare();
    fireEvent.click(screen.getByText(/Shared terms/));
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row').map(row =>
      Array.from(row.children, cell => cell.textContent))).toContainEqual([left, right]);
  });
  it('explains the shared word forms in the example without upgrading the evidence', () => {
    render(<CvLinePreview />);
    fireEvent.click(screen.getByText('Try an example'));
    const terms = screen.getByText('Shared terms (1)').closest('details')!;
    expect(terms.open).toBe(false);
    expect(terms.closest('[data-analytics="off"]')).toBeTruthy();
    fireEvent.click(screen.getByText('Shared terms (1)'));
    expect(terms.open).toBe(true);
    expect(within(terms).getByText('forecast')).toBeVisible();
    expect(terms).toHaveTextContent(/word forms/);
    expect(terms).not.toHaveTextContent(/\blead\b/);
    expect(screen.getByRole('group', { name: /Partly covered/ })).toHaveTextContent('Partly covered');
    fireEvent(window, new Event('pagehide'));
    expect(screen.queryByText(/Shared terms/)).toBeNull();
  });
  it('does not count repeated terms twice and drops them on edit, no evidence or clear', () => {
    vi.stubGlobal('fetch', vi.fn());
    render(<CvLinePreview />);
    type(job(), 'Experience with SQL.');
    type(line(), 'I use SQL and write SQL queries.');
    compare();
    const details = screen.getByText('Shared terms (1)').closest('details')!;
    fireEvent.click(screen.getByText('Shared terms (1)'));
    expect(within(details).getAllByText('SQL')).toHaveLength(2);
    expect(within(details).getByRole('table')).toBeVisible();
    type(line(), 'Prepared a budget report.');
    expect(screen.queryByText(/Shared terms/)).toBeNull();
    compare();
    expect(screen.getByRole('group')).toHaveTextContent('Not shown in your CV');
    expect(screen.queryByText(/Shared terms/)).toBeNull();
    type(line(), 'I use SQL.');
    compare();
    expect(screen.getByText('Shared terms (1)').closest('details')!.open).toBe(false);
    fireEvent.click(screen.getByText('Clear'));
    expect(screen.queryByText(/Shared terms/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('runs the real example on demand and clears both fields', () => {
    render(<CvLinePreview />);
    fireEvent.click(screen.getByText('Try an example'));
    const result = screen.getByRole('group', { name: 'Fictional example · Partly covered' });
    expect(result).toHaveFocus();
    expect(result).toHaveTextContent('Fictional example · Partly covered');
    expect(line()).toHaveValue(EXAMPLE_CV.split('\n')[3]);
    fireEvent.click(screen.getByText('Clear'));
    expect(job()).toHaveFocus();
    expect(job()).toHaveValue('');
    expect(line()).toHaveValue('');
    expect(screen.queryByRole('group')).toBeNull();
  });
  it('uses the entered text locally, excludes the preview from tracking and drops stale results', () => {
    vi.stubGlobal('fetch', vi.fn());
    const { container } = render(<CvLinePreview />);
    type(job(), 'Prepare monthly reports for department heads.');
    type(line(), EXAMPLE_CV.split('\n')[2]);
    expect(screen.queryByText('Try an example')).toBeNull();
    compare();
    const result = screen.getByRole('group', { name: 'Covered' });
    expect(result).toHaveTextContent('Covered');
    expect(result).not.toHaveTextContent('Fictional example');
    expect(container.querySelector('form')).toBeNull();
    for (const el of container.querySelectorAll('textarea,button,[role=group]')) expect(el.closest('[data-analytics="off"]')).toBeTruthy();
    type(job(), 'Experience with SQL.');
    expect(screen.queryByRole('group')).toBeNull();
    compare();
    expect(screen.getByRole('group')).toHaveTextContent('Not shown in your CV');
    type(line(), 'Changed');
    expect(screen.queryByRole('group')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('asks for both excerpts and refuses to silently pick one of several requirements', () => {
    render(<CvLinePreview />);
    compare();
    expect(job()).toHaveFocus();
    type(job(), 'Experience with SQL.\nLead the forecasting process.');
    compare();
    expect(line()).toHaveFocus();
    type(line(), 'Prepared reports.');
    compare();
    expect(screen.getByRole('alert')).toHaveTextContent('one short English requirement');
    expect(job()).toHaveFocus();
  });
  it('clears the preview on page hide', () => {
    render(<CvLinePreview />);
    fireEvent.click(screen.getByText('Try an example'));
    fireEvent(window, new Event('pagehide'));
    expect(line()).toHaveValue('');
    expect(job()).toHaveValue('');
    expect(screen.queryByRole('group')).toBeNull();
  });
});
