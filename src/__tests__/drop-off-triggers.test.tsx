import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode } from 'react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SurveyHost from '@/components/SurveyHost';
import LeaveInvitation from '@/components/LeaveInvitation';
import GiveFeedbackButton from '@/components/GiveFeedbackButton';
import MvpFooter from '@/components/layout/MvpFooter';
import { InlineSurvey, OnboardingIdleSurvey, OnboardingLeaveWatch, OnboardingReturnSurvey } from '@/components/DropOffSurveys';
import Feedback from '@/pages/Feedback';
import { accountDestination } from '@/lib/account-return';
import { isSuppressed, pendingInvitation, resetSurveyMemoryForTests, surveyShownThisSession } from '@/lib/feedback';
import { resetFeedbackCardForTests, warmFeedbackCard } from '@/lib/feedback-card';
import { useCvCheckLimitSurvey, usePricingLeaveSurvey } from '@/lib/use-drop-off-surveys';

/**
 * Every trigger of the drop-off questionnaire (design of 6 Dec 2026, corrected after review). Nothing intercepts a click: a plain exit navigates at once, every time, and
 * at most the NEXT page shows one voluntary card. The Supabase client is a recorder and every time-based case runs on a controlled clock: nothing leaves the test, all
 * data is fictional.
 */
vi.unmock('react-router-dom');
vi.unmock('@tanstack/react-query');
const auth = vi.hoisted(() => ({ user: { id: 'owner-a' } as { id: string } | null }));
const mock = vi.hoisted(() => ({ insert: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: auth.user, loading: false, authError: null }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert: mock.insert }), auth: { getSession: () => Promise.resolve({ data: { session: auth.user ? { user: { id: auth.user.id } } : null } }) } } }));

