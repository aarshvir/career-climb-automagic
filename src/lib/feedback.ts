import { supabase } from '@/integrations/supabase/client';
import { cleanStep, followUpFor, isFeedbackContext, type FeedbackContext, type FeedbackOutcome, type FeedbackReason, type JobFamily, type PriceBand, FEEDBACK_REASONS, JOB_FAMILIES, PRICE_BANDS } from './feedback-codes';
import { loadedFeedbackCard } from './feedback-card';

export * from './feedback-codes';

/**
 * The drop-off questionnaire's rules (design of 6 Dec 2026, corrected after review), kept in one place:
 *  - nothing ever intercepts a click or a key: a person who leaves a page leaves at once, and at most the NEXT page offers a card (see "invitation" below);
 *  - a context is asked at most once per person per 14 days after it was shown or dismissed, and not again for 30 days after it was answered;
 *  - never two surveys in one session (one browser tab session); the "manual" context is a person's own request and is exempt from both limits;
 *  - never while a field has focus, a request is in flight or another dialog is open;
 *  - the answer (or a dismissal) is one row in `jobvance_feedback_responses` through the existing Supabase client, with fixed choices only (no free text).
 *    One answer has one identity and one payload: the `submission_id` and the row are made when the person sends, and a retry sends exactly that row. Only a response
 *    with no error counts as stored (the table skips an exact retry without an error and refuses any other reuse of the id). No analytics event is sent from here.
 *    The row also names the person who answered (`user_id`, the account checked when they sent it). The table accepts it only when the request is signed by that same
 *    account, so a session that changed between the check and the write is refused and nothing is stored under either account.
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
export function resetSurveyMemoryForTests() { memory.clear(); inFlight = 0; dialog = null; hostCount = 0; openings = 0; enabled = false; listeners.clear(); lastBreadcrumbs.clear(); tracked.clear(); invitation = null; pending.clear(); }

/** Surveys are armed by the app shell (SurveyHost). Pages rendered on their own, as in most tests, never show one. */
let enabled = false;
export const setSurveysEnabled = (value: boolean) => { enabled = value; };
export const surveysEnabled = () => enabled;

let inFlight = 0;
/** True while a feedback request is on the wire and still inside its time limit. */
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

/** The manual "Give feedback" dialog: the person's own choice, so it may take focus. Nothing else opens a dialog. */
export interface DialogRequest { userId: string; context: FeedbackContext; step?: string | null }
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

/**
 * The invitation: when a signed-in person has left an armed page by in-app navigation, the NEXT page may show one voluntary card at the top of its content.
 * It is only ever remembered in this page's memory (no storage is written for it), it expires after 15 s, and it is offered only when the card's code is already
 * loaded, so the card appears in the same paint as the page it sits on and fails closed (shows nothing) when the code is missing.
 */
export interface Invitation { userId: string; context: FeedbackContext; step: string | null; fromPath: string; at: number }
export const INVITATION_TTL_MS = 15_000;
let invitation: Invitation | null = null;
/** Pages where an invitation never shows: sign-in, the setup itself, the feedback page and administration. */
const NEVER_ON = /^\/(auth|onboarding|feedback|admin|admin-original|admin2|marketing-admin)(\/|$)/;
/** Pages that mean "the person carried on" for a context, so no invitation shows there. */
const CARRIED_ON: Partial<Record<FeedbackContext, RegExp>> = { pricing_leave: /^\/(check|cv-check)(\/|$)/, cv_check_limit: /^\/pricing(\/|$)/ };
export function invitationAllowedOn(context: FeedbackContext, pathname: string): boolean {
  return !NEVER_ON.test(pathname) && !CARRIED_ON[context]?.test(pathname);
}
/** Remembers that this person left an armed page. False when nothing is kept (not armed by the shell, signed out, suppressed, already asked this session, no loaded card). */
export function offerInvitation(input: { userId: string; context: FeedbackContext; step: string | null; fromPath: string }, now = Date.now()): boolean {
  invitation = null;
  if (!enabled || !isFeedbackContext(input.context) || !input.userId || !loadedFeedbackCard()) return false;
  if (isSuppressed(input.userId, input.context, now) || surveyShownThisSession()) return false;
  invitation = { ...input, step: cleanStep(input.step), at: now };
  return true;
}
/** Forgets an invitation made from `fromPath` (a page that mounted again at the same path is not a page that was left); one made from another page is kept. */
export const forgetInvitation = (fromPath: string) => { if (invitation?.fromPath === fromPath) invitation = null; };
export const pendingInvitation = (): Invitation | null => invitation;
/** On the page the person arrived at: the invitation, claimed (it now counts as the one survey of this session), or null. A page is only ever asked once about a leave. */
export function claimInvitation({ userId, pathname, now = Date.now() }: { userId: string; pathname: string; now?: number }): Invitation | null {
  const found = invitation; invitation = null;
  if (!found || found.userId !== userId || found.fromPath === pathname || now - found.at > INVITATION_TTL_MS || now < found.at) return null;
  if (!invitationAllowedOn(found.context, pathname) || !loadedFeedbackCard()) return null;
  return claimSurvey({ userId, context: found.context, now }) ? found : null;
}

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

