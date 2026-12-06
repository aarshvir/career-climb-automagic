import { supabase } from '@/integrations/supabase/client';
import { cleanDetail, cleanStep, followUpFor, isFeedbackContext, type FeedbackContext, type FeedbackOutcome, type FeedbackReason, type PriceBand, PRICE_BANDS } from './feedback-codes';

export * from './feedback-codes';

/**
 * The drop-off questionnaire's rules (design of 6 Dec 2026), kept in one place:
 *  - a context is asked at most once per person per 14 days after it was shown or dismissed, and not again for 30 days after it was answered;
 *  - never two surveys in one session (one browser tab session); the "manual" context is a person's own request and is exempt from both limits;
 *  - never while a text field has focus, a request is in flight or another dialog is open;
 *  - the answer (or a dismissal) is one row in `jobvance_feedback_responses` through the existing Supabase client. No analytics event is sent from here.
 * Everything is stored per person in this browser only; the server limit (10 rows per person per day) backs it up.
 */
const BOOK_PREFIX = 'jv_survey_v1:';
const SESSION_KEY = 'jv_survey_session_v1';
const DAY = 86_400_000;
export const SHOWN_SUPPRESSION_MS = 14 * DAY;
export const SUBMITTED_SUPPRESSION_MS = 30 * DAY;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface Entry { shownAt?: number; dismissedAt?: number; submittedAt?: number }
type Book = Partial<Record<FeedbackContext, Entry>>;
const memory = new Map<string, string>();
function store(kind: 'local' | 'session') { try { return kind === 'local' ? window.localStorage : window.sessionStorage; } catch { return null; } }
function readItem(kind: 'local' | 'session', key: string): string | null {
  try { const value = store(kind)?.getItem(key); return value === undefined ? memory.get(`${kind}:${key}`) ?? null : value; } catch { return memory.get(`${kind}:${key}`) ?? null; }
}
function writeItem(kind: 'local' | 'session', key: string, value: string) {
  memory.set(`${kind}:${key}`, value);
  try { store(kind)?.setItem(key, value); } catch { /* This page only: the in-memory copy still limits repeats. */ }
}
function readBook(userId: string): Book {
  try { const parsed = JSON.parse(readItem('local', BOOK_PREFIX + userId) ?? 'null'); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Book : {}; } catch { return {}; }
}
function mark(userId: string, context: FeedbackContext, patch: Entry) {
  if (context === 'manual') return;
  const book = readBook(userId);
  writeItem('local', BOOK_PREFIX + userId, JSON.stringify({ ...book, [context]: { ...book[context], ...patch } }));
}
const recent = (at: number | undefined, window: number, now: number) => typeof at === 'number' && at <= now && now - at < window;
export function isSuppressed(userId: string, context: FeedbackContext, now = Date.now()): boolean {
  if (context === 'manual') return false;
  const entry = readBook(userId)[context];
  return !!entry && (recent(entry.shownAt, SHOWN_SUPPRESSION_MS, now) || recent(entry.dismissedAt, SHOWN_SUPPRESSION_MS, now) || recent(entry.submittedAt, SUBMITTED_SUPPRESSION_MS, now));
}
export const markShown = (userId: string, context: FeedbackContext, now = Date.now()) => mark(userId, context, { shownAt: now });
export const markDismissed = (userId: string, context: FeedbackContext, now = Date.now()) => mark(userId, context, { dismissedAt: now });
export const markSubmitted = (userId: string, context: FeedbackContext, now = Date.now()) => mark(userId, context, { submittedAt: now });
export const surveyShownThisSession = (): boolean => readItem('session', SESSION_KEY) !== null;
export const markSessionSurvey = (now = Date.now()) => writeItem('session', SESSION_KEY, String(now));
export function resetSurveyMemoryForTests() { memory.clear(); inFlight = 0; dialog = null; hostCount = 0; openings = 0; enabled = false; listeners.clear(); lastBreadcrumbs.clear(); tracked.clear(); }

/** Surveys are armed by the app shell (SurveyHost). Pages rendered on their own, as in most tests, never show one. */
let enabled = false;
export const setSurveysEnabled = (value: boolean) => { enabled = value; };
export const surveysEnabled = () => enabled;

let inFlight = 0;
/** True while a feedback request is on the wire. */
export const feedbackRequestInFlight = () => inFlight > 0;

