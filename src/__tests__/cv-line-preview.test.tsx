import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CvLinePreview from '@/pages/CvLinePreview';
import { EXAMPLE_CV } from '@/lib/cv-check-example';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const job = () => screen.getByLabelText('Job requirement');
const line = () => screen.getByLabelText('Your CV line');
const type = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const compare = () => fireEvent.click(screen.getByText('Compare wording'));

describe('local CV excerpt preview', () => {
  it('runs the real example on demand and clears both fields', () => {
    render(<CvLinePreview />);
    fireEvent.click(screen.getByText('Try an example'));
    expect(screen.getByRole('group')).toHaveFocus();
    expect(screen.getByRole('group')).toHaveTextContent('Fictional example · Partly covered');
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
    expect(screen.getByRole('group')).toHaveTextContent('Covered');
    expect(screen.getByRole('group')).not.toHaveTextContent('Fictional example');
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