/** A fresh random id for one deliberate answer or dismissal. */
export function newSubmissionId(): string {
  const api = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined;
  if (api?.randomUUID) return api.randomUUID();
  const bytes = new Uint8Array(16);
  if (api?.getRandomValues) api.getRandomValues(bytes); else for (let index = 0; index < 16; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface FeedbackAnswer {
  /** The account that answered, as checked when the person sent it. It travels in the row so the table can refuse a request signed by anyone else. */
  userId: string;
  context: FeedbackContext; outcome: FeedbackOutcome; step?: string | null;
  reason?: FeedbackReason | null; priceBand?: PriceBand | null; jobFamily?: JobFamily | null; contactOk?: boolean;
  /** Made once per deliberate answer or dismissal; a retry passes the same one. */
  submissionId?: string;
}
export interface FeedbackRow {
  submission_id: string; user_id: string; context: FeedbackContext; step: string | null; outcome: FeedbackOutcome; reason: FeedbackReason | null; price_band: PriceBand | null;
  job_family: JobFamily | null; contact_ok: boolean; app_version: string | null; session_id: string | null;
}
/**
 * The row exactly as inserted. A dismissal carries no answer and no contact choice; a chip only travels with the reason that asks for it; the contact choice only
 * with an answer that has a second screen. `user_id` is the account that answered (the table refuses the row unless the request is signed by that same account); `id` and
 * `created_at` are never sent: the server sets them.
 */
export function buildFeedbackRow(answer: FeedbackAnswer, submissionId: string = answer.submissionId ?? newSubmissionId()): FeedbackRow {
  const submitted = answer.outcome === 'submitted' && !!answer.reason && (FEEDBACK_REASONS as readonly string[]).includes(answer.reason);
  const follow = submitted ? followUpFor(answer.reason as FeedbackReason) : { kind: 'none' as const };
  const band = follow.kind === 'chips' && follow.field === 'price_band' && PRICE_BANDS.some(item => item.code === answer.priceBand) ? answer.priceBand ?? null : null;
  const family = follow.kind === 'chips' && follow.field === 'job_family' && JOB_FAMILIES.some(item => item.code === answer.jobFamily) ? answer.jobFamily ?? null : null;
  return {
    submission_id: submissionId, user_id: answer.userId, context: answer.context, step: cleanStep(answer.step), outcome: submitted ? 'submitted' : 'dismissed', reason: submitted ? answer.reason ?? null : null,
    price_band: band, job_family: family, contact_ok: submitted && follow.kind !== 'none' && answer.contactOk === true, app_version: appVersion(), session_id: analyticsSessionId(),
  };
}

export interface InsertResponse { error: unknown; status?: number }
export interface FeedbackClient {
  from(table: 'jobvance_feedback_responses'): { insert(row: FeedbackRow): PromiseLike<InsertResponse> };
  /** When present, the answer is sent only while this session belongs to the person named in the row (the table checks the same thing again, on the request that actually arrives). */
  auth?: { getSession(): PromiseLike<{ data: { session: { user: { id: string } } | null } }> };
}
const TIMEOUT_MS = 6000;

/** What a send came to. `stored`: the table acknowledged it (a response with no error). `rejected`: a definite refusal, so nothing was stored. `unconfirmed`: it may or may not have been stored. */
export type SendResult = 'stored' | 'rejected' | 'unconfirmed';
/**
 * Only a response with no error is an acknowledgement; every error, a duplicate-key error (23505) included, is not. A refusal by the database or the gateway (integrity, data,
 * privilege or raised exceptions, and other 4xx answers) means nothing was stored. A network failure, a server error (5xx, or the connection codes PGRST000 to PGRST003) and anything
 * that carries no sign of a refusal could have been stored, so they are unconfirmed.
 */
export function classifyInsertResult(response: InsertResponse | null | undefined): SendResult {
  if (!response) return 'unconfirmed';   // no response at all is not an acknowledgement
  if (!response.error) return 'stored';
  const error = response.error as { code?: unknown; message?: unknown };
  const code = typeof error === 'object' && error !== null && typeof error.code === 'string' ? error.code : '';
  const message = typeof error === 'object' && error !== null && typeof error.message === 'string' ? error.message : '';
  const status = typeof response.status === 'number' ? response.status : undefined;
  if (status === 0 || (status !== undefined && status >= 500) || /^PGRST00[0-3]$/.test(code)) return 'unconfirmed';
  if (/^(22|23|42)[0-9A-Z]{3}$/.test(code) || code === 'P0001' || /^PGRST/.test(code) || /FEEDBACK_(RATE_LIMIT|SUBMISSION_CONFLICT|SIGNER_MISMATCH)/.test(message)) return 'rejected';
  if (status !== undefined && status >= 400) return 'rejected';
  return 'unconfirmed';
}

const pending = new Map<string, Promise<SendResult>>();
async function insertOnce(row: FeedbackRow, client: FeedbackClient): Promise<SendResult> {
  if (client.auth?.getSession) {
    let signedInAs: string | undefined;
    try { signedInAs = (await client.auth.getSession()).data.session?.user.id; } catch { return 'unconfirmed'; }   // nothing has been sent yet: trying again is safe
    if (signedInAs !== row.user_id) return 'rejected';                                                           // the session belongs to someone else now: nothing is sent
  }
  // The row names the person who answered, so the table refuses it if the request that actually leaves is signed by another session (one that took over after the check above).
  return classifyInsertResult(await client.from('jobvance_feedback_responses').insert(row));
}
/**
 * Sends exactly this row (the caller made it once, with its `submission_id` and the `user_id` of the person who answered, and keeps it for every retry). Never rejects and never
 * throws, so nothing waiting on it can be stuck. A call for an id that is still pending joins that call (one request for a double activation). A retry after `unconfirmed` sends
 * the same row again; a request that outlives the time limit finishes in the background. Nothing is sent unless the current session is the row's person, and the table refuses
 * the row unless the request is signed by that same person.
 */
export function sendFeedbackRow(row: FeedbackRow, options: { client?: FeedbackClient; timeoutMs?: number } = {}): Promise<SendResult> {
  if (!isFeedbackContext(row.context)) return Promise.resolve('rejected');
  const joined = pending.get(row.submission_id);
  if (joined) return joined;
  const client = options.client ?? (supabase as unknown as FeedbackClient);
  inFlight += 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run: Promise<SendResult> = Promise.race([
    (async (): Promise<SendResult> => { try { return await insertOnce(row, client); } catch { return 'unconfirmed'; } })(),
    new Promise<SendResult>(resolve => { timer = setTimeout(() => resolve('unconfirmed'), options.timeoutMs ?? TIMEOUT_MS); }),
  ]).finally(() => { if (timer) clearTimeout(timer); inFlight = Math.max(0, inFlight - 1); if (pending.get(row.submission_id) === run) pending.delete(row.submission_id); });
  pending.set(row.submission_id, run);
  return run;
}
/** Builds the row for an answer (or a dismissal) and sends it once. For a retry, keep the row from `buildFeedbackRow` and use `sendFeedbackRow`. */
export function sendFeedback(answer: FeedbackAnswer, options: { client?: FeedbackClient; timeoutMs?: number } = {}): Promise<SendResult> {
  if (!isFeedbackContext(answer.context)) return Promise.resolve('rejected');
  const id = answer.submissionId && UUID.test(answer.submissionId) ? answer.submissionId : newSubmissionId();
  return sendFeedbackRow(buildFeedbackRow(answer, id), options);
}

/**
 * The latest run (the first in the list) is the one the loop_no_matches question is about: it finished, found no match, and every source it names was read to the
 * end. A source that is partial, blocked, not connected or not run counts as unread, and a run that names no source cannot show that none was missed, so none of
 * those ask.
 */
export function latestRunFoundNothing(runs: ReadonlyArray<{ status: string; opportunityIds: readonly string[]; lanes: ReadonlyArray<{ status: string }> }> | undefined): boolean {
  const latest = runs?.[0];
  return !!latest && latest.status === 'completed' && latest.opportunityIds.length === 0 && latest.lanes.length > 0 && latest.lanes.every(lane => lane.status === 'completed');
}
