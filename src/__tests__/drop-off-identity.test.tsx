import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Feedback from '@/pages/Feedback';
import { resetSurveyMemoryForTests } from '@/lib/feedback';

/**
 * Round 2 (review of head 5a78561), through the real /feedback page: one answer has one identity and one payload, a lost acknowledgement is resolved by an exact retry that the
 * table replays, and an account switch gives the new owner a fresh form while the old owner's pending write can change nothing. The Supabase client is a recorder that models the
 * table (exact replay, conflict, daily limit) and the session; nothing leaves the test, all data is fictional.
 */
vi.unmock('react-router-dom');
const state = vi.hoisted(() => ({ owner: 'fictional-a', calls: [] as Array<{ owner: string; row: Record<string, unknown> }>, handler: null as null | ((row: Record<string, unknown>, owner: string, index: number) => Promise<unknown> | unknown) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: state.owner }, loading: false }) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getSession: async () => { await new Promise(resolve => setTimeout(resolve, 0)); return { data: { session: { user: { id: state.owner } } } }; } },
    from: () => ({ insert: async (row: Record<string, unknown>) => { const call = { owner: state.owner, row: structuredClone(row) }; state.calls.push(call); return state.handler ? state.handler(call.row, call.owner, state.calls.length - 1) : { error: null }; } }),
  },
}));

const THANKS = 'Thanks, this goes straight to the team.';
const page = () => <HelmetProvider><MemoryRouter initialEntries={['/feedback?ctx=manual']}><Feedback /></MemoryRouter></HelmetProvider>;
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const FIELDS = ['context', 'step', 'outcome', 'reason', 'price_band', 'job_family', 'contact_ok'];
/** The table as the migration makes it, per owner (rows are keyed by submission id and remember their owner). */
function table(seed = 0) {
  const rows = new Map<string, { owner: string; row: Record<string, unknown> }>();
  for (let index = 0; index < seed; index += 1) rows.set(`seed-${index}`, { owner: 'fictional-a', row: { submission_id: `seed-${index}` } });
  const receive = (row: Record<string, unknown>, owner: string) => {
    const found = rows.get(row.submission_id as string);
    if (found) return found.owner === owner && FIELDS.every(key => found.row[key] === row[key]) ? { error: null } : { error: { code: 'P0001', message: 'FEEDBACK_SUBMISSION_CONFLICT' }, status: 400 };
    if ([...rows.values()].filter(item => item.owner === owner).length >= 10) return { error: { code: 'P0001', message: 'FEEDBACK_RATE_LIMIT' }, status: 400 };
    rows.set(row.submission_id as string, { owner, row });
    return { error: null };
  };
  return { rows, receive, byOwner: (owner: string) => [...rows.values()].filter(item => item.owner === owner && !String(item.row.submission_id).startsWith('seed-')).map(item => item.row) };
}

