import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DropOffSurvey, { type DropOffSurveyProps } from '@/components/DropOffSurvey';
import { FEEDBACK_REASONS, JOB_FAMILIES, isSuppressed, reasonLabel, resetSurveyMemoryForTests } from '@/lib/feedback';

/**
 * The questionnaire itself (design of 6 Dec 2026, corrected after review): fixed choices only, a second screen for some answers, the unticked contact box, the
 * thank-you with its links, dismissals stored as blank rows, and writes that never hold the person. All data is fictional and the Supabase client is a recorder:
 * nothing leaves the test.
 */
vi.unmock('react-router-dom');
const mock = vi.hoisted(() => ({ insert: vi.fn(), sessionUser: 'owner-a' as string | null }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert: mock.insert }), auth: { getSession: () => Promise.resolve({ data: { session: mock.sessionUser ? { user: { id: mock.sessionUser } } : null } }) } } }));

const DAY = 86_400_000;
const stored = () => mock.insert.mock.calls.map(call => call[0] as Record<string, unknown>);
const last = () => stored()[stored().length - 1];
function show(props: Partial<DropOffSurveyProps> = {}) {
  const onFinish = vi.fn();
  const view = render(<MemoryRouter><DropOffSurvey context="onboarding_leave" variant="dialog" userId="owner-a" step="roles" onFinish={onFinish} {...props} /></MemoryRouter>);
  return { onFinish, ...view };
}
const choose = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const THANKS = 'Thanks, this goes straight to the team.';
beforeEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests(); mock.insert.mockReset(); mock.insert.mockResolvedValue({ error: null }); mock.sessionUser = 'owner-a'; });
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
  it('shows the one-line note only on the card that appears on a page the person did not ask for', () => {
    show({ variant: 'inline', note: 'Optional. You can ignore this card.' });
    expect(screen.getByText('Optional. You can ignore this card.')).toBeInTheDocument();
    cleanup();
    show({ variant: 'inline' });
    expect(screen.queryByText(/ignore this/)).not.toBeInTheDocument();
  });
});

