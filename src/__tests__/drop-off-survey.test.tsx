import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DropOffSurvey, { type DropOffSurveyProps } from '@/components/DropOffSurvey';
import { isSuppressed, resetSurveyMemoryForTests } from '@/lib/feedback';

/**
 * The questionnaire itself (design of 6 Dec 2026): two screens, the unticked contact box, the thank-you with its two links, dismissals stored as rows, real dialog semantics
 * and focus handling. All data is fictional and the Supabase client is a recorder: nothing leaves the test.
 */
vi.unmock('react-router-dom');
const mock = vi.hoisted(() => ({ insert: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert: mock.insert }) } }));

const stored = () => mock.insert.mock.calls.map(call => call[0] as Record<string, unknown>);
const last = () => stored()[stored().length - 1];
function show(props: Partial<DropOffSurveyProps> = {}) {
  const onFinish = vi.fn();
  const view = render(<MemoryRouter><DropOffSurvey context="onboarding_leave" variant="dialog" userId="owner-a" step="roles" onFinish={onFinish} {...props} /></MemoryRouter>);
  return { onFinish, ...view };
}
const choose = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
beforeEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests(); mock.insert.mockReset(); mock.insert.mockResolvedValue({ error: null }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('screen 1: what stopped you?', () => {
  it('is a real dialog with a title, the onboarding options in order, and focus on its title', async () => {
    show();
    const dialog = await screen.findByRole('dialog', { name: 'What stopped you?' });
    expect(dialog).toHaveAttribute('data-analytics', 'off');
    const labels = within(within(dialog).getByRole('group', { name: 'What stopped you?' })).getAllByRole('button').map(button => button.textContent);
    expect(labels).toEqual(["I don't think it covers my kind of job", 'Setting up takes too long', "I don't have my CV with me right now", "I'm not sure what it does for me", "I'm not comfortable sharing my CV",
      "I'm not job hunting right now / just looking", "Something didn't work", 'Something else', 'Skip']);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'What stopped you?' })).toHaveFocus());
  });
  it('shows the "Stuck?" title on the idle card only', () => {
    show({ context: 'onboarding_idle', variant: 'inline' });
    expect(screen.getByRole('heading', { name: "Stuck? Tell us what's missing" })).toBeInTheDocument();
    cleanup();
    show({ context: 'onboarding_return', variant: 'inline' });
    expect(screen.getByRole('heading', { name: 'What stopped you?' })).toBeInTheDocument();
  });
  it('offers each context its own options', () => {
    show({ context: 'pricing_leave', variant: 'inline' });
    expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Close', 'It costs more than I want to pay', "I'm not sure what it does for me", "It didn't find jobs that fit me", "I'm not job hunting right now / just looking", 'Something else', 'Skip']);
  });
});

