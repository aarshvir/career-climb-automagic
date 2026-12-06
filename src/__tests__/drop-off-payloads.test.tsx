import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import ProductPage from '@/pages/ProductPage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DropOffSurvey from '@/components/DropOffSurvey';
import GiveFeedbackButton from '@/components/GiveFeedbackButton';
import { JOB_FAMILIES, PRICE_BANDS, FEEDBACK_REASONS, reasonLabel, resetSurveyMemoryForTests } from '@/lib/feedback';
import { startAnalytics, stopAnalytics, trackPage } from '@/lib/analytics';
import { isMeasuredPath, noteAccountForMeta, setAdsOptOut, trackMetaPage } from '@/lib/meta-pixel';

/**
 * What the questionnaire sends and records, with a fictional signed-in person: the first-party click recorder never sees a feedback control, no Meta or advertising
 * request or event follows an answer, /feedback is not a measured page, and the only thing an answer sends is the one row. Nothing leaves the test.
 */
vi.unmock('react-router-dom');
const mocks = vi.hoisted(() => ({ insert: vi.fn(), getSession: vi.fn(), onAuthStateChange: vi.fn(), fetch: vi.fn(), invoke: vi.fn(() => Promise.resolve({ data: { sent: false }, error: null })) }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: '11111111-1111-4111-8111-111111111111' }, loading: false, authError: null }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert: mocks.insert }), functions: { invoke: mocks.invoke }, auth: { getSession: mocks.getSession, onAuthStateChange: mocks.onAuthStateChange } } }));

