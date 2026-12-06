import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JobLoop from '@/pages/JobLoop';
import LoopOnboarding from '@/pages/LoopOnboarding';
import SurveyHost from '@/components/SurveyHost';
import { blankLoopProfile } from '@/lib/job-loop-audiences';
import { clearLoopWorkingDraft } from '@/lib/loop-draft-memory';
import { clearOnboardingDraft } from '@/lib/loop-onboarding-memory';
import { resetSurveyMemoryForTests } from '@/lib/feedback';
import { clearTrackingDraftMemory, setTrackingDraftOwner, setTrackingLoopGeneration } from '@/lib/tracking-draft-memory';
import type { LoopRun, LoopSnapshot } from '../../supabase/functions/_shared/job-loop-types';

/**
 * The questionnaire wired into the real pages (design of 6 Dec 2026): the Back link on /onboarding, the zero-match run on /loop and the return card on /loop.
 * The Loop API and the Supabase client are fictional recorders: nothing leaves the test.
 */
vi.unmock('react-router-dom');
const mocks = vi.hoisted(() => ({ auth: { user: { id: 'survey-owner' }, loading: false, authError: null as string | null, retryConnection: vi.fn() }, call: vi.fn(), cvs: vi.fn(), insert: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert: mocks.insert }) } }));
vi.mock('@/lib/free-check-api', () => ({ listFreeChecks: vi.fn(async () => []) }));
vi.mock('@/lib/job-loop-api', async () => ({ callJobLoop: mocks.call, loadLoopSavedCvs: mocks.cvs, getLoopDownload: vi.fn(), getLoopPreview: vi.fn(), isLoopHttpsUrl: () => true, safeLoopGmailUrl: (value: string) => value, boundLoopAction: (await import('../../supabase/functions/_shared/job-loop-request')).boundLoopAction }));

let snapshot: LoopSnapshot;
const run = (patch: Partial<LoopRun> = {}): LoopRun => ({ id: 'run-1', requestId: 'request-1', status: 'completed', phase: 'done', startedAt: '2026-12-05T10:00:00.000Z', finishedAt: '2026-12-05T10:05:00.000Z', inputHash: 'hash', provider: 'rules', model: 'rules', lanes: [], opportunityIds: [], packetIds: [], messages: [], nextAction: 'No new vacancies were found.', reservedUsd: 0, usageUsd: 0, ...patch });
const profile = () => ({ ...blankLoopProfile('professional'), name: 'Alex Example', targetTitles: ['Research assistant'], locations: ['Boston'], revision: 1, updatedAt: '2026-12-05T09:00:00.000Z' });
function Where() { const location = useLocation(); return <p data-testid="where">{location.pathname}</p>; }
const stage = (start: string) => render(<HelmetProvider><MemoryRouter initialEntries={[start]}><SurveyHost /><Where />
  <Routes><Route path="/loop" element={<JobLoop />} /><Route path="/onboarding" element={<LoopOnboarding />} /><Route path="/help" element={<p>Help page</p>} /></Routes></MemoryRouter></HelmetProvider>);
const rows = () => mocks.insert.mock.calls.map(call => call[0] as Record<string, unknown>);

beforeEach(() => {
  vi.clearAllMocks(); window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests();
  clearLoopWorkingDraft(); clearTrackingDraftMemory(); clearOnboardingDraft();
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
afterEach(() => { cleanup(); clearLoopWorkingDraft(); clearTrackingDraftMemory(); clearOnboardingDraft(); });

describe('/onboarding', () => {
  it('opens the sheet from the Back link, and "Skip and leave" goes to the dashboard at once with one dismissal stored', async () => {
    stage('/onboarding');
    await screen.findByLabelText('Search or add a role');
    fireEvent.click(screen.getByRole('link', { name: /Back to your Automated Job Loop/ }));
    const sheet = await screen.findByRole('dialog', { name: 'What stopped you?' });
    expect(screen.getByTestId('where')).toHaveTextContent('/onboarding');
    expect(sheet).toHaveTextContent("I don't think it covers my kind of job");
    fireEvent.click(screen.getByRole('button', { name: 'Skip and leave' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/loop'));
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_leave', step: 'roles', outcome: 'dismissed', reason: null })]);
    expect(mocks.call.mock.calls.every(call => ['get', 'get_existing'].includes(call[1].action))).toBe(true);
  });
  it('does not open the sheet while the person is typing in the role box', async () => {
    stage('/onboarding');
    const field = await screen.findByLabelText('Search or add a role');
    field.focus();
    fireEvent.click(screen.getByRole('link', { name: /Back to your Automated Job Loop/ }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/loop'));
    expect(screen.queryByRole('dialog', { name: 'What stopped you?' })).not.toBeInTheDocument();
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
});

describe('/loop', () => {
  it('asks about coverage when the latest completed run found nothing', async () => {
    snapshot.profile = profile() as LoopSnapshot['profile'];
    snapshot.runs = [run()];
    stage('/loop');
    const card = await screen.findByRole('region', { name: 'What stopped you?' });
    expect(Array.from(card.querySelectorAll('.ds-option')).map(button => button.textContent)).toEqual(["It didn't find jobs that fit me", "I'm not sure what it does for me", "Something didn't work", "I'm not job hunting right now / just looking", 'Something else']);
    fireEvent.click(screen.getByRole('button', { name: "I'm not job hunting right now / just looking" }));
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(rows()).toEqual([expect.objectContaining({ context: 'loop_no_matches', step: '/loop', outcome: 'submitted', reason: 'not_looking' })]);
  });
  it('does not ask when the latest run found a match, failed, or there is no run', async () => {
    for (const runs of [[run({ opportunityIds: ['one'] })], [run({ status: 'failed' })], []]) {
      window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests();
      snapshot.profile = profile() as LoopSnapshot['profile'];
      snapshot.runs = runs;
      stage('/loop');
      await screen.findByRole('heading', { name: 'Your job search, on a schedule.' });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      expect(screen.queryByRole('region', { name: 'What stopped you?' })).not.toBeInTheDocument();
      cleanup();
    }
  });
  it('shows the return card once for a person with no saved setup whose earlier session ended in onboarding', async () => {
    window.localStorage.setItem('jv_survey_last_v1:survey-owner', JSON.stringify({ path: '/onboarding', at: Date.now() - 2 * 86_400_000, sessionId: '22222222-2222-4222-8222-222222222222' }));
    window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: '11111111-1111-4111-8111-111111111111' }));
    stage('/loop');
    const card = await screen.findByRole('region', { name: 'What stopped you?' });
    expect(card).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_return', step: '/loop', outcome: 'dismissed' })]);
  });
});