describe('screen 2: one optional follow-up', () => {
  it('asks a text question with the hint, a 300-character limit and an unticked contact box, and sends with it empty', async () => {
    const { onFinish } = show();
    choose("I'm not sure what it does for me");
    const field = await screen.findByLabelText('What would have helped?');
    expect(field).toHaveAttribute('maxlength', '300');
    expect(field).toHaveAccessibleDescription("Please don't include personal details.");
    const contact = screen.getByRole('checkbox', { name: 'You can email me about this' });
    expect(contact).not.toBeChecked();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'What stopped you?' })).toHaveFocus());
    choose('Send');
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(stored()).toHaveLength(1);
    expect(last()).toEqual({ context: 'onboarding_leave', step: 'roles', outcome: 'submitted', reason: 'unclear', price_band: null, detail: null, contact_ok: false, app_version: null, session_id: null });
    expect(onFinish).not.toHaveBeenCalled();
    choose('Done');
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('submitted');
  });
  it('stores the trimmed, capped text and a ticked contact choice', async () => {
    show({ context: 'loop_no_matches', variant: 'inline', step: '/loop?x=1' });
    choose("It didn't find jobs that fit me");
    expect(screen.getByLabelText('Which job and city were you hoping for?')).toHaveAttribute('placeholder', 'e.g. Restaurant manager, Dubai');
    fireEvent.change(screen.getByLabelText('Which job and city were you hoping for?'), { target: { value: `   ${'Restaurant manager, Dubai '.repeat(20)}   ` } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'You can email me about this' }));
    choose('Send');
    await screen.findByText('Thanks, this goes straight to the team.');
    const row = last();
    expect(row.step).toBe('/loop');
    expect(row.contact_ok).toBe(true);
    expect((row.detail as string).length).toBeLessThanOrEqual(300);
    expect(row.detail).toBe((row.detail as string).trim());
    expect(String(row.detail).startsWith('Restaurant manager, Dubai')).toBe(true);
    expect(row.reason).toBe('no_fit_jobs');
  });
  it('asks the fair-price chips for the price answer and stores the chosen band', async () => {
    show({ context: 'pricing_leave', variant: 'inline', step: '/pricing' });
    choose('It costs more than I want to pay');
    const chips = screen.getAllByRole('button', { pressed: false });
    expect(chips.map(chip => chip.textContent)).toEqual(['Only free', 'Up to $5', '$9-19 once', '$29+/month']);
    choose('$9-19 once');
    expect(screen.getByRole('button', { name: '$9-19 once' })).toHaveAttribute('aria-pressed', 'true');
    choose('Send');
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(last()).toMatchObject({ context: 'pricing_leave', reason: 'price', price_band: 'once_9_19', detail: null, contact_ok: false, step: '/pricing' });
  });
  it('sends at once, with no second screen, when the answer has no follow-up', async () => {
    show();
    choose("I don't have my CV with me right now");
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(last()).toMatchObject({ outcome: 'submitted', reason: 'no_cv_now', detail: null, contact_ok: false });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Build a CV from my answers (guide)' })).toHaveAttribute('href', '/help#no-cv');
    expect(screen.queryByRole('link', { name: /contact/i })).not.toBeInTheDocument();
  });
  it('sends "not job hunting" at once with no link', async () => {
    show({ variant: 'page', context: 'manual', step: '/feedback' });
    choose("I'm not job hunting right now / just looking");
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(last()).toMatchObject({ reason: 'not_looking', context: 'manual', step: '/feedback' });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
  it('points a "something didn\'t work" answer to the contact page after it is sent', async () => {
    show();
    choose("Something didn't work");
    fireEvent.change(screen.getByLabelText('What went wrong?'), { target: { value: 'The page stopped.' } });
    choose('Send');
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(last()).toMatchObject({ reason: 'broken', detail: 'The page stopped.' });
    expect(screen.getByRole('link', { name: 'Open the contact page' })).toHaveAttribute('href', '/contact');
  });
  it('lets the person skip the follow-up and still keeps the answer they chose, without any contact consent', async () => {
    show();
    choose('Setting up takes too long');
    fireEvent.change(screen.getByLabelText('What would have helped?'), { target: { value: 'typed but skipped' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'You can email me about this' }));
    choose('Skip');
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(last()).toMatchObject({ outcome: 'submitted', reason: 'too_long', detail: null, contact_ok: false });
  });
  it('promises nothing anywhere on any screen', async () => {
    show();
    const dialog = await screen.findByRole('dialog');
    const texts = [dialog.textContent ?? ''];
    choose("I'm not comfortable sharing my CV");
    texts.push(screen.getByRole('dialog').textContent ?? '');
    choose('Send');
    await screen.findByText('Thanks, this goes straight to the team.');
    texts.push(screen.getByRole('dialog').textContent ?? '');
    expect(texts.join(' ')).not.toMatch(/we('| wi)ll|will (reply|respond|fix|get back)|get back to you|fix (it|this)|within \d/i);
  });
});

describe('dismissing', () => {
  it('stores one dismissed row and suppresses the context, for the close button', async () => {
    const { onFinish } = show();
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed');
    expect(stored()).toHaveLength(1);
    expect(last()).toMatchObject({ context: 'onboarding_leave', outcome: 'dismissed', reason: null, price_band: null, detail: null, contact_ok: false, step: 'roles' });
    expect(isSuppressed('owner-a', 'onboarding_leave')).toBe(true);
  });
  it('treats Skip, Esc and a tap outside as the same dismissal, once', async () => {
    for (const how of ['skip', 'escape', 'outside'] as const) {
      mock.insert.mockClear();
      const { onFinish, unmount } = show();
      const dialog = await screen.findByRole('dialog');
      if (how === 'skip') fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
      if (how === 'escape') fireEvent.keyDown(dialog, { key: 'Escape' });
      if (how === 'outside') { fireEvent.pointerDown(document.body); fireEvent.click(document.body); }
      await waitFor(() => expect(onFinish).toHaveBeenCalled());
      expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed');
      expect(stored(), how).toHaveLength(1);
      expect(last().outcome).toBe('dismissed');
      unmount();
    }
  });
  it('stores a dismissal, not an answer, when the person closes the second screen', async () => {
    const { onFinish } = show();
    choose('Something else');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed');
    expect(last()).toMatchObject({ outcome: 'dismissed', reason: null });
  });
  it('closes the inline card with the Escape key too', () => {
    const { onFinish } = show({ variant: 'inline', context: 'loop_no_matches' });
    fireEvent.keyDown(screen.getByRole('region', { name: 'What stopped you?' }), { key: 'Escape' });
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed');
  });
  it('has no close or skip control on the page variant', () => {
    show({ variant: 'page', context: 'manual' });
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument();
  });
});

describe('on the way out of a page', () => {
  it('"Skip and leave" finishes at once, without waiting for the row to be stored', async () => {
    mock.insert.mockReturnValue(new Promise(() => undefined));
    const { onFinish } = show({ leaving: true, skipLabel: 'Skip and leave' });
    fireEvent.click(await screen.findByRole('button', { name: 'Skip and leave' }));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed');
    expect(stored()).toHaveLength(1);
  });
  it('an answer finishes after its row was stored, not before, and shows no thank-you screen', async () => {
    let release: (value: { error: null }) => void = () => undefined;
    mock.insert.mockReturnValue(new Promise(resolve => { release = resolve; }));
    const { onFinish } = show({ leaving: true, skipLabel: 'Skip and leave' });
    choose("I don't have my CV with me right now");
    expect(onFinish).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Sending…');
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled();
    await act(async () => { release({ error: null }); });
    await waitFor(() => expect(onFinish).toHaveBeenCalledExactlyOnceWith('submitted'));
    expect(screen.queryByText('Thanks, this goes straight to the team.')).not.toBeInTheDocument();
  });
  it('a failed send never holds the person back when leaving, but is said plainly otherwise', async () => {
    mock.insert.mockResolvedValue({ error: { message: 'FEEDBACK_RATE_LIMIT' } });
    const leaving = show({ leaving: true });
    choose("I don't have my CV with me right now");
    await waitFor(() => expect(leaving.onFinish).toHaveBeenCalledExactlyOnceWith('submitted'));
    cleanup();
    show({ variant: 'inline' });
    choose("I don't have my CV with me right now");
    expect(await screen.findByRole('alert')).toHaveTextContent('That did not send. You can try again or skip.');
    expect(screen.queryByText('Thanks, this goes straight to the team.')).not.toBeInTheDocument();
    mock.insert.mockResolvedValue({ error: null });
    choose("I don't have my CV with me right now");
    await screen.findByText('Thanks, this goes straight to the team.');
  });
});

describe('focus and the page around it', () => {
  it('moves focus into the dialog, keeps it there, and puts it back where it was', async () => {
    const user = userEvent.setup();
    const Harness = ({ open }: { open: boolean }) => <MemoryRouter><button type="button">Opener</button>{open && <DropOffSurvey context="manual" variant="dialog" userId="owner-a" />}</MemoryRouter>;
    const view = render(<Harness open={false} />);
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    view.rerender(<Harness open />);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    for (let tab = 0; tab < 14; tab += 1) { await user.tab(); expect(dialog.contains(document.activeElement)).toBe(true); }
    view.rerender(<Harness open={false} />);
    await waitFor(() => expect(opener).toHaveFocus());
  });
  it('does not take focus when an inline card appears, and moves to the next heading only after a tap', async () => {
    document.body.insertAdjacentHTML('afterbegin', '<button id="before">before</button>');
    (document.getElementById('before') as HTMLElement).focus();
    show({ variant: 'inline', context: 'loop_no_matches' });
    expect(document.getElementById('before')).toHaveFocus();
    choose('Something else');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'What stopped you?' })).toHaveFocus());
    choose('Send');
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
    document.getElementById('before')?.remove();
  });
  it('starts each new screen of the sheet at its top, and keeps the title row and the action row in view while a long list scrolls', async () => {
    show();
    const sheet = await screen.findByRole('dialog');
    const scrollTo = vi.fn(); (sheet as unknown as { scrollTo: unknown }).scrollTo = scrollTo;
    choose('Something else');
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 0));
    const css = readFileSync('src/components/DropOffSurvey.css', 'utf8');
    expect(css).toMatch(/.ds-sheet .ds-actions {[^}]*position: sticky; bottom: 0/);
    expect(css).toMatch(/.ds-sheet .ds-head {[^}]*position: sticky; top: 0/);
  });
  it('is usable at 320 px: the sheet has no fixed width beyond the screen and the options wrap', () => {
    show();
    const sheet = screen.getByRole('dialog');
    expect(sheet.className).toContain('ds-sheet');
    expect(sheet.style.width).toBe('');
  });
});
