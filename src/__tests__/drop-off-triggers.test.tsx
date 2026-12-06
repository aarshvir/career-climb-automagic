import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode } from 'react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SurveyHost from '@/components/SurveyHost';
import GiveFeedbackButton from '@/components/GiveFeedbackButton';
import MvpFooter from '@/components/layout/MvpFooter';
import { InlineSurvey, OnboardingReturnSurvey, OnboardingSurveys } from '@/components/DropOffSurveys';
import Feedback from '@/pages/Feedback';
import { accountDestination } from '@/lib/account-return';
import { isSuppressed, resetSurveyMemoryForTests, surveyShownThisSession } from '@/lib/feedback';
import { useCvCheckLimitSurvey, usePricingLeaveSurvey } from '@/lib/use-drop-off-surveys';

/**
 * Every trigger of the drop-off questionnaire (design of 6 Dec 2026): it fires once, respects the limits, never fires while a field has focus, and "Skip and leave" leaves at
 * once. The Supabase client is a recorder and every time-based case runs on a controlled clock: nothing leaves the test, all data is fictional.
 */
vi.unmock('react-router-dom');
vi.unmock('@tanstack/react-query');
const auth = vi.hoisted(() => ({ user: { id: 'owner-a' } as { id: string } | null }));
const mock = vi.hoisted(() => ({ insert: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: auth.user, loading: false, authError: null }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ insert: mock.insert }) } }));

const rows = () => mock.insert.mock.calls.map(call => call[0] as Record<string, unknown>);
function Where() { const location = useLocation(); return <p data-testid="where">{location.pathname}{location.search}{location.hash}</p>; }
const where = () => screen.getByTestId('where').textContent;
const Shell = ({ children, start = '/page' }: { children: ReactNode; start?: string }) => <MemoryRouter initialEntries={[start]}><SurveyHost /><Where />
  <Routes><Route path="*" element={<main>{children}</main>} /></Routes></MemoryRouter>;
const Links = () => <nav>
  <Link to="/loop">Back to your Automated Job Loop</Link>
  <Link to="/privacy#advertising-measurement">Privacy choices</Link>
  <a href="https://example.com/outside">Outside site</a>
  <a href="#top">Same page</a>
  <a href="/loop" target="_blank" rel="noreferrer">New tab</a>
  <a href="mailto:team@example.invalid">Mail</a>
