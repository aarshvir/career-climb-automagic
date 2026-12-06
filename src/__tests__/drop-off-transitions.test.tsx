import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DropOffSurvey from '@/components/DropOffSurvey';
import Feedback from '@/pages/Feedback';
import { resetSurveyMemoryForTests } from '@/lib/feedback';

/**
 * Round 3 (review of head 861a305), through the real /feedback page and the real card: a refusal never erases the doubt left by an earlier unconfirmed try; the standalone page has
 * a working way out that writes nothing more; and the write is bound to the person who answered, so a session that changed between the application's check and the outgoing
 * request is refused and nothing is stored under either account. The Supabase client is a recorder that models the table (signer check, exact replay, conflict, daily limit)
 * and the session; nothing leaves the test, all data is fictional.
 */
vi.unmock('react-router-dom');
type Reply = { error: unknown; status?: number };
const state = vi.hoisted(() => ({
  owner: 'fictional-a',                 // the account the app believes is signed in
  signer: 'fictional-a',                // the account the next request is actually signed with
  switchAfterCheck: null as string | null,   // the session changes to this account after the app's session check and before the request leaves
  calls: [] as Array<{ signer: string; row: Record<string, unknown> }>,
  handler: null as null | ((row: Record<string, unknown>, signer: string, index: number) => Promise<Reply> | Reply),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: state.owner }, loading: false }) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: {
      getSession: async () => {
        await new Promise(resolve => setTimeout(resolve, 0));
        const seen = state.signer;
        if (state.switchAfterCheck) { state.signer = state.switchAfterCheck; state.switchAfterCheck = null; }
        return { data: { session: { user: { id: seen } } } };
      },
    },
    from: () => ({ insert: async (row: Record<string, unknown>) => { const call = { signer: state.signer, row: structuredClone(row) }; state.calls.push(call); return state.handler ? state.handler(call.row, call.signer, state.calls.length - 1) : { error: null }; } }),
  },
}));

const THANKS = 'Thanks, this goes straight to the team.';
const UNCONFIRMED = "We couldn't confirm this was saved.";
const REFUSED = 'That was not saved. It was refused, so nothing was stored.';
const page = () => <HelmetProvider><MemoryRouter initialEntries={['/feedback?ctx=manual']}><Feedback /></MemoryRouter></HelmetProvider>;
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const FIELDS = ['context', 'step', 'outcome', 'reason', 'price_band', 'job_family', 'contact_ok'];
const refusal = (code: string, message: string, status = 400): Reply => ({ error: { code, message }, status });
/** The table as the migration makes it: refuses a request not signed by the row's own account, replays an exact retry, refuses a changed one, limits ten a day. */
function table(seed = 0) {
  const rows = new Map<string, { owner: string; row: Record<string, unknown> }>();
  for (let index = 0; index < seed; index += 1) rows.set(`seed-${index}`, { owner: 'fictional-a', row: { submission_id: `seed-${index}` } });
  const receive = (row: Record<string, unknown>, signer: string): Reply => {
    if (row.user_id !== signer) return refusal('42501', 'FEEDBACK_SIGNER_MISMATCH', 403);
    const found = rows.get(row.submission_id as string);
    if (found) return found.owner === signer && FIELDS.every(key => found.row[key] === row[key]) ? { error: null } : refusal('P0001', 'FEEDBACK_SUBMISSION_CONFLICT');
    if ([...rows.values()].filter(item => item.owner === signer).length >= 10) return refusal('P0001', 'FEEDBACK_RATE_LIMIT');
    rows.set(row.submission_id as string, { owner: signer, row });
    return { error: null };
  };
  const byOwner = (owner: string) => [...rows.values()].filter(item => item.owner === owner && !String(item.row.submission_id).startsWith('seed-')).map(item => item.row);
  return { rows, receive, byOwner };
}
/** Price answer with the reply permission ticked, up to the Send button. */
const pricePicked = () => { click(/costs more/); fireEvent.click(screen.getByRole('checkbox')); };
const settled = () => waitFor(() => expect(screen.queryByText(/sending…/i)).toBeNull());