describe('screen 2: fixed choices only', () => {
  it('has no free-text field on any screen for any answer', async () => {
    for (const reason of FEEDBACK_REASONS) {
      const { unmount } = show({ context: 'manual', variant: 'inline' });
      choose(reasonLabel(reason, 'manual'));
      await waitFor(() => expect(screen.getByRole('heading')).toBeInTheDocument());
      expect(screen.queryAllByRole('textbox'), reason).toHaveLength(0);
      expect(document.querySelector('textarea, input[type="text"], input:not([type])'), reason).toBeNull();
      unmount(); mock.insert.mockClear();
    }
  });
  it('"no fit" asks the eight optional job-family chips and the unticked contact choice, and sends with neither', async () => {
    const { onFinish } = show();
    choose("I don't think it covers my kind of job");
    const group = await screen.findByRole('group', { name: /What kind of job were you hoping for\? \(optional\)/ });
    expect(within(group).getAllByRole('button').map(chip => chip.textContent)).toEqual(JOB_FAMILIES.map(item => item.label));
    expect(within(group).getAllByRole('button').every(chip => chip.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(screen.getByRole('checkbox', { name: 'You can email me a reply about this answer' })).not.toBeChecked();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'What stopped you?' })).toHaveFocus());
    choose('Send');
    await screen.findByText(THANKS);
    expect(stored()).toHaveLength(1);
    expect(last()).toMatchObject({ context: 'onboarding_leave', step: 'roles', outcome: 'submitted', reason: 'no_fit_jobs', price_band: null, job_family: null, contact_ok: false, app_version: null, session_id: null });
    expect(last().submission_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Object.keys(last()).sort()).toEqual(['app_version', 'contact_ok', 'context', 'job_family', 'outcome', 'price_band', 'reason', 'session_id', 'step', 'submission_id', 'user_id']);
    expect(last().user_id).toBe('owner-a');
    expect(onFinish).not.toHaveBeenCalled();
    choose('Done');
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('submitted');
  });
  it('stores the chosen job family and a ticked contact choice; a chip can be unpicked', async () => {
    show({ context: 'loop_no_matches', variant: 'inline', step: '/loop?x=1' });
    choose("It didn't find jobs that fit me");
    choose('Healthcare');
    expect(screen.getByRole('button', { name: 'Healthcare' })).toHaveAttribute('aria-pressed', 'true');
    choose('Tech / IT');
    expect(screen.getByRole('button', { name: 'Healthcare' })).toHaveAttribute('aria-pressed', 'false');
    choose('Tech / IT');
    expect(screen.getByRole('button', { name: 'Tech / IT' })).toHaveAttribute('aria-pressed', 'false');
    choose('Admin / HR');
    fireEvent.click(screen.getByRole('checkbox', { name: 'You can email me a reply about this answer' }));
    choose('Send');
    await screen.findByText(THANKS);
    expect(last()).toMatchObject({ step: '/loop', reason: 'no_fit_jobs', job_family: 'admin_hr', price_band: null, contact_ok: true });
  });
  it('asks the fair-price chips for the price answer and stores the chosen band', async () => {
    show({ context: 'pricing_leave', variant: 'inline', step: '/pricing' });
    choose('It costs more than I want to pay');
    expect(screen.getAllByRole('button', { pressed: false }).map(chip => chip.textContent)).toEqual(['Only free', 'Up to $5', '$9-19 once', '$29+/month']);
    choose('$9-19 once');
    expect(screen.getByRole('button', { name: '$9-19 once' })).toHaveAttribute('aria-pressed', 'true');
    choose('Send');
    await screen.findByText(THANKS);
    expect(last()).toMatchObject({ context: 'pricing_leave', reason: 'price', price_band: 'once_9_19', job_family: null, contact_ok: false, step: '/pricing' });
  });
  it('shows only the contact choice, with Send and Skip, for unclear, trust, too long, something didn\'t work and something else', async () => {
    for (const reason of ['unclear', 'trust', 'too_long', 'broken', 'other'] as const) {
      const { unmount } = show({ context: 'manual', variant: 'page' });
      choose(reasonLabel(reason, 'manual'));
      expect(screen.getByRole('checkbox', { name: 'You can email me a reply about this answer' }), reason).not.toBeChecked();
      expect(screen.getAllByRole('checkbox'), reason).toHaveLength(1);
      expect(screen.queryByRole('group', { name: /optional/ }), reason).not.toBeInTheDocument();
      expect(screen.getAllByRole('button').map(button => button.textContent), reason).toEqual(['Send', 'Skip']);
      fireEvent.click(screen.getByRole('checkbox'));
      choose('Send');
      await screen.findByText(THANKS);
      expect(last(), reason).toMatchObject({ outcome: 'submitted', reason, price_band: null, job_family: null, contact_ok: true });
      unmount(); mock.insert.mockClear();
    }
  });
  it('sends "no CV now" and "not job hunting" on one tap, with no second screen and no contact choice', async () => {
    show();
    choose("I don't have my CV with me right now");
    await screen.findByText(THANKS);
    expect(last()).toMatchObject({ outcome: 'submitted', reason: 'no_cv_now', price_band: null, job_family: null, contact_ok: false });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'How to build a first CV' })).toHaveAttribute('href', '/help#no-cv');
    expect(screen.queryByText(/Build a CV from my answers/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /contact/i })).not.toBeInTheDocument();
    cleanup(); mock.insert.mockClear();
    show({ variant: 'page', context: 'manual', step: '/feedback' });
    choose("I'm not job hunting right now / just looking");
    await screen.findByText(THANKS);
    expect(last()).toMatchObject({ reason: 'not_looking', context: 'manual', step: '/feedback', contact_ok: false });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
  it('points a "something didn\'t work" answer to the contact page after it is sent', async () => {
    show();
    choose("Something didn't work");
    choose('Send');
    await screen.findByText(THANKS);
    expect(last()).toMatchObject({ reason: 'broken', contact_ok: false });
    expect(screen.getByRole('link', { name: 'Open the contact page' })).toHaveAttribute('href', '/contact');
  });
  it('lets the person skip the second screen: the reason alone is stored, with no chip and no contact consent, and the card closes at once', async () => {
    const { onFinish } = show({ variant: 'inline' });
    choose("I don't think it covers my kind of job");
    choose('Finance / accounting');
    fireEvent.click(screen.getByRole('checkbox'));
    choose('Skip');
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('submitted');
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(last()).toMatchObject({ outcome: 'submitted', reason: 'no_fit_jobs', job_family: null, price_band: null, contact_ok: false });
  });
  it('on the feedback page Skip sends the reason alone and shows the thank-you', async () => {
    show({ variant: 'page', context: 'manual' });
    choose('Something else');
    choose('Skip');
    await screen.findByText(THANKS);
    expect(last()).toMatchObject({ outcome: 'submitted', reason: 'other', contact_ok: false });
  });
  it('promises nothing anywhere on any screen', async () => {
    show();
    const dialog = await screen.findByRole('dialog');
    const texts = [dialog.textContent ?? ''];
    choose("I'm not comfortable sharing my CV");
    texts.push(screen.getByRole('dialog').textContent ?? '');
    choose('Send');
    await screen.findByText(THANKS);
    texts.push(screen.getByRole('dialog').textContent ?? '');
    expect(texts.join(' ')).not.toMatch(/we('| wi)ll|will (reply|respond|fix|get back)|get back to you|fix (it|this)|within \d/i);
  });
});