const TEXT_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'image']);
/** A field a person could be typing in (text-like input, textarea, select or editable content) has focus. */
export function fieldHasFocus(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body) return false;
  if (active.isContentEditable || ['', 'true', 'plaintext-only'].includes(active.getAttribute('contenteditable') ?? 'no')) return true;
  if (active.tagName === 'TEXTAREA' || active.tagName === 'SELECT') return true;
  return active.tagName === 'INPUT' && !TEXT_INPUT_TYPES.has((active as HTMLInputElement).type);
}
const OTHER_DIALOG = '[role="dialog"],[role="alertdialog"],[aria-modal="true"],dialog[open]';
export const anotherDialogOpen = (): boolean => !!document.querySelector(OTHER_DIALOG);

export type SurveyBlocker = 'disabled' | 'signed_out' | 'suppressed' | 'session' | 'busy' | 'request' | 'dialog' | 'focus';
export interface GateInput { userId: string | null | undefined; context: FeedbackContext; busy?: boolean; now?: number }
/** Why a survey may not open right now, or null when it may. */
export function surveyBlocker({ userId, context, busy = false, now = Date.now() }: GateInput): SurveyBlocker | null {
  if (!enabled) return 'disabled';
  if (!userId) return 'signed_out';
  if (context !== 'manual') {
    if (isSuppressed(userId, context, now)) return 'suppressed';
    if (surveyShownThisSession()) return 'session';
  }
  if (busy) return 'busy';
  if (inFlight > 0) return 'request';
  if (dialog) return 'dialog';
  if (anotherDialogOpen()) return 'dialog';
  if (fieldHasFocus()) return 'focus';
  return null;
}
export const canOpenSurvey = (input: GateInput) => surveyBlocker(input) === null;
/** Claims the one survey of this session for an inline card: false when it may not show now. */
export function claimSurvey(input: GateInput): boolean {
  if (!canOpenSurvey(input)) return false;
  markShown(input.userId as string, input.context, input.now); if (input.context !== 'manual') markSessionSurvey(input.now);
  return true;
}

export interface DialogRequest { userId: string; context: FeedbackContext; step?: string | null; leaveTo?: string }
export type OpenDialog = DialogRequest & { seq: number };
let dialog: OpenDialog | null = null, hostCount = 0, openings = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
export const subscribeDialog = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const currentDialog = (): OpenDialog | null => dialog;
export function registerDialogHost(): () => void { hostCount += 1; return () => { hostCount = Math.max(0, hostCount - 1); }; }
/** Opens the one survey dialog. False (and nothing shown) when it may not open now, or no host is mounted. */
export function openSurveyDialog(request: DialogRequest, busy = false): boolean {
  if (hostCount === 0 || !canOpenSurvey({ userId: request.userId, context: request.context, busy })) return false;
  markShown(request.userId, request.context); if (request.context !== 'manual') markSessionSurvey();
  openings += 1; dialog = { ...request, seq: openings }; emit(); return true;
}
export function closeSurveyDialog() { if (!dialog) return; dialog = null; emit(); }

/** Where the previous page-load of this browser left the person, so a later session can ask once about a visit that ended inside setup. */
const CRUMB_PREFIX = 'jv_survey_last_v1:';
export interface Breadcrumb { path: string; at: number; sessionId: string | null }
const lastBreadcrumbs = new Map<string, Breadcrumb | null>();
/** People whose last place is kept: those who have been in onboarding (now or before). Nobody else has anything written to their browser by this. */
const tracked = new Set<string>();
function parseCrumb(raw: string | null): Breadcrumb | null {
  try { const value = JSON.parse(raw ?? 'null'); return value && typeof value.path === 'string' && typeof value.at === 'number' ? { path: value.path, at: value.at, sessionId: typeof value.sessionId === 'string' ? value.sessionId : null } : null; } catch { return null; }
}
/** Notes the current page for a person who has been in onboarding. The first call of a page load also remembers what the earlier visit left behind. */
export function noteLocation(userId: string, path: string, now = Date.now()) {
  if (!lastBreadcrumbs.has(userId)) lastBreadcrumbs.set(userId, parseCrumb(readItem('local', CRUMB_PREFIX + userId)));
  const here = cleanStep(path) ?? '/';
  if (lastBreadcrumbs.get(userId) || here === '/onboarding') tracked.add(userId);
  if (!tracked.has(userId)) return;
  writeItem('local', CRUMB_PREFIX + userId, JSON.stringify({ path: here, at: now, sessionId: analyticsSessionId() }));
}
export const previousVisit = (userId: string): Breadcrumb | null => lastBreadcrumbs.get(userId) ?? null;
/** A later session that began after one which ended inside onboarding. A new analytics session, or half an hour of silence, makes a session "later". */
export function previousSessionEndedInOnboarding(userId: string, now = Date.now()): boolean {
  const before = previousVisit(userId);
  if (!before || !/^\/onboarding$/.test(before.path)) return false;
  const current = analyticsSessionId();
  return before.sessionId !== null && current !== null ? before.sessionId !== current : now - before.at > 30 * 60_000;
}