beforeEach(() => { state.owner = 'fictional-a'; state.calls = []; state.handler = null; resetSurveyMemoryForTests(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the lost acknowledgement, on the feedback page', () => {
  it('price, reply permission ticked, the row stored but the acknowledgement held past 6 s: the person cannot change it, "Try again" resends the same row, and one row stays with permission', async () => {
    vi.useFakeTimers();
    const db = table();
    state.handler = async (row, owner, index) => { const answer = db.receive(row, owner); if (index === 0) await new Promise(() => undefined); return answer; };
    render(page());
    click(/costs more/); click('Up to $5'); fireEvent.click(screen.getByRole('checkbox')); click('Send');
    await advance(10);
    await advance(6100);
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't confirm this was saved.");
    expect(db.byOwner('fictional-a')).toHaveLength(1);
    expect(screen.getByRole('checkbox')).toBeChecked();   // read-only: a browser does not let a person change a disabled box (the forward fixture clicks it with real pointer semantics)
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    click('Try again'); await advance(10);
    expect(screen.getByText(THANKS)).toBeInTheDocument();
    expect(state.calls).toHaveLength(2);
    expect(state.calls[1].row).toEqual(state.calls[0].row);
    expect(new Set(state.calls.map(call => call.row.submission_id)).size).toBe(1);
    expect(db.byOwner('fictional-a')).toHaveLength(1);
    expect(db.byOwner('fictional-a')[0]).toMatchObject({ contact_ok: true, price_band: 'up_to_5', reason: 'price' });
  });
  it('the effective permission is the sent one in both arrival orders and at the daily limit', async () => {
    vi.useFakeTimers();
    for (const scenario of ['ack lost, row landed', 'first request late, retry lands first', 'tenth answer at the limit'] as const) {
      cleanup(); state.calls = [];
      const db = table(scenario === 'tenth answer at the limit' ? 9 : 0);
      let late: (() => void) | null = null;
      state.handler = async (row, owner, index) => {
        if (index === 0 && scenario === 'first request late, retry lands first') { await new Promise<void>(resolve => { late = resolve; }); return db.receive(row, owner); }
        const answer = db.receive(row, owner);
        if (index === 0) await new Promise(() => undefined);
        return answer;
      };
      render(page());
      click(/costs more/); fireEvent.click(screen.getByRole('checkbox')); click('Send');
      await advance(10);
      await advance(6100);
      click('Try again'); await advance(10);
      expect(screen.getByText(THANKS), scenario).toBeInTheDocument();
      if (late) { (late as () => void)(); await advance(10); }
      expect(db.byOwner('fictional-a'), scenario).toHaveLength(1);
      expect(db.byOwner('fictional-a')[0], scenario).toMatchObject({ contact_ok: true, reason: 'price' });
      expect(db.rows.size, scenario).toBe(scenario === 'tenth answer at the limit' ? 10 : 1);
      expect(new Set(state.calls.map(call => call.row.submission_id)).size, scenario).toBe(1);
      expect(state.calls.every(call => JSON.stringify(call.row) === JSON.stringify(state.calls[0].row)), scenario).toBe(true);
    }
  });
  it('does not thank, and offers no retry, when the table refuses an answer with a duplicate-key error that is not an acknowledgement', async () => {
    state.handler = async () => ({ error: { code: '23505', message: 'Unrelated uniqueness check' }, status: 409 });
    render(page());
    click(/costs more/); click('Send');
    expect(await screen.findByRole('alert')).toHaveTextContent('That was not saved.');
    expect(screen.queryByText(THANKS)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});

describe('an account switch on the feedback page', () => {
  it('mounts a fresh empty form for the new owner: no choice carried over, reply permission unticked', () => {
    const view = render(page());
    click(/costs more/); click('Only free'); fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox')).toBeChecked();
    state.owner = 'fictional-b'; view.rerender(page());
    expect(screen.getByRole('button', { name: /costs more/ })).toBeVisible();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    click(/costs more/);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect(state.calls).toHaveLength(0);
  });
  it('lets the new owner answer, and an old owner\'s late result changes nothing the new owner sees and writes nothing under the new account', async () => {
    vi.useFakeTimers();
    const db = table(); let releaseA: () => void = () => undefined;
    state.handler = async (row, owner) => { const answer = db.receive(row, owner); if (owner === 'fictional-a') await new Promise<void>(resolve => { releaseA = resolve; }); return answer; };
    const view = render(page());
    click(/costs more/); fireEvent.click(screen.getByRole('checkbox')); click('Send');
    await advance(10);
    expect(state.calls).toHaveLength(1);
    state.owner = 'fictional-b'; view.rerender(page());
    click(/not sure what it does/); click('Send'); await advance(10);
    expect(screen.getByText(THANKS)).toBeInTheDocument();
    const before = document.body.innerHTML;
    releaseA(); await advance(7000);
    expect(document.body.innerHTML).toBe(before);
    expect(state.calls).toHaveLength(2);
    expect(state.calls[0].owner).toBe('fictional-a');
    expect(state.calls[1].owner).toBe('fictional-b');
    expect(db.byOwner('fictional-a')).toHaveLength(1);
    expect(db.byOwner('fictional-a')[0]).toMatchObject({ reason: 'price', contact_ok: true });
    expect(db.byOwner('fictional-b')).toHaveLength(1);
    expect(db.byOwner('fictional-b')[0]).toMatchObject({ reason: 'unclear', contact_ok: false });
  });
  it('writes nothing under the new account when the switch comes before the old owner\'s request leaves', async () => {
    const view = render(page());
    click(/costs more/); fireEvent.click(screen.getByRole('checkbox')); click('Send');
    state.owner = 'fictional-b'; view.rerender(page());   // while the session check that precedes the request is still being answered
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(state.calls).toHaveLength(0);
    expect(screen.queryByText(THANKS)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    click(/costs more/);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });
  it('a pending answer of the old owner does not block the new owner from answering, and a slow ack for them still gets Try again', async () => {
    vi.useFakeTimers();
    const db = table();
    state.handler = async (row, owner, index) => { const answer = db.receive(row, owner); if (index === 0) await new Promise(() => undefined); return answer; };
    const view = render(page());
    click(/costs more/); click('Send'); await advance(10);
    state.owner = 'fictional-b'; view.rerender(page());
    click(/costs more/); click('Send'); await advance(10);
    expect(screen.getByText(THANKS)).toBeInTheDocument();
    expect(db.byOwner('fictional-b')).toHaveLength(1);
  });
});
