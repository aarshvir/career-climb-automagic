import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HelpCenter from '@/pages/HelpCenter';
import JobLoop from '@/pages/JobLoop';
import LoopOnboarding from '@/pages/LoopOnboarding';
import LeaveInvitation from '@/components/LeaveInvitation';
import SurveyHost from '@/components/SurveyHost';
import { blankLoopProfile } from '@/lib/job-loop-audiences';
import { clearLoopWorkingDraft } from '@/lib/loop-draft-memory';
import { clearOnboardingDraft } from '@/lib/loop-onboarding-memory';
import { resetSurveyMemoryForTests } from '@/lib/feedback';
import { resetFeedbackCardForTests } from '@/lib/feedback-card';
import { clearTrackingDraftMemory, setTrackingDraftOwner, setTrackingLoopGeneration } from '@/lib/tracking-draft-memory';
import type { LoopRun, LoopSnapshot } from '../../supabase/functions/_shared/job-loop-types';

/**
 * The questionnaire wired into the real pages (design of 6 Dec 2026, corrected after review): leaving /onboarding by its Back link, the "Stuck?" card under the step's
 * action buttons, the zero-match run on /loop and the return card. The Loop API and the Supabase client are fictional recorders: nothing leaves the test.
 */
vi.unmock('react-router-dom');
const mocks = vi.hoisted(() => ({ auth: { user: { id: 'survey-owner' }, loading: false, authError: null as string | null, retryConnection: vi.fn() }, call: vi.fn(), cvs: vi.fn(), insert: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert: mocks.insert }), auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: 'survey-owner' } } } }) } } }));
vi.mock('@/lib/free-check-api', () => ({ listFreeChecks: vi.fn(async () => []) }));
vi.mock('@/lib/job-loop-api', async () => ({ callJobLoop: mocks.call, loadLoopSavedCvs: mocks.cvs, getLoopDownload: vi.fn(), getLoopPreview: vi.fn(), isLoopHttpsUrl: () => true, safeLoopGmailUrl: (value: string) => value, boundLoopAction: (await import('../../supabase/functions/_shared/job-loop-request')).boundLoopAction }));

let snapshot: LoopSnapshot;
const lane = (status: LoopRun['lanes'][number]['status'], name = 'Employer feeds') => ({ name, status, count: 0, checkedAt: '2026-12-05T10:04:00.000Z', message: 'Checked.' });
const readLanes = () => [lane('completed'), lane('completed', 'Search')];
const run = (patch: Partial<LoopRun> = {}): LoopRun => ({ id: 'run-1', requestId: 'request-1', status: 'completed', phase: 'done', startedAt: '2026-12-05T10:00:00.000Z', finishedAt: '2026-12-05T10:05:00.000Z', inputHash: 'hash', provider: 'rules', model: 'rules', lanes: readLanes(), opportunityIds: [], packetIds: [], messages: [], nextAction: 'No new vacancies were found.', reservedUsd: 0, usageUsd: 0, ...patch });
const profile = () => ({ ...blankLoopProfile('professional'), name: 'Alex Example', targetTitles: ['Research assistant'], locations: ['Boston'], revision: 1, updatedAt: '2026-12-05T09:00:00.000Z' });
function Where() { const location = useLocation(); return <p data-testid="where">{location.pathname}{location.hash}</p>; }
const stage = (start: string) => render(<HelmetProvider><MemoryRouter initialEntries={[start]}><SurveyHost /><Where /><div id="main-content"><LeaveInvitation />
  <Routes><Route path="/loop" element={<JobLoop />} /><Route path="/onboarding" element={<LoopOnboarding />} /><Route path="/help" element={<HelpCenter />} /></Routes></div></MemoryRouter></HelmetProvider>);
const rows = () => mocks.insert.mock.calls.map(call => call[0] as Record<string, unknown>);
const at = () => screen.getByTestId('where');