describe('dismissing', () => {
  it('stores one blank dismissed row and suppresses the context, for the close button', async () => {
    const { onFinish } = show();
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed');
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(last()).toMatchObject({ context: 'onboarding_leave', outcome: 'dismissed', reason: null, price_band: null, job_family: null, contact_ok: false, step: 'roles' });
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
      await waitFor(() => expect(stored(), how).toHaveLength(1));
      expect(last().outcome).toBe('dismissed');
      unmount();
    }
  });
  it('stores a dismissal, not an answer, when the person closes the second screen', async () => {
    const { onFinish } = show();
    choose('Something else');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed');
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(last()).toMatchObject({ outcome: 'dismissed', reason: null, contact_ok: false });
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
  it('gives each dismissal and each answer its own submission id', async () => {
    for (let round = 0; round < 2; round += 1) { const view = show(); fireEvent.click(await screen.findByRole('button', { name: 'Close' })); view.unmount(); await waitFor(() => expect(stored()).toHaveLength(round + 1)); }
    expect(new Set(stored().map(row => row.submission_id)).size).toBe(2);
  });
});

describe('a pending or stalled write never holds the person', () => {
  it('keeps Skip, Send and Close enabled while a write is pending, and Close finishes at once with nothing more written', async () => {
    mock.insert.mockReturnValue(new Promise(() => undefined));
    const { onFinish } = show();
    choose("I don't have my CV with me right now");
    expect(screen.getByRole('status')).toHaveTextContent('Sending…');
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed');
    await waitFor(() => expect(stored()).toHaveLength(1));
    await act(async () => { await Promise.resolve(); });
    expect(stored()).toHaveLength(1);
    expect(last()).toMatchObject({ outcome: 'submitted', reason: 'no_cv_now' });
  });
  it('keeps Send enabled on the second screen while pending, and a second tap sends nothing more (one request)', async () => {
    let release: (value: { error: null }) => void = () => undefined;
    mock.insert.mockReturnValue(new Promise(resolve => { release = resolve; }));
    show({ variant: 'inline' });
    choose('Something else');
    const send = screen.getByRole('button', { name: 'Send' });
    fireEvent.click(send); fireEvent.click(send); fireEvent.click(send);
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    await waitFor(() => expect(stored()).toHaveLength(1));
    await act(async () => { release({ error: null }); });
    await screen.findByText(THANKS);
    expect(stored()).toHaveLength(1);
  });
  it('Skip on the second screen while pending just closes: no second row', async () => {
    mock.insert.mockReturnValue(new Promise(() => undefined));
    const { onFinish } = show({ variant: 'inline' });
    choose('Something else');
    choose('Send');
    choose('Skip');
    expect(onFinish).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(stored()).toHaveLength(1));
    await act(async () => { await Promise.resolve(); });
    expect(stored()).toHaveLength(1);
  });
  it('a write that finishes after the card was closed is still remembered as answered for 30 days', async () => {
    let release: (value: { error: null }) => void = () => undefined;
    mock.insert.mockReturnValue(new Promise(resolve => { release = resolve; }));
    show({ variant: 'inline' });
    choose("I'm not job hunting right now / just looking");
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(isSuppressed('owner-a', 'onboarding_leave', Date.now() + 20 * DAY)).toBe(false);
    await act(async () => { release({ error: null }); });
    await waitFor(() => expect(isSuppressed('owner-a', 'onboarding_leave', Date.now() + 20 * DAY)).toBe(true));
  });
  it('after a failed send, closing does not write a contradicting dismissal', async () => {
    mock.insert.mockResolvedValue({ error: { message: 'offline' }, status: 0 });
    const { onFinish } = show({ variant: 'inline' });
    choose("I don't have my CV with me right now");
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(stored()).toHaveLength(1);
  });
});