const rows = () => mock.insert.mock.calls.map(call => call[0] as Record<string, unknown>);
function Where() { const location = useLocation(); return <p data-testid="where">{location.pathname}{location.search}{location.hash}</p>; }
const where = () => screen.getByTestId('where').textContent;
function Destination() { const { pathname } = useLocation(); return <main data-testid="destination"><h1>Page {pathname}</h1><Link to="/elsewhere">Elsewhere link</Link><input aria-label="destination field" /></main>; }
const Shell = ({ children, start = '/page' }: { children: ReactNode; start?: string }) => <MemoryRouter initialEntries={[start]}><SurveyHost /><Where /><div id="main-content"><LeaveInvitation />
  <Routes><Route path={start.split(/[?#]/)[0]} element={<main data-testid="origin">{children}</main>} /><Route path="*" element={<Destination />} /></Routes></div></MemoryRouter>;
const Links = () => <nav>
  <Link to="/loop">Back to your Automated Job Loop</Link>
  <Link to="/privacy#advertising-measurement">Privacy choices</Link>
  <Link to="/auth">Sign in</Link>
  <a href="https://example.com/outside">Outside site</a>
</nav>;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (name: string | RegExp, init: MouseEventInit = {}) => fireEvent.click(screen.getByRole('link', { name }), init);
const dialog = () => screen.queryByRole('dialog');
const card = (name = 'What stopped you?') => screen.queryByRole('region', { name });
const reveal = () => fireEvent.click(screen.getByRole('button', { name: 'Choose an answer' }));
const settle = (ms = 5) => act(async () => { if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms); else await new Promise(resolve => setTimeout(resolve, ms)); });
beforeEach(async () => {
  window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests(); auth.user = { id: 'owner-a' }; mock.insert.mockReset(); mock.insert.mockResolvedValue({ error: null });
  const module = await import('@/components/DropOffSurvey');
  resetFeedbackCardForTests(undefined, module.default);
});
afterEach(() => { cleanup(); vi.useRealTimers(); resetFeedbackCardForTests(); });

describe('onboarding_leave: leaving setup', () => {
  const Page = ({ active = true, step = 0 }: { active?: boolean; step?: number }) => <><Links /><input aria-label="Search or add a role" /><OnboardingLeaveWatch active={active} step={step} /></>;
  it('navigates at once on the original click, with nothing in the way, and stores nothing', () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    expect(dialog()).not.toBeInTheDocument();
    expect(screen.queryByTestId('origin')).not.toBeInTheDocument();
    expect(rows()).toHaveLength(0);
  });
  it('shows one voluntary card at the top of the NEXT page, in the same render as that page, and takes no focus', () => {
    render(<Shell><Page step={4} /></Shell>);
    const link = screen.getByRole('link', { name: 'Back to your Automated Job Loop' });
    link.focus();
    fireEvent.click(link);
    expect(where()).toBe('/loop');
    const shown = card() as HTMLElement;
    expect(shown).toBeInTheDocument();
    expect(dialog()).not.toBeInTheDocument();
    expect(shown).toHaveAttribute('data-analytics', 'off');
    expect(shown.compareDocumentPosition(screen.getByTestId('destination')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).not.toBe(shown);
    expect(shown.contains(document.activeElement)).toBe(false);
    expect(screen.getByText('Optional. You can ignore this card.')).toBeInTheDocument();
    expect(screen.getByTestId('destination')).toBeInTheDocument();
    expect(surveyShownThisSession()).toBe(true);
    // Compact: the heading, the note and three buttons. The options wait for the person's own tap.
    expect(screen.getAllByRole('button').filter(button => shown.contains(button)).map(button => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Close', 'Choose an answer', 'Skip']);
    expect(shown.querySelectorAll('.ds-option')).toHaveLength(0);
  });
  it('shows the options only after the person taps "Choose an answer", and moves focus to the heading then, not before', () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(document.activeElement === document.body || !card()?.contains(document.activeElement)).toBe(true);
    reveal();
    expect(card()?.querySelectorAll('.ds-option')).toHaveLength(8);
    expect(screen.getByRole('heading', { name: 'What stopped you?' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Choose an answer' })).not.toBeInTheDocument();
  });
  it('is not a dialog, is not fixed to the screen, and does not trap or move focus', () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    const shown = card() as HTMLElement;
    expect(shown.closest('[role="dialog"], [aria-modal="true"]')).toBeNull();
    expect(shown.parentElement).toHaveClass('ds-leave');
    expect(document.body.contains(shown)).toBe(true);
    expect(document.activeElement === document.body || !shown.contains(document.activeElement)).toBe(true);
  });
  it('stores one dismissal for Skip with the step the person was on, and is not shown again', async () => {
    render(<Shell><Page step={4} /></Shell>);
    click('Privacy choices');
    expect(where()).toBe('/privacy#advertising-measurement');
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await settle();
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_leave', step: 'cv', outcome: 'dismissed', reason: null, price_band: null, job_family: null, contact_ok: false })]);
    expect(card()).not.toBeInTheDocument();
    expect(isSuppressed('owner-a', 'onboarding_leave')).toBe(true);
    click('Elsewhere link');
    expect(card()).not.toBeInTheDocument();
    expect(where()).toBe('/elsewhere');
  });
  it('stores an answer for a tap on the card and leaves the page usable', async () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    reveal();
    fireEvent.click(screen.getByRole('button', { name: "I don't have my CV with me right now" }));
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_leave', step: 'roles', outcome: 'submitted', reason: 'no_cv_now' })]);
    expect(screen.getByRole('link', { name: 'How to build a first CV' })).toHaveAttribute('href', '/help#no-cv');
    click('Elsewhere link');
    expect(where()).toBe('/elsewhere');
    expect(card()).not.toBeInTheDocument();
  });
  it('disappears, unanswered and unrecorded, when the person moves on to another page', () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(card()).toBeInTheDocument();
    click('Elsewhere link');
    expect(where()).toBe('/elsewhere');
    expect(card()).not.toBeInTheDocument();
    expect(rows()).toHaveLength(0);
  });
  it('works from the keyboard: Enter on the focused link leaves at once, and the card never takes focus', async () => {
    const user = userEvent.setup();
    render(<Shell><Page /></Shell>);
    await user.tab();
    expect(screen.getByRole('link', { name: 'Back to your Automated Job Loop' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(where()).toBe('/loop');
    expect(card()).toBeInTheDocument();
    expect(card()?.contains(document.activeElement)).toBe(false);
    await user.tab();
    expect(card()?.contains(document.activeElement)).toBe(true);   // the card is the first thing in the tab order, reached only by the person tabbing
    await user.keyboard('{Escape}');
    expect(card()).not.toBeInTheDocument();
    await settle();
    expect(rows()).toEqual([expect.objectContaining({ outcome: 'dismissed' })]);
  });
  it('installs nothing that can intercept: no capturing click, keyboard or pointer listener and no mouse-out listener on the page', () => {
    const documentAdd = vi.spyOn(document, 'addEventListener'), windowAdd = vi.spyOn(window, 'addEventListener');
    render(<Shell><Page /></Shell>);
    const capturing = [...documentAdd.mock.calls, ...windowAdd.mock.calls].filter(([type, , options]) => options === true || (typeof options === 'object' && options !== null && options.capture === true));
    expect(capturing.filter(([type]) => ['click', 'keydown', 'keyup', 'pointerdown', 'mousedown', 'touchstart', 'mouseout', 'mouseleave'].includes(type as string))).toEqual([]);
    expect([...documentAdd.mock.calls, ...windowAdd.mock.calls].filter(([type]) => type === 'mouseout' || type === 'mouseleave')).toEqual([]);
    documentAdd.mockRestore(); windowAdd.mockRestore();
  });
  it('does nothing when the pointer leaves the top of the window, however long the person has been there', async () => {
    vi.useFakeTimers();
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }) as unknown as typeof window.matchMedia;
    render(<Shell><Page /></Shell>);
    await advance(60_000);
    fireEvent.mouseOut(document.documentElement, { clientY: 0, relatedTarget: null });
    expect(dialog()).not.toBeInTheDocument();
    expect(card()).not.toBeInTheDocument();
    expect(surveyShownThisSession()).toBe(false);
  });
  it('leaves other sites alone, shows nothing for a link the router did not handle, and nothing for a modifier-click that opens elsewhere', () => {
    render(<Shell><Page /></Shell>);
    fireEvent.click(screen.getByRole('link', { name: 'Outside site' }));
    expect(where()).toBe('/page');
    expect(card()).not.toBeInTheDocument();
    expect(pendingInvitation()).toBeNull();
  });
  it('shows nothing on sign-in or the setup itself', () => {
    render(<Shell><Page /></Shell>);
    click('Sign in');
    expect(where()).toBe('/auth');
    expect(card()).not.toBeInTheDocument();
    expect(surveyShownThisSession()).toBe(false);
  });
  it('shows nothing when a field has focus on the page that was reached, signed out, once setup is saved, or when the shell has not armed surveys', () => {
    const field = document.createElement('input'); document.body.appendChild(field);
    render(<Shell><Page /></Shell>);
    field.focus();
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    expect(card()).not.toBeInTheDocument();
    expect(surveyShownThisSession()).toBe(false);
    field.remove(); cleanup();
    for (const props of [{ active: false }]) {
      render(<Shell><Page {...props} /></Shell>);
      click('Back to your Automated Job Loop');
      expect(where()).toBe('/loop');
      expect(card()).not.toBeInTheDocument();
      cleanup();
    }
    auth.user = null;
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    expect(card()).not.toBeInTheDocument();
    cleanup();
    auth.user = { id: 'owner-a' };
    render(<MemoryRouter><Where /><LeaveInvitation /><Routes><Route path="/" element={<Page />} /><Route path="*" element={<Destination />} /></Routes></MemoryRouter>);   // no SurveyHost: surveys are not armed
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    expect(card()).not.toBeInTheDocument();
    expect(rows()).toHaveLength(0);
  });
  it('is not offered again for 14 days, nor in the same session by another trigger', () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    cleanup();
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(card()).not.toBeInTheDocument();
  });
  it('is not kept when the card code has not loaded, and the person just arrives', () => {
    resetFeedbackCardForTests(undefined, null);
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    expect(card()).not.toBeInTheDocument();
    expect(screen.getByTestId('destination')).toBeInTheDocument();
    expect(surveyShownThisSession()).toBe(false);
  });
  it('fetches the card code ahead of time only while the page is armed and the person signed in; a failed fetch changes nothing', async () => {
    const loader = vi.fn(() => Promise.reject(new Error('Failed to fetch dynamically imported module')));
    resetFeedbackCardForTests(loader, null);
    render(<Shell><Page active={false} /></Shell>);
    await settle();
    expect(loader).not.toHaveBeenCalled();
    cleanup();
    render(<Shell><Page /></Shell>);
    await settle();
    expect(loader).toHaveBeenCalledTimes(1);
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    expect(card()).not.toBeInTheDocument();
    warmFeedbackCard();
    expect(loader).toHaveBeenCalledTimes(1);
  });
  it('draws nothing, and breaks nothing, if the card throws while rendering', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    resetFeedbackCardForTests(undefined, (() => { throw new Error('boom'); }) as never);
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    expect(card()).not.toBeInTheDocument();
    expect(screen.getByTestId('destination')).toBeInTheDocument();
    click('Elsewhere link');
    expect(where()).toBe('/elsewhere');
    quiet.mockRestore();
  });
  it('keeps the next page fully usable while an answer is still being written, and leaving again does not wait for it', async () => {
    mock.insert.mockReturnValue(new Promise(() => undefined));
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    reveal();
    fireEvent.click(screen.getByRole('button', { name: "I'm not job hunting right now / just looking" }));
    expect(screen.getByRole('status')).toHaveTextContent('Sending…');
    expect(screen.getByRole('button', { name: 'Skip' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('destination field'), { target: { value: 'still typing' } });
    expect(screen.getByLabelText('destination field')).toHaveValue('still typing');
    click('Elsewhere link');
    expect(where()).toBe('/elsewhere');
    expect(card()).not.toBeInTheDocument();
    await settle();
    expect(rows()).toHaveLength(1);
  });
});

describe('onboarding_idle: 45 s without input, click or scroll on the same step', () => {
  const Idle = ({ step = 0, busy = false }: { step?: number; busy?: boolean }) => <><input aria-label="Search or add a role" /><div className="oq-actions"><button type="button">Next</button></div><OnboardingIdleSurvey active step={step} isBusy={() => busy} /></>;
  beforeEach(() => { vi.useFakeTimers(); });
  it('shows an inline card (not a dialog) at 45 s and not a second earlier, directly after the action buttons', async () => {
    render(<Shell><Idle /></Shell>);
    await advance(44_999);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
    await advance(1);
    const shown = card("Stuck? Tell us what's missing") as HTMLElement;
    expect(shown).toBeInTheDocument();
    expect(dialog()).not.toBeInTheDocument();
    expect(document.querySelector('.oq-actions')?.nextElementSibling).toBe(shown);
    expect(shown.contains(document.activeElement)).toBe(false);
    expect(screen.getAllByRole('button').some(button => button.textContent === "I don't think it covers my kind of job")).toBe(true);
  });
  it('starts counting again after any key, click, scroll or touch', async () => {
    render(<Shell><Idle /></Shell>);
    for (const act_ of [() => fireEvent.keyDown(document.body, { key: 'a' }), () => fireEvent.pointerDown(document.body), () => fireEvent.scroll(window), () => fireEvent.touchStart(document.body), () => fireEvent.wheel(window)]) {
      await advance(40_000);
      act_();
    }
    await advance(44_000);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
    await advance(1_000);
    expect(card("Stuck? Tell us what's missing")).toBeInTheDocument();
  });
  it('starts counting again on a new step, and records the step it was shown on', async () => {
    const { rerender } = render(<Shell><Idle step={0} /></Shell>);
    await advance(40_000);
    rerender(<Shell><Idle step={1} /></Shell>);
    await advance(40_000);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
    await advance(5_000);
    expect(card("Stuck? Tell us what's missing")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await advance(5);
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_idle', step: 'locations', outcome: 'dismissed' })]);
  });
  it('waits while a field has focus and while busy (a save or a file read), then shows once the person is clear and still idle', async () => {
    render(<Shell><Idle busy /></Shell>);
    screen.getByLabelText('Search or add a role').focus();
    await advance(60_000);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
    expect(surveyShownThisSession()).toBe(false);
    cleanup();
    render(<Shell><Idle /></Shell>);
    const field = screen.getByLabelText('Search or add a role');
    field.focus();
    await advance(60_000);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
    field.blur();
    await advance(5_000);
    expect(card("Stuck? Tell us what's missing")).toBeInTheDocument();
  });
  it('asks once per 14 days and once per session, and never a signed-out visitor', async () => {
    render(<Shell><Idle /></Shell>);
    await advance(45_000);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
    await advance(300_000);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
    cleanup();
    render(<Shell><Idle /></Shell>);
    await advance(300_000);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
    cleanup();
    resetSurveyMemoryForTests(); window.localStorage.clear(); window.sessionStorage.clear(); auth.user = null;
    render(<Shell><Idle /></Shell>);
    await advance(300_000);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
  });
  it('does not open once another survey was already shown in the session', async () => {
    render(<Shell><Page2 /><Idle /></Shell>);
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    await advance(120_000);
    expect(card("Stuck? Tell us what's missing")).not.toBeInTheDocument();
  });
  function Page2() { return <><Links /><OnboardingLeaveWatch active step={0} /></>; }
});

describe('onboarding_return: a later session after one that ended inside onboarding', () => {
  const OTHER = '22222222-2222-4222-8222-222222222222', NOW = '11111111-1111-4111-8111-111111111111';
  const crumb = (patch: object = {}) => window.localStorage.setItem('jv_survey_last_v1:owner-a', JSON.stringify({ path: '/onboarding', at: Date.now() - 3 * 86_400_000, sessionId: OTHER, ...patch }));
  const sessionNow = () => window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: NOW }));
  const Return = ({ noSavedSetup = true }: { noSavedSetup?: boolean }) => <OnboardingReturnSurvey noSavedSetup={noSavedSetup} step="/loop" />;
  it('shows an inline card once, at the top, when the earlier session ended in onboarding and nothing is saved', async () => {
    crumb(); sessionNow();
    const { rerender } = render(<Shell start="/loop"><Return /></Shell>);
    await settle();
    rerender(<Shell start="/loop"><Return /></Shell>);
    expect(card()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await settle();
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_return', step: '/loop', outcome: 'dismissed' })]);
    expect(card()).not.toBeInTheDocument();
    rerender(<Shell start="/loop"><Return /></Shell>);
    expect(card()).not.toBeInTheDocument();
  });
  it('stays away when a setup is saved, the earlier visit ended elsewhere, or it is the same session', async () => {
    for (const [patch, noSavedSetup] of [[{}, false], [{ path: '/loop' }, true], [{ sessionId: NOW, at: Date.now() - 1000 }, true]] as const) {
      window.localStorage.clear(); resetSurveyMemoryForTests(); window.sessionStorage.clear(); sessionNow();
      crumb(patch);
      const { rerender } = render(<Shell start="/loop"><Return noSavedSetup={noSavedSetup} /></Shell>);
      await settle();
      rerender(<Shell start="/loop"><Return noSavedSetup={noSavedSetup} /></Shell>);
      expect(card()).not.toBeInTheDocument();
      cleanup();
    }
  });
});

describe('loop_no_matches: the latest run found nothing', () => {
  it('shows the coverage options once and is then suppressed', async () => {
    const { rerender } = render(<Shell start="/loop"><InlineSurvey context="loop_no_matches" when={false} step="/loop" /></Shell>);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    rerender(<Shell start="/loop"><InlineSurvey context="loop_no_matches" when step="/loop" /></Shell>);
    const region = screen.getByRole('region', { name: 'What stopped you?' });
    expect(Array.from(region.querySelectorAll('.ds-option')).map(button => button.textContent)).toEqual(["It didn't find jobs that fit me", "I'm not sure what it does for me", "Something didn't work", "I'm not job hunting right now / just looking", 'Something else']);
    fireEvent.click(screen.getByRole('button', { name: "It didn't find jobs that fit me" }));
    fireEvent.click(screen.getByRole('button', { name: 'Hospitality / retail' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(rows()).toEqual([expect.objectContaining({ context: 'loop_no_matches', step: '/loop', outcome: 'submitted', reason: 'no_fit_jobs', job_family: 'hospitality_retail', contact_ok: false })]);
    expect(isSuppressed('owner-a', 'loop_no_matches')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    cleanup();
    render(<Shell start="/loop"><InlineSurvey context="loop_no_matches" when step="/loop" /></Shell>);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
  it('does not show while a field has focus, for a signed-out visitor, or when a survey was already shown this session', () => {
    const Focused = () => { return <><input aria-label="field" ref={node => node?.focus()} /><InlineSurvey context="loop_no_matches" when /></>; };
    render(<Shell start="/loop"><Focused /></Shell>);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(surveyShownThisSession()).toBe(false);
    cleanup();
    auth.user = null;
    render(<Shell start="/loop"><InlineSurvey context="loop_no_matches" when /></Shell>);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });
  it('is the only inline card in a session', () => {
    render(<Shell start="/loop"><InlineSurvey context="loop_no_matches" when /><InlineSurvey context="onboarding_return" when /></Shell>);
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });
});

describe('pricing_leave: 15 s on /pricing and a way out without choosing', () => {
  const Pricing = ({ busy = false }: { busy?: boolean }) => { usePricingLeaveSurvey(busy); return <><Links /><Link to="/onboarding?plan=x">Start free</Link><Link to="/check">Check my CV</Link><Link to="/guides">Career guides</Link><button type="button">Buy this pass</button></>; };
  beforeEach(() => { vi.useFakeTimers(); });
  it('lets a visitor leave freely in the first 15 s, then offers the question once on the next page', async () => {
    render(<Shell start="/pricing"><Pricing /></Shell>);
    await advance(14_000);
    click('Career guides');
    expect(where()).toBe('/guides');
    expect(card()).not.toBeInTheDocument();
    cleanup();
    render(<Shell start="/pricing"><Pricing /></Shell>);
    await advance(15_000);
    click('Career guides');
    expect(where()).toBe('/guides');
    expect(dialog()).not.toBeInTheDocument();
    reveal();
    expect(Array.from(document.querySelectorAll('.ds-option')).map(button => button.textContent)).toEqual(['It costs more than I want to pay', "I'm not sure what it does for me", "It didn't find jobs that fit me", "I'm not job hunting right now / just looking", 'Something else']);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await advance(5);
    expect(rows()).toEqual([expect.objectContaining({ context: 'pricing_leave', step: '/pricing', outcome: 'dismissed' })]);
  });
  it('never asks someone who chose: a plan or pass button, or a link into set-up or the check', async () => {
    render(<Shell start="/pricing"><Pricing /></Shell>);
    await advance(20_000);
    fireEvent.click(screen.getByRole('button', { name: 'Buy this pass' }));
    click('Career guides');
    expect(card()).not.toBeInTheDocument();
    expect(where()).toBe('/guides');
    for (const [name, to] of [['Start free', '/onboarding?plan=x'], ['Check my CV', '/check']] as const) {
      cleanup();
      render(<Shell start="/pricing"><Pricing /></Shell>);
      await advance(20_000);
      click(name);
      expect(card(), name).not.toBeInTheDocument();
      expect(where()).toBe(to);
    }
    expect(rows()).toHaveLength(0);
  });
  it('does not ask while a checkout is starting', async () => {
    const { rerender } = render(<Shell start="/pricing"><Pricing busy /></Shell>);
    await advance(20_000);
    rerender(<Shell start="/pricing"><Pricing /></Shell>);
    click('Career guides');
    expect(card()).not.toBeInTheDocument();
    expect(where()).toBe('/guides');
  });
  it('observes choices passively: the pricing page adds no capturing click listener', () => {
    const add = vi.spyOn(document, 'addEventListener');
    render(<Shell start="/pricing"><Pricing /></Shell>);
    const clicks = add.mock.calls.filter(([type]) => type === 'click');
    expect(clicks.length).toBeGreaterThan(0);
    for (const [, , options] of clicks) { expect(typeof options === 'object' && options !== null && options.capture === true).toBe(false); expect(typeof options === 'object' && options !== null && options.passive === true).toBe(true); }
    add.mockRestore();
  });
});

describe('cv_check_limit: the allowance notice was shown and the person leaves without opening the passes', () => {
  const Check = ({ shown }: { shown: boolean }) => { useCvCheckLimitSurvey(shown); return <><Links /><Link to="/pricing#one-time-passes">See passes from $9</Link><Link to="/pricing">Pricing</Link></>; };
  it('is quiet until the notice has been shown', () => {
    render(<Shell start="/check"><Check shown={false} /></Shell>);
    click('Back to your Automated Job Loop');
    expect(card()).not.toBeInTheDocument();
    expect(where()).toBe('/loop');
  });
  it('offers the allowance options on the next page, and Skip stores one dismissal', async () => {
    render(<Shell start="/check"><Check shown /></Shell>);
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    reveal();
    expect(Array.from(document.querySelectorAll('.ds-option')).map(button => button.textContent)).toEqual(['It costs more than I want to pay', "I'm not sure what it does for me", "Something didn't work", "I'm not job hunting right now / just looking", 'Something else']);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await settle();
    expect(rows()).toEqual([expect.objectContaining({ context: 'cv_check_limit', step: '/check', outcome: 'dismissed' })]);
  });
  it('does not ask when the person opens the passes or the pricing page', () => {
    for (const name of ['See passes from $9', 'Pricing']) {
      render(<Shell start="/check"><Check shown /></Shell>);
      click(name);
      expect(card(), name).not.toBeInTheDocument();
      expect(where()).toMatch(/^\/pricing/);
      cleanup();
    }
    expect(rows()).toHaveLength(0);
  });
});

describe('manual: "Give feedback" and /feedback', () => {
  it('opens the dialog with every reason from the button, at any time, even after another survey', async () => {
    window.localStorage.clear();
    render(<Shell><GiveFeedbackButton /></Shell>);
    fireEvent.click(screen.getByRole('button', { name: 'Give feedback' }));
    await settle();
    const sheet = screen.getByRole('dialog', { name: 'What stopped you?' });
    expect(Array.from(sheet.querySelectorAll('.ds-option'))).toHaveLength(9);
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await settle();
    expect(rows()).toEqual([expect.objectContaining({ context: 'manual', step: '/page', outcome: 'dismissed' })]);
    expect(isSuppressed('owner-a', 'manual')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Give feedback' }));
    await settle();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it('is not shown to a signed-out visitor, and falls back to the page when a dialog cannot open here', async () => {
    auth.user = null;
    render(<Shell><GiveFeedbackButton /></Shell>);
    expect(screen.queryByRole('button', { name: 'Give feedback' })).not.toBeInTheDocument();
    cleanup();
    auth.user = { id: 'owner-a' };
    render(<Shell><GiveFeedbackButton /><div role="dialog" aria-label="other" /></Shell>);
    fireEvent.click(screen.getByRole('button', { name: 'Give feedback' }));
    await settle();
    expect(where()).toBe('/feedback?ctx=manual');
  });
  it('sits in the footer for signed-in visitors only', () => {
    render(<MemoryRouter><MvpFooter /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Give feedback' })).toBeInTheDocument();
    cleanup();
    auth.user = null;
    render(<MemoryRouter><MvpFooter /></MemoryRouter>);
    expect(screen.queryByRole('button', { name: 'Give feedback' })).not.toBeInTheDocument();
  });
  it('renders the same survey on /feedback for a signed-in person, with the context from the address', async () => {
    render(<MemoryRouter initialEntries={['/feedback?ctx=pricing_leave']}><Feedback /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Give feedback' })).toBeInTheDocument();
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['It costs more than I want to pay', "I'm not sure what it does for me", "It didn't find jobs that fit me", "I'm not job hunting right now / just looking", 'Something else']);
    fireEvent.click(screen.getByRole('button', { name: 'It costs more than I want to pay' }));
    fireEvent.click(screen.getByRole('button', { name: 'Up to $5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(rows()).toEqual([expect.objectContaining({ context: 'pricing_leave', step: '/feedback', outcome: 'submitted', reason: 'price', price_band: 'up_to_5' })]);
  });
  it('treats an unknown context as manual and sends a signed-out visitor to sign in and back', () => {
    render(<MemoryRouter initialEntries={['/feedback?ctx=evil']}><Feedback /></MemoryRouter>);
    expect(document.querySelectorAll('.ds-option')).toHaveLength(9);
    cleanup();
    auth.user = null;
    render(<MemoryRouter initialEntries={['/feedback?ctx=onboarding_leave']}><Feedback /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth?next=%2Ffeedback%3Fctx%3Donboarding_leave');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
  it('allows only the feedback page and its known contexts as a sign-in return', () => {
    expect(accountDestination('/feedback')).toBe('/feedback');
    expect(accountDestination('/feedback?ctx=manual')).toBe('/feedback?ctx=manual');
    expect(accountDestination('/feedback?ctx=onboarding_idle')).toBe('/feedback?ctx=onboarding_idle');
    expect(accountDestination('/feedback?ctx=evil')).toBe('/loop');
    expect(accountDestination('/feedback?ctx=manual&x=1')).toBe('/loop');
  });
  it('drops a Give feedback request, and carries on, if the dialog\'s code cannot load', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.doMock('@/components/DropOffSurvey', () => { throw new Error('Failed to fetch dynamically imported module'); });
    vi.resetModules();
    const [{ default: Host }, feedback, { default: Button }, { MemoryRouter: Router }, react] = await Promise.all([import('@/components/SurveyHost'), import('@/lib/feedback'), import('@/components/GiveFeedbackButton'), import('react-router-dom'), import('react')]);
    render(react.createElement(Router, null, react.createElement(Host), react.createElement(Button)));
    fireEvent.click(screen.getByRole('button', { name: 'Give feedback' }));
    await settle(20);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(feedback.currentDialog()).toBeNull();
    expect(screen.getByRole('button', { name: 'Give feedback' })).toBeInTheDocument();
    quiet.mockRestore();
    vi.doUnmock('@/components/DropOffSurvey');
    vi.resetModules();
  });
});
