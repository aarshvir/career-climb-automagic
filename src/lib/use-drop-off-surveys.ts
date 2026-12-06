import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { claimSurvey, forgetInvitation, offerInvitation, surveyBlocker, type FeedbackContext, type SurveyBlocker } from '@/lib/feedback';
import { warmFeedbackCard } from '@/lib/feedback-card';

/** The layout phase in a browser (so an invitation exists before the next page's first paint); nothing on a server, where there is no page to leave. */
const useLayoutPhase = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * The triggers of the drop-off questionnaire (design of 6 Dec 2026, corrected after review). Nothing here intercepts, delays or redirects a click or a key: a person who
 * follows a link, uses the Back button or the browser's own history leaves at once. "Left an armed page" is read when the page unmounts; the only consequence is that
 * the NEXT page may show one voluntary card (see `LeaveInvitation`). Signed-in people only; every question goes through the shared gate in `@/lib/feedback`.
 */

export interface ArmedPageOptions {
  context: FeedbackContext;
  /** The page may lead to this question right now (e.g. onboarding with no saved setup). */
  armed: boolean;
  /** The onboarding step key or the page path to store with the answer. */
  step: () => string | null;
  /** True for a click that is the person choosing (a plan, a pass): the page is then settled and never leads to the question. A passive observer: the click is never touched. */
  isChoice?: (target: Element) => boolean;
  /** The page is settled by its own state (a purchase is under way). */
  settled?: boolean;
  /** Leaving counts only when the page has been open this long (pricing: 15 s). */
  minPageMs?: number;
}

/**
 * Marks the page as one whose abandonment is worth one question. While it is armed and the person is signed in, the question's card code is fetched ahead of time;
 * when the page goes away (an in-app navigation, Back, a link) while still armed, an invitation is remembered in memory for the next page. It runs in the layout phase of
 * the same commit that removes the page, so the next page can show the card in its very first paint.
 */
export function useArmedPage(options: ArmedPageOptions) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const userId = user?.id;
  const latest = useRef({ ...options, userId, pathname });
  const mountedAt = useRef(Date.now()), mountedPath = useRef(pathname);
  const chosen = useRef(false);
  const observes = !!options.isChoice;
  useLayoutPhase(() => { latest.current = { ...options, userId, pathname }; });
  // Only when this page mounts: an invitation from this same path is an earlier copy of this page, not a page that was left.
  useLayoutPhase(() => { forgetInvitation(mountedPath.current); }, []);
  useEffect(() => { if (options.settled) chosen.current = true; }, [options.settled]);
  useEffect(() => { if (options.armed && userId) warmFeedbackCard(); }, [options.armed, userId]);
  useEffect(() => {
    if (!observes) return;
    const onClick = (event: MouseEvent) => { if (event.target instanceof Element && latest.current.isChoice?.(event.target)) chosen.current = true; };
    document.addEventListener('click', onClick, { passive: true });
    return () => document.removeEventListener('click', onClick);
  }, [observes]);
  useLayoutPhase(() => () => {
    const now = latest.current;
    if (!now.armed || !now.userId || chosen.current || now.settled || Date.now() - mountedAt.current < (now.minPageMs ?? 0)) return;
    offerInvitation({ userId: now.userId, context: now.context, step: now.step(), fromPath: now.pathname });
  }, []);
}

const ACTIVITY = ['keydown', 'input', 'pointerdown', 'click', 'scroll', 'wheel', 'touchstart', 'touchmove'] as const;
const TRANSIENT: ReadonlySet<SurveyBlocker> = new Set<SurveyBlocker>(['focus', 'busy', 'request', 'dialog']);
export interface IdleSurveyOptions { context: FeedbackContext; active: boolean; stepKey: string; isBusy?: () => boolean; afterMs?: number }
/**
 * True once the person has done nothing (no key, input, click or scroll) for 45 s on the same step. A step change starts the count again.
 * If a field has focus or a request is in flight at that moment it asks again every 5 s while they stay idle, and never while they are active.
 */
export function useIdleSurvey({ context, active, stepKey, isBusy, afterMs = 45_000 }: IdleSurveyOptions): boolean {
  const { user } = useAuth();
  const userId = user?.id;
  const [shown, setShown] = useState(false);
  const busy = useRef(isBusy);
  busy.current = isBusy;
  useEffect(() => {
    if (!active || !userId || shown) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (delay: number) => { if (timer) clearTimeout(timer); timer = setTimeout(fire, delay); };
    function fire() {
      if (document.visibilityState === 'hidden') { arm(5_000); return; }
      const input = { userId, context, busy: busy.current?.() ?? false };
      if (claimSurvey(input)) { setShown(true); return; }
      const why = surveyBlocker(input);
      if (why && TRANSIENT.has(why)) arm(5_000);
    }
    const onActivity = () => arm(afterMs);
    for (const name of ACTIVITY) window.addEventListener(name, onActivity, { capture: true, passive: true });
    arm(afterMs);
    return () => { if (timer) clearTimeout(timer); for (const name of ACTIVITY) window.removeEventListener(name, onActivity, { capture: true } as EventListenerOptions); };
  }, [active, userId, stepKey, shown, context, afterMs]);
  return shown;
}

const CHOICE_PATH = /^\/(onboarding|check|cv-check|auth)(\/|$)/;
/** On /pricing a click is "choosing" when it is any button on the page (a plan or pass), or a link into the product itself (set-up, the CV Check, sign-in). The survey's own controls are never a choice. */
export function isPricingChoice(target: Element): boolean {
  if (target.closest('[data-analytics="off"]')) return false;
  if (target.closest('button')?.closest('main')) return true;
  const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
  if (!anchor) return false;
  try { return CHOICE_PATH.test(new URL(anchor.href, window.location.href).pathname); } catch { return false; }
}
/** After 15 s on /pricing, leaving without choosing a plan or pass (and with no purchase under way) leads to one question on the next page. */
export function usePricingLeaveSurvey(busy: boolean) {
  useArmedPage({ context: 'pricing_leave', armed: true, step: () => '/pricing', settled: busy, isChoice: isPricingChoice, minPageMs: 15_000 });
}

/** A link to the pricing page (the passes) is "opening the passes". */
export function opensPasses(target: Element): boolean {
  if (target.closest('[data-analytics="off"]')) return false;
  const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
  if (!anchor) return false;
  try { return /^\/pricing(\/|$)/.test(new URL(anchor.href, window.location.href).pathname); } catch { return false; }
}
/** On /check, once the free-allowance notice has been shown: leaving without opening the passes leads to one question on the next page. */
export function useCvCheckLimitSurvey(noticeShown: boolean) {
  useArmedPage({ context: 'cv_check_limit', armed: noticeShown, step: () => '/check', isChoice: opensPasses });
}