/** The table as the migration makes it: an exact retry of a stored answer is skipped without an error; another field, or another owner's id, is a conflict; 10 new answers a day. */
function fakeTable(existing = 0) {
  const rows = new Map<string, Record<string, unknown>>();
  for (let index = 0; index < existing; index += 1) rows.set(`seed-${index}`, { submission_id: `seed-${index}` });
  const FIELDS = ['context', 'step', 'outcome', 'reason', 'price_band', 'job_family', 'contact_ok'];
  const receive = (row: Record<string, unknown>) => {
    const found = rows.get(row.submission_id as string);
    if (found) return FIELDS.every(key => found[key] === row[key]) ? { error: null } : { error: { code: 'P0001', message: 'FEEDBACK_SUBMISSION_CONFLICT' }, status: 400 };
    if (rows.size >= 10) return { error: { code: 'P0001', message: 'FEEDBACK_RATE_LIMIT' }, status: 400 };
    rows.set(row.submission_id as string, structuredClone(row));
    return { error: null };
  };
  const mine = () => [...rows.values()].filter(row => !String(row.submission_id).startsWith('seed-'));
  return { rows, receive, mine };
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const priceWithContact = () => { choose('It costs more than I want to pay'); choose('Up to $5'); fireEvent.click(screen.getByRole('checkbox')); };

describe('one answer has one identity and one payload', () => {
  it('freezes the answer when it is sent: the chips and the contact box become read-only, and a second tap on Send sends nothing', async () => {
    mock.insert.mockReturnValue(new Promise(() => undefined));
    show({ variant: 'inline', context: 'pricing_leave', step: '/pricing' });
    priceWithContact();
    choose('Send');
    await waitFor(() => expect(stored()).toHaveLength(1));
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('checkbox')).toBeChecked();
    for (const chip of screen.getAllByRole('button', { name: /Only free|Up to \$5|\$9-19 once|\$29\+\/month/ })) expect(chip).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Up to $5' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: 'Only free' })); choose('Send');
    await act(async () => { await Promise.resolve(); });
    expect(stored()).toHaveLength(1);
    expect(last()).toMatchObject({ reason: 'price', price_band: 'up_to_5', contact_ok: true });
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
  });
  it('a one-tap answer is frozen too: the options are read-only while it is pending', async () => {
    mock.insert.mockReturnValue(new Promise(() => undefined));
    show({ variant: 'inline' });
    choose("I don't have my CV with me right now");
    for (const option of document.querySelectorAll('.ds-option')) expect(option).toBeDisabled();
    expect(screen.getByRole('button', { name: "I don't have my CV with me right now" })).toHaveAttribute('aria-pressed', 'true');
  });
  it('says it could not confirm the save after the time limit, offers "Try again", and resends exactly the same row (the acknowledgement was lost; the row had landed)', async () => {
    vi.useFakeTimers();
    const table = fakeTable(); const requests: Array<Record<string, unknown>> = [];
    let held = true;
    mock.insert.mockImplementation(async (row: Record<string, unknown>) => { requests.push(structuredClone(row)); const answer = table.receive(row); if (requests.length === 1) await new Promise<void>(resolve => { const timer = setInterval(() => { if (!held) { clearInterval(timer); resolve(); } }, 50); }); return answer; });
    show({ variant: 'inline', context: 'pricing_leave', step: '/pricing' });
    priceWithContact(); choose('Send');
    await advance(10);
    expect(screen.getByRole('status')).toHaveTextContent('Sending…');
    await advance(6100);
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't confirm this was saved.");
    expect(screen.queryByText(THANKS)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeDisabled();   // the person cannot change the answer that may be stored
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    choose('Try again'); await advance(10);
    expect(screen.getByText(THANKS)).toBeInTheDocument();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(table.mine()).toHaveLength(1);
    expect(table.mine()[0]).toMatchObject({ contact_ok: true, price_band: 'up_to_5', reason: 'price' });
    held = false; await advance(100);
    expect(table.mine()).toHaveLength(1);
    expect(isSuppressed('owner-a', 'pricing_leave', Date.now() + 20 * DAY)).toBe(true);
  });
  it('arrival order two: the first request never lands before the retry, which stores the row; the first then arrives late and is replayed, so one row remains', async () => {
    vi.useFakeTimers();
    const table = fakeTable(); const requests: Array<Record<string, unknown>> = [];
    let late: (() => void) | null = null;
    mock.insert.mockImplementation(async (row: Record<string, unknown>) => {
      requests.push(structuredClone(row));
      if (requests.length === 1) { await new Promise<void>(resolve => { late = resolve; }); return table.receive(row); }
      return table.receive(row);
    });
    show({ variant: 'inline', context: 'pricing_leave', step: '/pricing' });
    priceWithContact(); choose('Send');
    await advance(6100);
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't confirm this was saved.");
    choose('Try again'); await advance(10);
    expect(screen.getByText(THANKS)).toBeInTheDocument();
    expect(table.mine()).toHaveLength(1);
    (late as unknown as () => void)(); await advance(10);
    expect(table.mine()).toHaveLength(1);
    expect(requests[1]).toEqual(requests[0]);
    expect(table.mine()[0].contact_ok).toBe(true);
  });
  it('the tenth answer of the day: a lost acknowledgement and an exact retry succeed at the limit, one row more', async () => {
    vi.useFakeTimers();
    const table = fakeTable(9); const requests: Array<Record<string, unknown>> = [];
    mock.insert.mockImplementation(async (row: Record<string, unknown>) => { requests.push(structuredClone(row)); const answer = table.receive(row); if (requests.length === 1) await new Promise(() => undefined); return answer; });
    show({ variant: 'inline', context: 'pricing_leave', step: '/pricing' });
    priceWithContact(); choose('Send');
    await advance(6100);
    expect(table.rows.size).toBe(10);
    choose('Try again'); await advance(10);
    expect(screen.getByText(THANKS)).toBeInTheDocument();
    expect(table.rows.size).toBe(10);
    expect(requests[1]).toEqual(requests[0]);
  });
  it('an eleventh distinct answer is a definite refusal: it says nothing was stored, offers no retry, and the person can close', async () => {
    const table = fakeTable(10);
    mock.insert.mockImplementation(async (row: Record<string, unknown>) => table.receive(row));
    const { onFinish } = show({ variant: 'inline', context: 'pricing_leave', step: '/pricing' });
    priceWithContact(); choose('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent('That was not saved. It was refused, so nothing was stored. You can close this.');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    expect(screen.queryByText(THANKS)).not.toBeInTheDocument();
    expect(table.mine()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(stored()).toHaveLength(1);
  });
  it('every definite refusal (check, privilege, rate limit, conflict, a duplicate key) is "not saved" with no retry, and is never thanked', async () => {
    for (const error of [{ code: '23514', message: 'check constraint' }, { code: '42501', message: 'row-level security' }, { code: 'P0001', message: 'FEEDBACK_RATE_LIMIT' }, { code: 'P0001', message: 'FEEDBACK_SUBMISSION_CONFLICT' }, { code: '23505', message: 'Unrelated uniqueness check' }]) {
      mock.insert.mockReset(); mock.insert.mockResolvedValue({ error, status: 400 });
      const { unmount } = show({ variant: 'inline' });
      choose("I don't have my CV with me right now");
      expect(await screen.findByRole('alert'), error.code + error.message).toHaveTextContent('That was not saved.');
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
      expect(screen.queryByText(THANKS)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
      expect(isSuppressed('owner-a', 'onboarding_leave', Date.now() + 20 * DAY)).toBe(false);
      unmount();
    }
  });
  it('a network error, a server error and a throw are unconfirmed: "Try again" resends the identical row and then thanks', async () => {
    for (const failure of [{ resolved: { error: { message: 'TypeError: Failed to fetch', code: '' }, status: 0 } }, { resolved: { error: { message: 'Bad Gateway', code: '' }, status: 502 } }, { thrown: new Error('offline') }]) {
      mock.insert.mockReset();
      const requests: Array<Record<string, unknown>> = [];
      mock.insert.mockImplementation(async (row: Record<string, unknown>) => { requests.push(structuredClone(row)); if (requests.length === 1) { if ('thrown' in failure) throw failure.thrown; return failure.resolved; } return { error: null }; });
      const { unmount } = show({ variant: 'inline', context: 'pricing_leave', step: '/pricing' });
      priceWithContact(); choose('Send');
      expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't confirm this was saved.");
      expect(screen.getByRole('checkbox')).toBeDisabled();
      choose('Try again');
      await screen.findByText(THANKS);
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
      unmount();
    }
  });
  it('a one-tap answer that could not be confirmed is retried with the identical row, and its options stay read-only', async () => {
    const requests: Array<Record<string, unknown>> = [];
    mock.insert.mockImplementation(async (row: Record<string, unknown>) => { requests.push(structuredClone(row)); return requests.length === 1 ? { error: { message: 'Bad Gateway' }, status: 502 } : { error: null }; });
    show({ variant: 'inline' });
    choose("I'm not job hunting right now / just looking");
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't confirm this was saved.");
    for (const option of document.querySelectorAll('.ds-option')) expect(option).toBeDisabled();
    choose('Try again');
    await screen.findByText(THANKS);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
  });
  it('Skip and Close stay available throughout and never write a second row; a pending write finishes in the background', async () => {
    mock.insert.mockResolvedValue({ error: { message: 'Bad Gateway' }, status: 502 });
    const { onFinish } = show({ variant: 'inline', context: 'pricing_leave' });
    priceWithContact(); choose('Send');
    await screen.findByRole('alert');
    choose('Skip');
    expect(onFinish).toHaveBeenCalledTimes(1);
    await act(async () => { await Promise.resolve(); });
    expect(stored()).toHaveLength(1);
  });
});

describe('one account only', () => {
  it('closes without sending anything when the signed-in account changes while the card is open', async () => {
    const onFinish = vi.fn();
    const view = render(<MemoryRouter><DropOffSurvey context="pricing_leave" variant="inline" userId="owner-a" step="/pricing" onFinish={onFinish} /></MemoryRouter>);
    choose('It costs more than I want to pay');
    view.rerender(<MemoryRouter><DropOffSurvey context="pricing_leave" variant="inline" userId="owner-b" step="/pricing" onFinish={onFinish} /></MemoryRouter>);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    await waitFor(() => expect(onFinish).toHaveBeenCalledExactlyOnceWith('dismissed'));
    expect(mock.insert).not.toHaveBeenCalled();
  });
  it('sends nothing, and says so, when the session already belongs to another account', async () => {
    mock.sessionUser = 'owner-b';
    show({ variant: 'inline' });
    choose("I don't have my CV with me right now");
    expect(await screen.findByRole('alert')).toHaveTextContent('That was not saved.');
    expect(mock.insert).not.toHaveBeenCalled();
    expect(isSuppressed('owner-a', 'onboarding_leave', Date.now() + 20 * DAY)).toBe(false);
  });
  it('sends nothing for a dismissal either when the session belongs to another account', async () => {
    mock.sessionUser = null;
    show({ variant: 'inline' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await act(async () => { await Promise.resolve(); });
    expect(mock.insert).not.toHaveBeenCalled();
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
  it('does not pull focus out of a field the person went to while a write was pending', async () => {
    let release: (value: { error: null }) => void = () => undefined;
    mock.insert.mockReturnValue(new Promise(resolve => { release = resolve; }));
    document.body.insertAdjacentHTML('afterbegin', '<input id="elsewhere" aria-label="elsewhere">');
    show({ variant: 'inline' });
    choose("I don't have my CV with me right now");
    (document.getElementById('elsewhere') as HTMLElement).focus();
    await act(async () => { release({ error: null }); });
    await screen.findByText(THANKS);
    expect(document.getElementById('elsewhere')).toHaveFocus();
    document.getElementById('elsewhere')?.remove();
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