</nav>;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const fineHover = (matches: boolean) => { window.matchMedia = vi.fn().mockReturnValue({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }) as unknown as typeof window.matchMedia; };
const click = (name: string | RegExp, init: MouseEventInit = {}) => fireEvent.click(screen.getByRole('link', { name }), init);
const dialog = () => screen.queryByRole('dialog');
const settle = (ms = 5) => act(async () => { if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms); else await new Promise(resolve => setTimeout(resolve, ms)); });
const openDialog = async () => { await settle(); return screen.getByRole('dialog'); };
beforeEach(() => { window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests(); auth.user = { id: 'owner-a' }; mock.insert.mockReset(); mock.insert.mockResolvedValue({ error: null }); fineHover(false); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('onboarding_leave: a link out of setup', () => {
  const Page = ({ busy = false, active = true, step = 0 }: { busy?: boolean; active?: boolean; step?: number }) => <><Links /><input aria-label="Search or add a role" /><OnboardingSurveys active={active} step={step} isBusy={() => busy} /></>;
  it('opens the sheet first, with "Skip and leave"; skipping continues to the original destination at once and stores one dismissal', async () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    const sheet = await openDialog();
    expect(where()).toBe('/page');
    expect(sheet).toHaveAccessibleName('What stopped you?');
    mock.insert.mockReturnValue(new Promise(() => undefined));
    fireEvent.click(screen.getByRole('button', { name: 'Skip and leave' }));
    expect(where()).toBe('/loop');
    expect(dialog()).not.toBeInTheDocument();
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_leave', step: 'roles', outcome: 'dismissed', reason: null })]);
    expect(isSuppressed('owner-a', 'onboarding_leave')).toBe(true);
  });
  it('continues to the original destination, fragment included, after an answer is stored', async () => {
    render(<Shell><Page step={4} /></Shell>);
    click('Privacy choices');
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: "I don't have my CV with me right now" }));
    await settle();
    expect(where()).toBe('/privacy#advertising-measurement');
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_leave', step: 'cv', outcome: 'submitted', reason: 'no_cv_now' })]);
  });
  it('waits for the row before continuing', async () => {
    let release: (value: { error: null }) => void = () => undefined;
    mock.insert.mockReturnValue(new Promise(resolve => { release = resolve; }));
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: "I'm not job hunting right now / just looking" }));
    expect(where()).toBe('/page');
    await act(async () => { release({ error: null }); });
    expect(where()).toBe('/loop');
  });
  it('appears once: closing it still continues to where the person was going, and the next link just leaves', async () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(dialog()).not.toBeInTheDocument();
    expect(where()).toBe('/loop');
    click('Privacy choices');
    expect(dialog()).not.toBeInTheDocument();
    expect(where()).toBe('/privacy#advertising-measurement');
    expect(rows()).toHaveLength(1);
  });
  it('never intercepts other sites, new tabs, mail, same-page links or a click with a modifier key', async () => {
    render(<Shell><Page /></Shell>);
    for (const [name, init] of [['Outside site', {}], ['Same page', {}], ['New tab', {}], ['Mail', {}], ['Back to your Automated Job Loop', { ctrlKey: true }], ['Back to your Automated Job Loop', { metaKey: true }], ['Back to your Automated Job Loop', { shiftKey: true }], ['Back to your Automated Job Loop', { button: 1 }]] as const) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
      screen.getByRole('link', { name }).dispatchEvent(event);
      await settle();
      expect(dialog(), name).not.toBeInTheDocument();
    }
    expect(surveyShownThisSession()).toBe(false);
    expect(rows()).toHaveLength(0);
  });
  it('stays out of the way while a field has focus, while the page is busy, once setup is saved, signed out, or when nothing armed it', async () => {
    render(<Shell><Page /></Shell>);
    screen.getByLabelText('Search or add a role').focus();
    click('Back to your Automated Job Loop');
    expect(dialog()).not.toBeInTheDocument();
    expect(where()).toBe('/loop');
    expect(surveyShownThisSession()).toBe(false);
    cleanup();
    for (const props of [{ busy: true }, { active: false }]) {
      render(<Shell><Page {...props} /></Shell>);
      click('Back to your Automated Job Loop');
      expect(dialog()).not.toBeInTheDocument();
      expect(where()).toBe('/loop');
      cleanup();
    }
    auth.user = null;
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(dialog()).not.toBeInTheDocument();
    expect(where()).toBe('/loop');
    cleanup();
    auth.user = { id: 'owner-a' };
    render(<MemoryRouter><Where /><Page /></MemoryRouter>);   // no SurveyHost: surveys are not armed
    click('Back to your Automated Job Loop');
    expect(where()).toBe('/loop');
    expect(rows()).toHaveLength(0);
  });
  it('is not offered again for 14 days, nor in the same session by another trigger', async () => {
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    await openDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Skip and leave' }));
    cleanup();
    render(<Shell><Page /></Shell>);
    click('Back to your Automated Job Loop');
    expect(dialog()).not.toBeInTheDocument();
  });
  it('on a desktop opens after 20 s when the pointer leaves the top of the window, once, with a plain "Skip"', async () => {
    vi.useFakeTimers();
    fineHover(true);
    render(<Shell><Page /></Shell>);
    await advance(19_000);
    fireEvent.mouseOut(document.documentElement, { clientY: 0, relatedTarget: null });
    expect(dialog()).not.toBeInTheDocument();
    await advance(1_000);
    fireEvent.mouseOut(document.documentElement, { clientY: 300, relatedTarget: null });
    expect(dialog()).not.toBeInTheDocument();
    fireEvent.mouseOut(document.documentElement, { clientY: 0, relatedTarget: document.body });
    expect(dialog()).not.toBeInTheDocument();
    fireEvent.mouseOut(document.documentElement, { clientY: 0, relatedTarget: null });
    await openDialog();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip and leave' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_leave', outcome: 'dismissed' })]);
    fireEvent.mouseOut(document.documentElement, { clientY: 0, relatedTarget: null });
    expect(dialog()).not.toBeInTheDocument();
  });
  it('does not use the top-exit on a touch screen', async () => {
    vi.useFakeTimers();
    fineHover(false);
    render(<Shell><Page /></Shell>);
    await advance(60_000);
    fireEvent.mouseOut(document.documentElement, { clientY: 0, relatedTarget: null });
    expect(dialog()).not.toBeInTheDocument();
  });
});

