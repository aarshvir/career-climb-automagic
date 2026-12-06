import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { canOpenSurvey, claimSurvey, openSurveyDialog, surveyBlocker, type FeedbackContext, type SurveyBlocker } from '@/lib/feedback';

/**
 * The triggers of the drop-off questionnaire (design of 6 Dec 2026). The app uses a plain BrowserRouter, which has no navigation blocker, so "about to leave" is read
 * from a click on an in-app link, caught before the router sees it: the survey sheet opens first and the original destination is continued to afterwards.
 * Signed-in people only; every trigger goes through the shared gate in `@/lib/feedback` (suppression, one per session, no open field, no request in flight, no other dialog).
 */
export const FINE_POINTER = '(hover: hover) and (pointer: fine)';

/** Where an in-app link goes (path, query and fragment), or null for anything the questionnaire never intercepts: other sites, new tabs, downloads, mail links, same-page links. */
export function internalDestination(anchor: HTMLAnchorElement): string | null {
  const raw = anchor.getAttribute('href');
  if (!raw || raw.startsWith('#') || /^(mailto|tel|javascript):/i.test(raw)) return null;
  if (anchor.target && anchor.target !== '_self') return null;
  if (anchor.hasAttribute('download') || /\bexternal\b/.test(anchor.getAttribute('rel') ?? '')) return null;
  let url: URL;
  try { url = new URL(anchor.href, window.location.href); } catch { return null; }
  if (url.origin !== window.location.origin) return null;
  if (url.pathname === window.location.pathname && url.search === window.location.search) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

export interface LeaveSurveyOptions {
  context: FeedbackContext;
  /** The page may offer this survey right now (e.g. onboarding with no saved setup). */
  armed: boolean;
  /** The onboarding step key or the page path to store with the answer. */
  step: () => string | null;
  isBusy?: () => boolean;
  /** True for a click that is the person choosing (a plan, a pass, the passes link): the page is then settled and never asks. */
  isChoice?: (target: Element) => boolean;
  /** The survey can only open once the page has been open this long (pricing: 15 s). */
  minPageMs?: number;
  /** Desktop only: the pointer leaving the top of the window after this long on the page also opens it. Omit for none. */
  topExitAfterMs?: number;
}

/** Asks once, when the person clicks an in-app link out of the page (or, on a desktop, moves the pointer out of the top of the window). */
export function useLeaveSurvey(options: LeaveSurveyOptions) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const latest = useRef(options);
  latest.current = options;
  const userId = user?.id;
  useEffect(() => {
    if (!options.armed || !userId) return;
    const mountedAt = Date.now();
    let settled = false, offered = false;
    const pageMs = () => Date.now() - mountedAt;
    const onClick = (event: MouseEvent) => {
      const now = latest.current, target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (now.isChoice?.(target)) { settled = true; return; }
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor || settled || offered || pageMs() < (now.minPageMs ?? 0)) return;
      const to = internalDestination(anchor);
      if (!to) return;
      const busy = now.isBusy?.() ?? false;
      if (!canOpenSurvey({ userId, context: now.context, busy })) return;
      event.preventDefault(); event.stopPropagation();
      offered = true;
      if (!openSurveyDialog({ userId, context: now.context, step: now.step(), leaveTo: to }, busy)) { offered = false; navigate(to); }
    };
    const onOut = (event: MouseEvent) => {
      const now = latest.current;
      if (now.topExitAfterMs === undefined || event.relatedTarget !== null || event.clientY > 0 || settled || offered || pageMs() < now.topExitAfterMs) return;
      if (typeof window.matchMedia !== 'function' || !window.matchMedia(FINE_POINTER).matches) return;
      const busy = now.isBusy?.() ?? false;
      if (!canOpenSurvey({ userId, context: now.context, busy })) return;
      offered = openSurveyDialog({ userId, context: now.context, step: now.step() }, busy);
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('mouseout', onOut);
    return () => { document.removeEventListener('click', onClick, true); document.removeEventListener('mouseout', onOut); };
  }, [options.armed, userId, navigate]);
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
/** After 15 s on /pricing: an in-app link away, or on a desktop the pointer leaving the top of the window, with no plan or pass chosen. */
export function usePricingLeaveSurvey(busy: boolean) {
  useLeaveSurvey({ context: 'pricing_leave', armed: true, step: () => '/pricing', isBusy: () => busy, isChoice: isPricingChoice, minPageMs: 15_000, topExitAfterMs: 15_000 });
}

/** A link to the pricing page (the passes) is "opening the passes". */
export function opensPasses(target: Element): boolean {
  if (target.closest('[data-analytics="off"]')) return false;
  const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
  if (!anchor) return false;
  try { return /^\/pricing(\/|$)/.test(new URL(anchor.href, window.location.href).pathname); } catch { return false; }
}
/** On /check, once the free-allowance notice has been shown: leaving by an in-app link without opening the passes. */
export function useCvCheckLimitSurvey(noticeShown: boolean) {
  useLeaveSurvey({ context: 'cv_check_limit', armed: noticeShown, step: () => '/check', isChoice: opensPasses });
}