beforeEach(() => { state.owner = 'fictional-a'; state.signer = 'fictional-a'; state.switchAfterCheck = null; state.calls = []; state.handler = null; resetSurveyMemoryForTests(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('uncertainty is sticky: a refusal proves only that the current request was refused', () => {
  it('first attempt refused: nothing was stored, and it says so', async () => {
    const db = table(10);
    state.handler = async (row, signer) => db.receive(row, signer);
    render(page());
    pricePicked(); click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED);
    expect(screen.getByRole('alert')).not.toHaveTextContent(UNCONFIRMED);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(state.calls).toHaveLength(1);
    expect(db.byOwner('fictional-a')).toHaveLength(0);
  });
  it.each([
    ['401 session expired', { error: { message: 'Session expired' }, status: 401 }],
    ['the daily limit', refusal('P0001', 'FEEDBACK_RATE_LIMIT')],
    ['a conflict', refusal('P0001', 'FEEDBACK_SUBMISSION_CONFLICT')],
    ['a privilege refusal', refusal('42501', 'new row violates row-level security policy', 403)],
    ['a signer mismatch', refusal('42501', 'FEEDBACK_SIGNER_MISMATCH', 403)],
    ['an unrelated duplicate key', refusal('23505', 'Unrelated uniqueness check', 409)],
  ] as Array<[string, Reply]>)('first attempt unconfirmed (the row landed, the acknowledgement was lost), then a refused retry (%s): it keeps "We couldn\'t confirm", never says nothing was stored, and the frozen answer stays', async (_name, refused) => {
    const db = table(); const received: unknown[] = [];
    state.handler = async (row, signer, index) => {
      if (index === 0) { received.push(structuredClone(row)); db.receive(row, signer); return { error: { message: 'Connection interrupted' }, status: 0 }; }
      return refused;
    };
    render(page());
    pricePicked(); click('Send');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(state.calls).toHaveLength(2));
    await settled();
    expect(received).toHaveLength(1);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(UNCONFIRMED);
    expect(alert).toHaveTextContent('The last try was refused, so we still cannot tell whether the first one went through.');
    expect(alert).not.toHaveTextContent(/nothing was stored|that was not saved/i);
    expect(screen.queryByText(THANKS)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Up to $5' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();      // a deliberate way out
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();   // an exact retry is still safe
    expect(state.calls[1].row).toEqual(state.calls[0].row);
    expect(db.byOwner('fictional-a')).toHaveLength(1);                        // the first answer is still there, with its permission
    expect(db.byOwner('fictional-a')[0]).toMatchObject({ contact_ok: true, reason: 'price' });
  });
  it('the doubt survives several refused retries, and an exact acknowledgement finally clears it: thanks, one row', async () => {
    const db = table();
    state.handler = async (row, signer, index) => {
      if (index === 0) { db.receive(row, signer); return { error: { message: 'Bad Gateway' }, status: 502 }; }
      if (index < 3) return { error: { message: 'Session expired' }, status: 401 };
      return db.receive(row, signer);
    };
    render(page());
    pricePicked(); click('Send');
    for (const attempt of [2, 3]) {
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(state.calls).toHaveLength(attempt));
      await settled();
      expect(screen.getByRole('alert')).toHaveTextContent(UNCONFIRMED);
      expect(screen.getByRole('alert')).not.toHaveTextContent(/nothing was stored|that was not saved/i);
    }
    click('Try again');
    expect(await screen.findByText(THANKS)).toBeInTheDocument();
    expect(state.calls).toHaveLength(4);
    expect(new Set(state.calls.map(call => JSON.stringify(call.row))).size).toBe(1);
    expect(db.byOwner('fictional-a')).toHaveLength(1);
    expect(db.byOwner('fictional-a')[0]).toMatchObject({ contact_ok: true });
  });
  it('the same holds for a one-tap answer on a card: unconfirmed, then a refused retry, keeps the doubt', async () => {
    state.handler = async (_row, _signer, index) => index === 0 ? { error: { message: 'Bad Gateway' }, status: 502 } : { error: { message: 'Session expired' }, status: 401 };
    render(<MemoryRouter><DropOffSurvey context="manual" variant="inline" userId="fictional-a" step="/x" /></MemoryRouter>);
    click("I don't have my CV with me right now");
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(state.calls).toHaveLength(2));
    await settled();
    expect(screen.getByRole('alert')).toHaveTextContent(UNCONFIRMED);
    expect(screen.getByRole('alert')).not.toHaveTextContent(/nothing was stored|that was not saved/i);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();
    for (const option of document.querySelectorAll('.ds-option')) expect(option).toBeDisabled();
  });
  it('a refusal on the first attempt of a one-tap answer on a card still says nothing was stored', async () => {
    state.handler = async () => refusal('P0001', 'FEEDBACK_RATE_LIMIT');
    render(<MemoryRouter><DropOffSurvey context="manual" variant="inline" userId="fictional-a" step="/x" /></MemoryRouter>);
    click("I don't have my CV with me right now");
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});

describe('the standalone feedback page has a way out that writes nothing more', () => {
  it('first-request rate-limit refusal, then Skip: the page leaves the question for a closed state, with a link on, and no further insert', async () => {
    state.handler = async () => refusal('P0001', 'FEEDBACK_RATE_LIMIT');
    render(page());
    click(/costs more/); click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED);
    const exit = screen.getByRole('button', { name: /^skip$/i });
    click(/^skip$/i);
    expect(exit).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^skip$|^close$|^send$|try again/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/what stopped you/i)).not.toBeInTheDocument();
    expect(screen.getByText('You can carry on using Jobvance.')).toHaveFocus();
    expect(screen.getByRole('link', { name: /automated job loop/i })).toHaveAttribute('href', '/loop');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    expect(state.calls).toHaveLength(1);
  });
  it('unconfirmed, then Skip: the same closed state, no second write, and a late acknowledgement changes nothing on screen', async () => {
    vi.useFakeTimers();
    const db = table(); let release: () => void = () => undefined;
    state.handler = async (row, signer) => { const answer = db.receive(row, signer); await new Promise<void>(resolve => { release = resolve; }); return answer; };
    render(page());
    pricePicked(); click('Send');
    await advance(10); await advance(6100);
    expect(screen.getByRole('alert')).toHaveTextContent(UNCONFIRMED);
    click('Skip');
    expect(screen.getByText('You can carry on using Jobvance.')).toBeInTheDocument();
    const before = document.body.innerHTML;
    release(); await advance(7000);
    expect(document.body.innerHTML).toBe(before);
    expect(state.calls).toHaveLength(1);
    expect(db.byOwner('fictional-a')).toHaveLength(1);
  });
  it('Skip while the answer is still being sent also leaves the question; the write finishes in the background and nothing is sent twice', async () => {
    vi.useFakeTimers();
    const db = table();
    state.handler = async (row, signer) => { await new Promise(resolve => setTimeout(resolve, 2000)); return db.receive(row, signer); };
    render(page());
    click(/costs more/); click('Send');
    await advance(10);
    expect(screen.getByRole('status')).toHaveTextContent('Sending…');
    click('Skip');
    expect(screen.getByText('You can carry on using Jobvance.')).toBeInTheDocument();
    await advance(3000);
    expect(screen.getByText('You can carry on using Jobvance.')).toBeInTheDocument();
    expect(state.calls).toHaveLength(1);
    expect(db.byOwner('fictional-a')).toHaveLength(1);
  });
  it('a one-tap answer that was refused or unconfirmed offers Skip on the first screen of the page too, and Skip leaves it', async () => {
    for (const reply of [refusal('P0001', 'FEEDBACK_RATE_LIMIT'), { error: { message: 'Bad Gateway' }, status: 502 } as Reply]) {
      cleanup(); state.calls = []; state.handler = async () => reply;
      render(page());
      expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument();   // before an answer there is nothing to skip: the page is the person's own request
      click("I don't have my CV with me right now");
      await screen.findByRole('alert');
      click('Skip');
      expect(screen.getByText('You can carry on using Jobvance.')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      expect(state.calls).toHaveLength(1);
    }
  });
  it('Skip on the second screen before any send still sends the reason alone and thanks the person (unchanged)', async () => {
    const db = table();
    state.handler = async (row, signer) => db.receive(row, signer);
    render(page());
    click(/costs more/); click('Skip');
    expect(await screen.findByText(THANKS)).toBeInTheDocument();
    expect(state.calls).toHaveLength(1);
    expect(db.byOwner('fictional-a')[0]).toMatchObject({ reason: 'price', contact_ok: false });
  });
  it('the closed state belongs to the account that left: another account gets a fresh form, and so does the first account when it comes back', async () => {
    state.handler = async () => refusal('P0001', 'FEEDBACK_RATE_LIMIT');
    const view = render(page());
    click(/costs more/); click('Send');
    await screen.findByRole('alert');
    click('Skip');
    expect(screen.getByText('You can carry on using Jobvance.')).toBeInTheDocument();
    state.owner = 'fictional-b'; view.rerender(page());
    expect(screen.queryByText('You can carry on using Jobvance.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /costs more/ })).toBeVisible();
    state.owner = 'fictional-a'; view.rerender(page());
    expect(screen.queryByText('You can carry on using Jobvance.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /costs more/ })).toBeVisible();
    expect(state.calls).toHaveLength(1);
  });
});

describe('the write is bound to the person who answered', () => {
  it('names the account that pressed Send in the row, and every retry carries the identical row', async () => {
    const db = table();
    state.handler = async (row, signer, index) => { const answer = db.receive(row, signer); return index === 0 ? { error: { message: 'Bad Gateway' }, status: 502 } : answer; };
    render(page());
    pricePicked(); click('Send');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(THANKS)).toBeInTheDocument();
    expect(state.calls.map(call => call.row.user_id)).toEqual(['fictional-a', 'fictional-a']);
    expect(state.calls[1].row).toEqual(state.calls[0].row);
    expect(state.calls.every(call => call.signer === 'fictional-a')).toBe(true);
    expect(db.byOwner('fictional-a')).toHaveLength(1);
  });
  it('a session that changes between the application\'s check and the outgoing request is refused: no row under either account, and the first refusal says so', async () => {
    const db = table();
    state.handler = async (row, signer) => db.receive(row, signer);
    state.switchAfterCheck = 'fictional-b';   // the check sees fictional-a, the request then leaves signed by fictional-b
    render(page());
    pricePicked(); click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0].row.user_id).toBe('fictional-a');
    expect(state.calls[0].signer).toBe('fictional-b');
    expect(db.rows.size).toBe(0);
    expect(db.byOwner('fictional-a')).toHaveLength(0);
    expect(db.byOwner('fictional-b')).toHaveLength(0);
    expect(screen.queryByText(THANKS)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();
  });
  it('the same change after an unconfirmed first try keeps the doubt, leaves exactly the one original row under the first account and nothing under the second, and a later retry from the first account is acknowledged', async () => {
    const db = table();
    state.handler = async (row, signer, index) => { const answer = db.receive(row, signer); return index === 0 ? { error: { message: 'Connection interrupted' }, status: 0 } : answer; };
    render(page());
    pricePicked(); click('Send');
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(db.byOwner('fictional-a')).toHaveLength(1);     // the first try landed; its acknowledgement did not
    state.switchAfterCheck = 'fictional-b';                 // the session changes just after the retry's check
    fireEvent.click(retry);
    await waitFor(() => expect(state.calls).toHaveLength(2));
    await settled();
    expect(state.calls[1].signer).toBe('fictional-b');
    expect(state.calls[1].row).toEqual(state.calls[0].row);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(UNCONFIRMED);
    expect(alert).not.toHaveTextContent(/nothing was stored|that was not saved/i);
    expect(db.byOwner('fictional-a')).toHaveLength(1);
    expect(db.byOwner('fictional-a')[0]).toMatchObject({ contact_ok: true });
    expect(db.byOwner('fictional-b')).toHaveLength(0);
    state.signer = 'fictional-a';                           // the first account's session is back
    click('Try again');
    expect(await screen.findByText(THANKS)).toBeInTheDocument();
    expect(db.byOwner('fictional-a')).toHaveLength(1);
    expect(db.byOwner('fictional-b')).toHaveLength(0);
    expect(new Set(state.calls.map(call => call.row.submission_id)).size).toBe(1);
  });
  it('a session that already belongs to someone else at the check sends nothing at all', async () => {
    state.signer = 'fictional-b';
    render(page());
    click(/costs more/); click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED);
    expect(state.calls).toHaveLength(0);
  });
});