describe('onboarding_idle: 45 s without input, click or scroll on the same step', () => {
  const Idle = ({ step = 0, busy = false }: { step?: number; busy?: boolean }) => <><input aria-label="Search or add a role" /><OnboardingSurveys active step={step} isBusy={() => busy} /></>;
  const card = () => screen.queryByRole('region', { name: "Stuck? Tell us what's missing" });
  beforeEach(async () => { await import('@/components/DropOffSurvey'); vi.useFakeTimers(); });
  it('shows an inline card (not a dialog) at 45 s and not a second earlier', async () => {
    render(<Shell><Idle /></Shell>);
    await advance(44_999);
    expect(card()).not.toBeInTheDocument();
    await advance(1);
    expect(card()).toBeInTheDocument();
    expect(dialog()).not.toBeInTheDocument();
    expect(screen.getAllByRole('button').some(button => button.textContent === "I don't think it covers my kind of job")).toBe(true);
  });
  it('starts counting again after any key, click, scroll or touch', async () => {
    render(<Shell><Idle /></Shell>);
    for (const act_ of [() => fireEvent.keyDown(document.body, { key: 'a' }), () => fireEvent.pointerDown(document.body), () => fireEvent.scroll(window), () => fireEvent.touchStart(document.body), () => fireEvent.wheel(window)]) {
      await advance(40_000);
      act_();
    }
    await advance(44_000);
    expect(card()).not.toBeInTheDocument();
    await advance(1_000);
    expect(card()).toBeInTheDocument();
  });
  it('starts counting again on a new step', async () => {
    const { rerender } = render(<Shell><Idle step={0} /></Shell>);
    await advance(40_000);
    rerender(<Shell><Idle step={1} /></Shell>);
    await advance(40_000);
    expect(card()).not.toBeInTheDocument();
    await advance(5_000);
    expect(card()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(rows()).toEqual([expect.objectContaining({ context: 'onboarding_idle', step: 'locations', outcome: 'dismissed' })]);
  });
  it('waits while a field has focus and while busy, then shows once the person is clear and still idle', async () => {
    render(<Shell><Idle busy /></Shell>);
    screen.getByLabelText('Search or add a role').focus();
    await advance(60_000);
    expect(card()).not.toBeInTheDocument();
    expect(surveyShownThisSession()).toBe(false);
    cleanup();
    render(<Shell><Idle /></Shell>);
    const field = screen.getByLabelText('Search or add a role');
    field.focus();
    await advance(60_000);
    expect(card()).not.toBeInTheDocument();
    field.blur();
    await advance(5_000);
    expect(card()).toBeInTheDocument();
  });
  it('asks once per 14 days and once per session, and never a signed-out visitor', async () => {
    render(<Shell><Idle /></Shell>);
    await advance(45_000);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(card()).not.toBeInTheDocument();
    await advance(300_000);
    expect(card()).not.toBeInTheDocument();
    cleanup();
    render(<Shell><Idle /></Shell>);
    await advance(300_000);
    expect(card()).not.toBeInTheDocument();
    cleanup();
    resetSurveyMemoryForTests(); window.localStorage.clear(); window.sessionStorage.clear(); auth.user = null;
    render(<Shell><Idle /></Shell>);
    await advance(300_000);
    expect(card()).not.toBeInTheDocument();
  });
  it('does not open once a leave sheet was already shown in the session', async () => {
    render(<Shell><Links /><Idle /></Shell>);
    click('Back to your Automated Job Loop');
    await settle(10);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await advance(120_000);
    expect(card()).not.toBeInTheDocument();
  });
});

describe('onboarding_return: a later session after one that ended inside onboarding', () => {
  const OTHER = '22222222-2222-4222-8222-222222222222', NOW = '11111111-1111-4111-8111-111111111111';
  const crumb = (patch: object = {}) => window.localStorage.setItem('jv_survey_last_v1:owner-a', JSON.stringify({ path: '/onboarding', at: Date.now() - 3 * 86_400_000, sessionId: OTHER, ...patch }));
  const sessionNow = () => window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: NOW }));
  const Return = ({ noSavedSetup = true }: { noSavedSetup?: boolean }) => <OnboardingReturnSurvey noSavedSetup={noSavedSetup} step="/loop" />;
  const card = () => screen.queryByRole('region', { name: 'What stopped you?' });
  it('shows an inline card once, at the top, when the earlier session ended in onboarding and nothing is saved', async () => {
    crumb(); sessionNow();
    const { rerender } = render(<Shell start="/loop"><Return /></Shell>);
    await settle();
    rerender(<Shell start="/loop"><Return /></Shell>);
    expect(card()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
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
    fireEvent.change(screen.getByLabelText('Which job and city were you hoping for?'), { target: { value: 'Restaurant manager, Dubai' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Thanks, this goes straight to the team.');
    expect(rows()).toEqual([expect.objectContaining({ context: 'loop_no_matches', step: '/loop', outcome: 'submitted', reason: 'no_fit_jobs', detail: 'Restaurant manager, Dubai', contact_ok: false })]);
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
  const Pricing = ({ busy = false }: { busy?: boolean }) => { usePricingLeaveSurvey(busy); return <><Links /><Link to="/onboarding?plan=x">Start free</Link><Link to="/guides">Career guides</Link><button type="button">Buy this pass</button></>; };
  beforeEach(async () => { await import('@/components/DropOffSurvey'); vi.useFakeTimers(); });
  it('lets a visitor leave freely in the first 15 s, then asks once', async () => {
    render(<Shell start="/pricing"><Pricing /></Shell>);
    await advance(14_000);
    click('Career guides');
    expect(dialog()).not.toBeInTheDocument();
    expect(where()).toBe('/guides');
    cleanup();
    render(<Shell start="/pricing"><Pricing /></Shell>);
    await advance(15_000);
    click('Career guides');
    await openDialog();
    expect(where()).toBe('/pricing');
    expect(Array.from(document.querySelectorAll('.ds-option')).map(button => button.textContent)).toEqual(['It costs more than I want to pay', "I'm not sure what it does for me", "It didn't find jobs that fit me", "I'm not job hunting right now / just looking", 'Something else']);
    fireEvent.click(screen.getByRole('button', { name: 'Skip and leave' }));
    expect(where()).toBe('/guides');
    expect(rows()).toEqual([expect.objectContaining({ context: 'pricing_leave', step: '/pricing', outcome: 'dismissed' })]);
  });
  it('never asks someone who chose: a plan or pass button, or a link into set-up', async () => {
    render(<Shell start="/pricing"><Pricing /></Shell>);
    await advance(20_000);
    fireEvent.click(screen.getByRole('button', { name: 'Buy this pass' }));
    click('Career guides');
    expect(dialog()).not.toBeInTheDocument();
    expect(where()).toBe('/guides');
    cleanup();
    render(<Shell start="/pricing"><Pricing /></Shell>);
    await advance(20_000);
    click('Start free');
    expect(dialog()).not.toBeInTheDocument();
    expect(where()).toBe('/onboarding?plan=x');
    expect(rows()).toHaveLength(0);
  });
  it('does not ask while a checkout is starting, and on a desktop also asks when the pointer leaves the top', async () => {
    fineHover(true);
    const { rerender } = render(<Shell start="/pricing"><Pricing busy /></Shell>);
    await advance(20_000);
    fireEvent.mouseOut(document.documentElement, { clientY: 0, relatedTarget: null });
    expect(dialog()).not.toBeInTheDocument();
    rerender(<Shell start="/pricing"><Pricing /></Shell>);
    fireEvent.mouseOut(document.documentElement, { clientY: 0, relatedTarget: null });
    await openDialog();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
  });
});

describe('cv_check_limit: the allowance notice was shown and the person leaves without opening the passes', () => {
  const Check = ({ shown }: { shown: boolean }) => { useCvCheckLimitSurvey(shown); return <><Links /><Link to="/pricing#one-time-passes">See passes from $9</Link><Link to="/pricing">Pricing</Link></>; };
  it('is quiet until the notice has been shown', () => {
    render(<Shell start="/check"><Check shown={false} /></Shell>);
    click('Back to your Automated Job Loop');
    expect(dialog()).not.toBeInTheDocument();
    expect(where()).toBe('/loop');
  });
  it('asks once with the allowance options, and "Skip and leave" continues', async () => {
    render(<Shell start="/check"><Check shown /></Shell>);
    click('Back to your Automated Job Loop');
    await openDialog();
    expect(where()).toBe('/check');
    expect(Array.from(document.querySelectorAll('.ds-option')).map(button => button.textContent)).toEqual(['It costs more than I want to pay', "I'm not sure what it does for me", "Something didn't work", "I'm not job hunting right now / just looking", 'Something else']);
    fireEvent.click(screen.getByRole('button', { name: 'Skip and leave' }));
    expect(where()).toBe('/loop');
    expect(rows()).toEqual([expect.objectContaining({ context: 'cv_check_limit', step: '/check', outcome: 'dismissed' })]);
  });
  it('does not ask when the person opens the passes or the pricing page', async () => {
    for (const name of ['See passes from $9', 'Pricing']) {
      render(<Shell start="/check"><Check shown /></Shell>);
      click(name);
      expect(dialog(), name).not.toBeInTheDocument();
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
});