beforeEach(async () => {
  vi.clearAllMocks(); window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests();
  clearLoopWorkingDraft(); clearTrackingDraftMemory(); clearOnboardingDraft();
  const module = await import('@/components/DropOffSurvey');
  resetFeedbackCardForTests(undefined, module.default);
  mocks.auth.user = { id: 'survey-owner' }; mocks.auth.loading = false; mocks.auth.authError = null;
  setTrackingDraftOwner('survey-owner'); setTrackingLoopGeneration('survey-owner', 0);
  mocks.insert.mockResolvedValue({ error: null });
  snapshot = {
    lifecycleGeneration: 0, recordVersion: 1, profile: null, claims: [], opportunities: [], packets: [], runs: [], inbox: [], models: [],
    capabilities: { cloudWorker: true, rulesEngine: true, webSearch: false, gmailRead: false, gmailDrafts: false, monthlyUsageCapUsd: 50, dailyRunLimit: 3 },
    gmail: { connected: false, email: null, status: 'Not connected', allowDrafts: false },
  } as LoopSnapshot;
  mocks.cvs.mockResolvedValue([]);
  mocks.call.mockImplementation(async (_owner, action) => {
    if (action.action === 'get_existing') return { existingState: 'absent' };
    if (action.action === 'get') return { snapshot: structuredClone(snapshot) };
    throw new Error(`Unexpected action ${action.action}: the questionnaire must never save or prepare`);
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); clearLoopWorkingDraft(); clearTrackingDraftMemory(); clearOnboardingDraft(); resetFeedbackCardForTests(); });

describe('/onboarding', () => {
  it('leaves by the Back link at once, and /loop shows one voluntary card at the top; Skip stores one dismissal and nothing else is written', async () => {
    stage('/onboarding');
    await screen.findByLabelText('Search or add a role');
    fireEvent.click(screen.getByRole('link', { name: /Back to your Automated Job Loop/ }));
    expect(at()).toHaveTextContent('/loop');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const card = screen.getByRole('region', { name: 'What stopped you?' });
    expect(card.querySelectorAll('.ds-option')).toHaveLength(0);
    expect(card.contains(document.activeElement)).toBe(false);
    fireEvent.click(within(card).getByRole('button', { name: 'Choose an answer' }));
    expect(card).toHaveTextContent("I don't think it covers my kind of job");
    expect(card.compareDocumentPosition(await screen.findByRole('heading', { name: 'Your job search, on a schedule.' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Skip' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_leave', step: 'roles', outcome: 'dismissed', reason: null, contact_ok: false })]);
    expect(mocks.call.mock.calls.every(call => ['get', 'get_existing'].includes(call[1].action))).toBe(true);
  });
  it('leaves at once while the person is typing in the role box (the case a phone browser kept focus in), with the card on the next page', async () => {
    stage('/onboarding');
    const field = await screen.findByLabelText('Search or add a role');
    fireEvent.change(field, { target: { value: 'Research' } });
    field.focus();
    fireEvent.click(screen.getByRole('link', { name: /Back to your Automated Job Loop/ }));
    expect(at()).toHaveTextContent('/loop');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'What stopped you?' })).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
  });
  it('shows the return card at the top after a session that ended in onboarding, and nothing else', async () => {
    window.localStorage.setItem('jv_survey_last_v1:survey-owner', JSON.stringify({ path: '/onboarding', at: Date.now() - 2 * 86_400_000, sessionId: '22222222-2222-4222-8222-222222222222' }));
    window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: '11111111-1111-4111-8111-111111111111' }));
    stage('/onboarding');
    const card = await screen.findByRole('region', { name: 'What stopped you?' });
    expect(card.compareDocumentPosition(screen.getByLabelText('Search or add a role')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('puts the "Stuck?" card directly under the step\'s action buttons, outside the fieldset that locks while the page is busy', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stage('/onboarding');
    await screen.findByLabelText('Search or add a role');
    await act(async () => { await vi.advanceTimersByTimeAsync(45_000); });
    const card = await screen.findByRole('region', { name: "Stuck? Tell us what's missing" });
    const fieldset = document.querySelector('.oq-card > fieldset') as HTMLElement;
    expect(fieldset.lastElementChild).toHaveClass('oq-actions');
    expect(fieldset.nextElementSibling).toBe(card);
    expect(card.closest('fieldset')).toBeNull();
    expect(card.contains(document.activeElement)).toBe(false);
    expect(within(card).getByRole('button', { name: 'Close' })).toBeEnabled();
  });
});