const OWNER = '11111111-1111-4111-8111-111111111111';
const settle = async () => { for (let index = 0; index < 12; index += 1) await Promise.resolve(); };
const bodies = () => mocks.fetch.mock.calls.map((call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string));
const events = () => bodies().flatMap(body => body.events as Array<{ kind: string; label?: string; path: string }>);
const ack = (body: string) => { const value = JSON.parse(body); return new Response(JSON.stringify({ batchId: value.batchId, accepted: value.events.length, inserted: value.events.length, duplicate: false }), { status: 200 }); };

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-06T09:00:00.000Z'));
  vi.clearAllMocks(); localStorage.clear(); sessionStorage.clear(); document.body.replaceChildren(); resetSurveyMemoryForTests();
  vi.stubEnv('VITE_SUPABASE_URL', 'https://project.supabase.co'); vi.stubGlobal('fetch', mocks.fetch);
  mocks.onAuthStateChange.mockImplementation(() => ({ data: { subscription: { unsubscribe: vi.fn() } } }));
  mocks.getSession.mockResolvedValue({ data: { session: { user: { id: OWNER }, access_token: 'e30.eyJzdWIiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEifQ.signature' } }, error: null });
  mocks.insert.mockResolvedValue({ error: null });
  mocks.fetch.mockImplementation(async (_url, init) => ack(init.body));
  window.history.replaceState(null, '', '/pricing');
});
afterEach(() => { cleanup(); stopAnalytics(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const wholeSurvey = async (variant: 'dialog' | 'inline' | 'page') => {
  const view = render(<MemoryRouter><DropOffSurvey context="manual" variant={variant} userId={OWNER} step="/pricing" /></MemoryRouter>);
  for (const reason of FEEDBACK_REASONS) {
    fireEvent.click(screen.getByRole('button', { name: reasonLabel(reason, 'manual') }));
    for (const chip of [...PRICE_BANDS, ...JOB_FAMILIES]) { const found = screen.queryByRole('button', { name: chip.label }); if (found) fireEvent.click(found); }
    const box = screen.queryByRole('checkbox'); if (box) fireEvent.click(box);
    const send = screen.queryByRole('button', { name: 'Send' });
    if (send) { fireEvent.click(send); await act(async () => { await vi.advanceTimersByTimeAsync(10); }); }
    for (const link of screen.queryAllByRole('link')) fireEvent.click(link);
    const done = screen.queryByRole('button', { name: 'Done' });
    if (done) fireEvent.click(done);
    view.rerender(<MemoryRouter><DropOffSurvey key={reason} context="manual" variant={variant} userId={OWNER} step="/pricing" /></MemoryRouter>);
  }
  const close = screen.queryByRole('button', { name: 'Close' }); if (close) fireEvent.click(close);
  const skip = screen.queryByRole('button', { name: 'Skip' }); if (skip) fireEvent.click(skip);
};

describe('first-party click recording never sees a feedback control', () => {
  for (const path of ['/pricing', '/onboarding']) {
    it(`records no click, form or label from the dialog, the inline card or the page card on ${path} (a normal button there is recorded, as a control)`, async () => {
      window.history.replaceState(null, '', path);
      startAnalytics({ inTests: true }); trackPage(window.location); await settle();
      const outside = document.createElement('button'); outside.textContent = 'Outside control'; document.body.appendChild(outside);
      outside.click();
      for (const variant of ['dialog', 'inline', 'page'] as const) { await wholeSurvey(variant); cleanup(); }
      render(<MemoryRouter><GiveFeedbackButton /></MemoryRouter>);
      fireEvent.click(screen.getByRole('button', { name: 'Give feedback' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      window.dispatchEvent(new Event('pagehide')); await settle();
      const sent = events();
      expect(sent.filter(event => event.kind === 'click').map(event => event.label ?? '')).toEqual(path === '/pricing' ? ['Outside control'] : ['button']);
      expect(sent.filter(event => event.kind === 'form_submit')).toEqual([]);
      const raw = JSON.stringify(bodies());
      for (const text of ['It costs more', 'Only free', 'Healthcare', 'email me a reply', 'How to build a first CV', 'What stopped you', 'Skip', 'Send', 'Give feedback', ...JOB_FAMILIES.map(item => item.label), ...PRICE_BANDS.map(item => item.label)]) expect(raw, text).not.toContain(text);
      expect(mocks.insert.mock.calls.length).toBeGreaterThan(0);
    });
  }
  it('every control of every variant sits under data-analytics="off", the Give feedback button included', () => {
    for (const variant of ['dialog', 'inline', 'page'] as const) {
      render(<MemoryRouter><DropOffSurvey context="manual" variant={variant} userId={OWNER} step="/x" /></MemoryRouter>);
      const root = (variant === 'dialog' ? screen.getByRole('dialog') : screen.getByRole('region')) as HTMLElement;
      expect(root).toHaveAttribute('data-analytics', 'off');
      for (const control of root.querySelectorAll('button, a, input, label, summary, select, form')) expect(control.closest('[data-analytics="off"]'), control.textContent ?? '').not.toBeNull();
      cleanup();
    }
    render(<MemoryRouter><GiveFeedbackButton /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Give feedback' })).toHaveAttribute('data-analytics', 'off');
  });
});

describe('no advertising measurement follows an answer', () => {
  const pixel = () => ({ script: document.querySelectorAll('script[src*="facebook"], script[src*="fbevents"]'), image: document.querySelectorAll('img[src*="facebook.com"]') });
  beforeEach(() => {
    vi.stubEnv('PROD', true);
    vi.spyOn(Intl, 'DateTimeFormat').mockReturnValue({ resolvedOptions: () => ({ timeZone: 'America/New_York' }) } as Intl.DateTimeFormat);
    delete window.fbq; delete window._fbq;
  });
  afterEach(() => { void noteAccountForMeta(null); setAdsOptOut(false); delete window.fbq; delete window._fbq; document.querySelectorAll('script[src*="fbevents"]').forEach(script => script.remove()); });
  it('fires no Meta call, loads no Meta script and sends nothing but the one row for any answer', async () => {
    window.history.replaceState(null, '', '/pricing');
    window.fbq = vi.fn() as unknown as typeof window.fbq;
    for (const variant of ['dialog', 'inline', 'page'] as const) { await wholeSurvey(variant); cleanup(); }
    expect(window.fbq).not.toHaveBeenCalled();
    expect(pixel().script).toHaveLength(0);
    expect(pixel().image).toHaveLength(0);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.insert.mock.calls.length).toBeGreaterThan(0);
    for (const [row] of mocks.insert.mock.calls) {
      expect(Object.keys(row as object).sort()).toEqual(['app_version', 'contact_ok', 'context', 'job_family', 'outcome', 'price_band', 'reason', 'session_id', 'step', 'submission_id', 'user_id']);
      expect((row as { user_id: string }).user_id).toBe(OWNER);   // the row names the one person who answered, and nothing else about them
      expect(JSON.stringify(row)).not.toMatch(/@|\bhttps?:|fbclid|utm_|email|name/i);
    }
  });
  it('does not measure /feedback: it sends no PageView and loads no pixel, while a public page does (control)', () => {
    expect(isMeasuredPath('/feedback')).toBe(false);
    expect(isMeasuredPath('/feedback/')).toBe(false);
    window.history.replaceState(null, '', '/feedback?ctx=manual');
    trackMetaPage('/feedback');
    expect(window.fbq).toBeUndefined();
    expect(pixel().script).toHaveLength(0);
    window.history.replaceState(null, '', '/pricing');
    trackMetaPage('/pricing');
    expect(window.fbq?.queue.some(args => args[0] === 'trackSingle' && args[2] === 'PageView')).toBe(true);
    expect(pixel().script).toHaveLength(1);
  });
  it('first-party analytics records /feedback as a plain page without the context in the address', async () => {
    window.history.replaceState(null, '', '/feedback?ctx=pricing_leave');
    startAnalytics({ inTests: true }); trackPage(window.location); await settle();
    window.dispatchEvent(new Event('pagehide')); await settle();
    expect(events().filter(event => event.kind === 'page_view').map(event => event.path)).toEqual(['/feedback']);
    expect(JSON.stringify(bodies())).not.toContain('pricing_leave');
  });
});

describe('the privacy page says what happens to an answer', () => {
  it('states that optional feedback answers are stored with the account, used only to improve Jobvance, and deleted with the account', () => {
    render(<HelmetProvider><MemoryRouter initialEntries={['/privacy']}><ProductPage kind="privacy" /></MemoryRouter></HelmetProvider>);
    expect(screen.getByRole('heading', { name: 'Optional feedback' })).toBeInTheDocument();
    expect(document.body.textContent).toContain('Optional feedback answers, such as the one-tap “What stopped you?” question, are stored with your account, used only to improve Jobvance, and deleted with your account.');
  });
});