/** The existing first-party analytics session id (persisted per tab by the tracker); null when there is none. Read-only: the tracker is not touched. */
export function analyticsSessionId(): string | null {
  try { const value = JSON.parse(window.sessionStorage.getItem('jv_visit_v2') ?? 'null'); return value && typeof value.id === 'string' && UUID.test(value.id) ? value.id : null; } catch { return null; }
}
export function appVersion(): string | null {
  const raw = (import.meta.env as Record<string, unknown>).VITE_APP_VERSION;
  return typeof raw === 'string' && /^[\w.+-]{1,40}$/.test(raw) ? raw : null;
}

export interface FeedbackAnswer {
  context: FeedbackContext; outcome: FeedbackOutcome; step?: string | null;
  reason?: FeedbackReason | null; priceBand?: PriceBand | null; detail?: string | null; contactOk?: boolean;
}
export interface FeedbackRow {
  context: FeedbackContext; step: string | null; outcome: FeedbackOutcome; reason: FeedbackReason | null; price_band: PriceBand | null;
  detail: string | null; contact_ok: boolean; app_version: string | null; session_id: string | null;
}
/** The row exactly as inserted: a dismissal carries no answer; the price chip and the text only travel with the reason that asks for them. */
export function buildFeedbackRow(answer: FeedbackAnswer): FeedbackRow {
  const submitted = answer.outcome === 'submitted' && !!answer.reason;
  const follow = submitted ? followUpFor(answer.reason as FeedbackReason) : { kind: 'none' as const };
  const band = follow.kind === 'chips' && PRICE_BANDS.some(item => item.code === answer.priceBand) ? answer.priceBand ?? null : null;
  return {
    context: answer.context, step: cleanStep(answer.step), outcome: submitted ? 'submitted' : 'dismissed', reason: submitted ? answer.reason ?? null : null, price_band: band,
    detail: follow.kind === 'text' ? cleanDetail(answer.detail) : null, contact_ok: submitted && follow.kind !== 'none' && answer.contactOk === true,
    app_version: appVersion(), session_id: analyticsSessionId(),
  };
}

export interface FeedbackClient { from(table: 'jobvance_feedback_responses'): { insert(row: FeedbackRow): PromiseLike<{ error: unknown }> } }
const TIMEOUT_MS = 6000;
/** Inserts one row. Resolves true when it was stored; never rejects, so a failure can never block leaving a page. */
export async function sendFeedback(answer: FeedbackAnswer, options: { client?: FeedbackClient; timeoutMs?: number } = {}): Promise<boolean> {
  if (!isFeedbackContext(answer.context)) return false;
  const client = options.client ?? (supabase as unknown as FeedbackClient);
  inFlight += 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      Promise.resolve(client.from('jobvance_feedback_responses').insert(buildFeedbackRow(answer))),
      new Promise<{ error: unknown }>(resolve => { timer = setTimeout(() => resolve({ error: new Error('FEEDBACK_TIMEOUT') }), options.timeoutMs ?? TIMEOUT_MS); }),
    ]);
    return !result.error;
  } catch { return false; } finally { if (timer) clearTimeout(timer); inFlight = Math.max(0, inFlight - 1); }
}

/** The latest run (the first in the list) finished and found no match: the loop_no_matches trigger. */
export function latestRunFoundNothing(runs: ReadonlyArray<{ status: string; opportunityIds: readonly string[] }> | undefined): boolean {
  const latest = runs?.[0];
  return !!latest && latest.status === 'completed' && latest.opportunityIds.length === 0;
}