describe('the "no CV right now" answer and its link', () => {
  it('opens the "Start when you do not have a CV yet" help topic', async () => {
    stage('/onboarding');
    await screen.findByLabelText('Search or add a role');
    fireEvent.click(screen.getByRole('link', { name: /Back to your Automated Job Loop/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Choose an answer' }));
    fireEvent.click(screen.getByRole('button', { name: "I don't have my CV with me right now" }));
    const link = await screen.findByRole('link', { name: 'How to build a first CV' });
    expect(link).toHaveAttribute('href', '/help#no-cv');
    fireEvent.click(link);
    await waitFor(() => expect(at()).toHaveTextContent('/help#no-cv'));
    const topic = await waitFor(() => { const found = document.getElementById('no-cv'); expect(found).not.toBeNull(); return found as HTMLElement; });
    expect(within(topic).getByRole('heading', { name: 'Start when you do not have a CV yet' })).toBeInTheDocument();
    await waitFor(() => expect((topic.querySelector('details') as HTMLDetailsElement).open).toBe(true));
    expect(within(topic).getByText(/Build your first CV from guided questions/)).toBeVisible();
    expect(rows()).toEqual([expect.objectContaining({ outcome: 'submitted', reason: 'no_cv_now', contact_ok: false })]);
  });
});

describe('/loop', () => {
  it('asks about coverage when the latest completed run found nothing and every source was read to the end', async () => {
    snapshot.profile = profile() as LoopSnapshot['profile'];
    snapshot.runs = [run()];
    stage('/loop');
    const card = await screen.findByRole('region', { name: 'What stopped you?' });
    expect(Array.from(card.querySelectorAll('.ds-option')).map(button => button.textContent)).toEqual(["It didn't find jobs that fit me", "I'm not sure what it does for me", "Something didn't work", "I'm not job hunting right now / just looking", 'Something else']);
    fireEvent.click(screen.getByRole('button', { name: "I'm not job hunting right now / just looking" }));
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(rows()).toEqual([expect.objectContaining({ context: 'loop_no_matches', step: '/loop', outcome: 'submitted', reason: 'not_looking' })]);
  });
  it('does not ask when the latest run found a match, failed, there is no run, or any source was left unread', async () => {
    const cases: Array<[string, LoopRun[]]> = [
      ['a match', [run({ opportunityIds: ['one'] })]], ['failed', [run({ status: 'failed' })]], ['no run', []],
      ['partial source', [run({ lanes: [lane('completed'), lane('partial', 'Search')] })]], ['blocked source', [run({ lanes: [lane('completed'), lane('blocked', 'Search')] })]],
      ['source not connected', [run({ lanes: [lane('completed'), lane('not_connected', 'Inbox')] })]], ['source not run', [run({ lanes: [lane('completed'), lane('not_run', 'Search')] })]],
      ['no source named', [run({ lanes: [] })]],
    ];
    for (const [name, runs] of cases) {
      window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests();
      snapshot.profile = profile() as LoopSnapshot['profile'];
      snapshot.runs = runs;
      stage('/loop');
      await screen.findByRole('heading', { name: 'Your job search, on a schedule.' });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      expect(screen.queryByRole('region', { name: 'What stopped you?' }), name).not.toBeInTheDocument();
      cleanup();
    }
    expect(rows()).toHaveLength(0);
  });
  it('shows the return card once for a person with no saved setup whose earlier session ended in onboarding', async () => {
    window.localStorage.setItem('jv_survey_last_v1:survey-owner', JSON.stringify({ path: '/onboarding', at: Date.now() - 2 * 86_400_000, sessionId: '22222222-2222-4222-8222-222222222222' }));
    window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: '11111111-1111-4111-8111-111111111111' }));
    stage('/loop');
    const card = await screen.findByRole('region', { name: 'What stopped you?' });
    expect(card).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_return', step: '/loop', outcome: 'dismissed' })]);
  });
});
