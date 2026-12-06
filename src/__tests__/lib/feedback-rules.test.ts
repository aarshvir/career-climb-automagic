import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AFTER_LEAVING_NOTE, CONTACT_LABEL, CONTEXT_REASONS, FEEDBACK_CONTEXTS, FEEDBACK_REASONS, INVITATION_TTL_MS, JOB_FAMILIES, PRICE_BANDS, SHOWN_SUPPRESSION_MS, SUBMITTED_SUPPRESSION_MS, THANKS_TEXT, analyticsSessionId, buildFeedbackRow, canOpenSurvey,
  claimInvitation, claimSurvey, classifyInsertResult, cleanStep, feedbackRequestInFlight, followUpFor, forgetInvitation, invitationAllowedOn, isSuppressed, latestRunFoundNothing, markDismissed, markSessionSurvey, markShown, markSubmitted, newSubmissionId,
  noteLocation, offerInvitation, onboardingStepKey, pendingInvitation, previousSessionEndedInOnboarding, reasonLabel, reasonOptions, resetSurveyMemoryForTests, sendFeedback, sendFeedbackRow, setSurveysEnabled, surveyBlocker, surveyShownThisSession,
  type FeedbackClient,
} from '@/lib/feedback';
import { resetFeedbackCardForTests } from '@/lib/feedback-card';

/** The questionnaire's codes, wording and rules (design of 6 Dec 2026). All data is fictional and nothing leaves the test. */
const DAY = 86_400_000;
const user = 'user-a';
const VISIT = '11111111-1111-4111-8111-111111111111';
const reset = () => { window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests(); resetFeedbackCardForTests(); };
beforeEach(reset);
afterEach(() => { reset(); document.body.innerHTML = ''; vi.useRealTimers(); });

describe('the questions: codes and exact wording', () => {
  it('has the seven contexts and nine reasons of the design', () => {
    expect(FEEDBACK_CONTEXTS).toEqual(['onboarding_leave', 'onboarding_idle', 'onboarding_return', 'loop_no_matches', 'pricing_leave', 'cv_check_limit', 'manual']);
    expect(FEEDBACK_REASONS).toEqual(['no_fit_jobs', 'too_long', 'no_cv_now', 'unclear', 'trust', 'price', 'not_looking', 'broken', 'other']);
    expect(PRICE_BANDS.map(item => item.label)).toEqual(['Only free', 'Up to $5', '$9-19 once', '$29+/month']);
  });
  it('shows the design\'s wording for every reason', () => {
    expect(reasonLabel('no_fit_jobs', 'pricing_leave')).toBe("It didn't find jobs that fit me");
    expect(reasonLabel('too_long', 'manual')).toBe('Setting up takes too long');
    expect(reasonLabel('no_cv_now', 'manual')).toBe("I don't have my CV with me right now");
    expect(reasonLabel('unclear', 'manual')).toBe("I'm not sure what it does for me");
    expect(reasonLabel('trust', 'manual')).toBe("I'm not comfortable sharing my CV");
    expect(reasonLabel('price', 'manual')).toBe('It costs more than I want to pay');
    expect(reasonLabel('not_looking', 'manual')).toBe("I'm not job hunting right now / just looking");
    expect(reasonLabel('broken', 'manual')).toBe("Something didn't work");
    expect(reasonLabel('other', 'manual')).toBe('Something else');
  });
  it('words "no fit" as a coverage doubt on the onboarding contexts only', () => {
    for (const context of ['onboarding_leave', 'onboarding_idle', 'onboarding_return'] as const) expect(reasonLabel('no_fit_jobs', context)).toBe("I don't think it covers my kind of job");
    for (const context of ['loop_no_matches', 'pricing_leave', 'manual'] as const) expect(reasonLabel('no_fit_jobs', context)).toBe("It didn't find jobs that fit me");
  });
  it('lists each context\'s reasons in the fixed order of the design', () => {
    const onboarding = ['no_fit_jobs', 'too_long', 'no_cv_now', 'unclear', 'trust', 'not_looking', 'broken', 'other'];
    for (const context of ['onboarding_leave', 'onboarding_idle', 'onboarding_return'] as const) expect(reasonOptions(context).map(item => item.code)).toEqual(onboarding);
    expect(reasonOptions('loop_no_matches').map(item => item.code)).toEqual(['no_fit_jobs', 'unclear', 'broken', 'not_looking', 'other']);
    expect(reasonOptions('pricing_leave').map(item => item.code)).toEqual(['price', 'unclear', 'no_fit_jobs', 'not_looking', 'other']);
    expect(reasonOptions('cv_check_limit').map(item => item.code)).toEqual(['price', 'unclear', 'broken', 'not_looking', 'other']);
    expect(reasonOptions('manual').map(item => item.code)).toEqual([...FEEDBACK_REASONS]);
    for (const context of FEEDBACK_CONTEXTS) expect(CONTEXT_REASONS[context].length).toBeLessThanOrEqual(9);
  });
  it('asks fixed choices only: job-family chips, price chips, only the contact choice, or nothing (no free text)', () => {
    expect(followUpFor('no_fit_jobs')).toEqual({ kind: 'chips', field: 'job_family', prompt: 'What kind of job were you hoping for?' });
    expect(followUpFor('price')).toEqual({ kind: 'chips', field: 'price_band', prompt: 'What would feel fair?' });
    for (const reason of ['unclear', 'trust', 'too_long', 'broken', 'other'] as const) expect(followUpFor(reason)).toEqual({ kind: 'contact' });
    for (const reason of ['no_cv_now', 'not_looking'] as const) expect(followUpFor(reason)).toEqual({ kind: 'none' });
    for (const reason of FEEDBACK_REASONS) expect(['none', 'contact', 'chips']).toContain(followUpFor(reason).kind);
  });
  it('has the eight job-family chips of the design, and the contact wording that offers a reply to the answer only', () => {
    expect(JOB_FAMILIES.map(item => [item.code, item.label])).toEqual([
      ['tech', 'Tech / IT'], ['sales_marketing', 'Sales / marketing'], ['finance', 'Finance / accounting'], ['hospitality_retail', 'Hospitality / retail'],
      ['healthcare', 'Healthcare'], ['engineering_construction', 'Engineering / construction'], ['admin_hr', 'Admin / HR'], ['other_family', 'Something else'],
    ]);
    expect(CONTACT_LABEL).toBe('You can email me a reply about this answer');
  });
  it('promises nothing in its copy', () => {
    const copy = [THANKS_TEXT, AFTER_LEAVING_NOTE, CONTACT_LABEL, ...FEEDBACK_REASONS.flatMap(reason => [reasonLabel(reason, 'manual'), reasonLabel(reason, 'onboarding_leave'), JSON.stringify(followUpFor(reason))])].join(' ');
    expect(THANKS_TEXT).toBe('Thanks, this goes straight to the team.');
    expect(copy).not.toMatch(/we('| wi)ll|will (reply|respond|fix|get back)|get back to you|fix(ed)? (it|this)|within|soon/i);
  });
});

describe('what is stored', () => {
  it('has no free text anywhere in what is built or stored', async () => {
    const row = buildFeedbackRow({ userId: user, context: 'manual', outcome: 'submitted', reason: 'other', contactOk: true, ...({ detail: 'a long personal note' } as object) });
    expect(Object.keys(row).sort()).toEqual(['app_version', 'contact_ok', 'context', 'job_family', 'outcome', 'price_band', 'reason', 'session_id', 'step', 'submission_id', 'user_id']);
    expect(JSON.stringify(row)).not.toContain('personal note');
  });
  it('keeps a query string and fragment out of the step', () => {
    expect(cleanStep('/pricing?plan=starter&utm_source=x#passes')).toBe('/pricing');
    expect(cleanStep('/check?foo=bar')).toBe('/check');
    expect(cleanStep('roles')).toBe('roles');
    expect(cleanStep('?only=query')).toBeNull();
    expect(cleanStep(null)).toBeNull();
    expect(onboardingStepKey(0)).toBe('roles');
    expect(onboardingStepKey(4)).toBe('cv');
  });
  it('builds a submitted row with the answer, and a dismissal row with none', () => {
    window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: VISIT }));
    const id = '33333333-3333-4333-8333-333333333333';
    const submitted = buildFeedbackRow({ userId: user, context: 'onboarding_leave', outcome: 'submitted', step: 'roles', reason: 'no_fit_jobs', jobFamily: 'healthcare', contactOk: true, submissionId: id });
    expect(submitted).toEqual({ submission_id: id, user_id: user, context: 'onboarding_leave', step: 'roles', outcome: 'submitted', reason: 'no_fit_jobs', price_band: null, job_family: 'healthcare', contact_ok: true, app_version: null, session_id: VISIT });
    const dismissed = buildFeedbackRow({ userId: user, context: 'pricing_leave', outcome: 'dismissed', step: '/pricing?plan=x', reason: 'price', priceBand: 'free', jobFamily: 'tech', contactOk: true, submissionId: id });
    expect(dismissed).toEqual({ submission_id: id, user_id: user, context: 'pricing_leave', step: '/pricing', outcome: 'dismissed', reason: null, price_band: null, job_family: null, contact_ok: false, app_version: null, session_id: VISIT });
  });
  it('sends the price chip only with the price answer, the job family only with "no fit", and the contact choice only with an answer that has a second screen', () => {
    const base = { userId: user, context: 'manual' as const, outcome: 'submitted' as const, priceBand: 'up_to_5' as const, jobFamily: 'finance' as const, contactOk: true };
    expect(buildFeedbackRow({ ...base, reason: 'price' })).toMatchObject({ price_band: 'up_to_5', job_family: null, contact_ok: true });
    expect(buildFeedbackRow({ ...base, reason: 'no_fit_jobs' })).toMatchObject({ price_band: null, job_family: 'finance', contact_ok: true });
    for (const reason of ['unclear', 'trust', 'too_long', 'broken', 'other'] as const) expect(buildFeedbackRow({ ...base, reason })).toMatchObject({ price_band: null, job_family: null, contact_ok: true });
    for (const reason of ['no_cv_now', 'not_looking'] as const) expect(buildFeedbackRow({ ...base, reason })).toMatchObject({ price_band: null, job_family: null, contact_ok: false });
    expect(buildFeedbackRow({ ...base, reason: 'price', priceBand: null })).toMatchObject({ price_band: null });
    expect(buildFeedbackRow({ ...base, reason: 'broken', contactOk: undefined })).toMatchObject({ contact_ok: false });
    expect(buildFeedbackRow({ ...base, reason: 'no_fit_jobs', jobFamily: 'plumber' as never })).toMatchObject({ job_family: null });
  });
  it('makes a fresh uuid for each deliberate answer, and the row carries the id it was given', () => {
    const a = newSubmissionId(), b = newSubmissionId();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toBe(b);
    expect(buildFeedbackRow({ userId: user, context: 'manual', outcome: 'dismissed' }, a).submission_id).toBe(a);
  });
  it('reads the analytics session id the tracker keeps, and nothing else', () => {
    expect(analyticsSessionId()).toBeNull();
    window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: 'not-a-uuid' }));
    expect(analyticsSessionId()).toBeNull();
    window.sessionStorage.setItem('jv_visit_v2', '{broken');
    expect(analyticsSessionId()).toBeNull();
    window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: VISIT, visitorId: 'x' }));
    expect(analyticsSessionId()).toBe(VISIT);
  });
});

describe('sending: one answer, one row, and what counts as stored', () => {
  const client = (result: () => unknown): { client: FeedbackClient; insert: ReturnType<typeof vi.fn> } => {
    const insert = vi.fn(() => result());
    return { client: { from: () => ({ insert }) } as unknown as FeedbackClient, insert };
  };
  const answer = { userId: user, context: 'manual' as const, outcome: 'submitted' as const, reason: 'price' as const, priceBand: 'up_to_5' as const, contactOk: true };
  it('inserts one row into the questionnaire table and reports it stored, naming the person who answered and never sending id or created_at', async () => {
    const { client: fake, insert } = client(() => Promise.resolve({ error: null }));
    expect(await sendFeedback({ userId: user, context: 'manual', outcome: 'submitted', reason: 'other' }, { client: fake })).toBe('stored');
    expect(insert).toHaveBeenCalledTimes(1);
    expect(Object.keys(insert.mock.calls[0][0] as object).sort()).toEqual(['app_version', 'contact_ok', 'context', 'job_family', 'outcome', 'price_band', 'reason', 'session_id', 'step', 'submission_id', 'user_id']);
    expect((insert.mock.calls[0][0] as { user_id: string }).user_id).toBe(user);
  });
  it('counts only a response with no error as stored: a duplicate-key error, however it is worded, is not an acknowledgement', async () => {
    for (const error of [{ code: '23505', message: 'duplicate key value violates unique constraint "jobvance_feedback_submission_id_key"' }, { code: '23505', message: 'unrelated unique constraint' }, { code: '23505' }]) {
      expect(await sendFeedback(answer, { client: client(() => Promise.resolve({ error, status: 409 })).client }), JSON.stringify(error)).toBe('rejected');
    }
    expect(classifyInsertResult({ error: null })).toBe('stored');
    expect(classifyInsertResult({ error: null, status: 201 })).toBe('stored');
    expect(classifyInsertResult({ error: undefined })).toBe('stored');
    expect(classifyInsertResult(undefined)).toBe('unconfirmed');   // no response at all is not an acknowledgement
    expect(classifyInsertResult(null)).toBe('unconfirmed');
  });
  it('tells a definite refusal (nothing stored) from an unconfirmed result (it may have been stored)', () => {
    const rejected = [
      { error: { code: '23514', message: 'check constraint' }, status: 400 }, { error: { code: '42501', message: 'new row violates row-level security policy' }, status: 403 },
      { error: { code: 'P0001', message: 'FEEDBACK_RATE_LIMIT' }, status: 400 }, { error: { code: 'P0001', message: 'FEEDBACK_SUBMISSION_CONFLICT' }, status: 400 },
      { error: { code: '23505', message: 'duplicate key' }, status: 409 }, { error: { code: '22P02', message: 'invalid input syntax for type uuid' }, status: 400 },
      { error: { code: 'PGRST301', message: 'JWT expired' }, status: 401 }, { error: { message: 'FEEDBACK_RATE_LIMIT' } }, { error: { message: 'Forbidden' }, status: 403 },
      { error: { code: '42501', message: 'FEEDBACK_SIGNER_MISMATCH' }, status: 403 }, { error: { message: 'FEEDBACK_SIGNER_MISMATCH' } }, { error: { message: 'Session expired' }, status: 401 },
    ];
    const unconfirmed = [
      { error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' }, status: 0 }, { error: { message: 'Bad Gateway', code: '' }, status: 502 }, { error: { message: 'Service Unavailable' }, status: 503 },
      { error: { code: 'PGRST002', message: 'Could not query the database for the schema cache' } }, { error: { code: 'PGRST003', message: 'Timed out acquiring connection' }, status: 504 },
      { error: { code: '57014', message: 'canceling statement due to statement timeout' } }, { error: new Error('offline') }, { error: 'something' }, { error: { message: 'unknown failure' } },
    ];
    for (const response of rejected) expect(classifyInsertResult(response), JSON.stringify(response)).toBe('rejected');
    for (const response of unconfirmed) expect(classifyInsertResult(response), JSON.stringify(response)).toBe('unconfirmed');
  });
  it('never rejects or throws: a refusal is rejected, a network error, a throw and a stall are unconfirmed', async () => {
    expect(await sendFeedback({ userId: user, context: 'manual', outcome: 'dismissed' }, { client: client(() => Promise.resolve({ error: { code: 'P0001', message: 'FEEDBACK_RATE_LIMIT' } })).client })).toBe('rejected');
    expect(await sendFeedback({ userId: user, context: 'manual', outcome: 'dismissed' }, { client: client(() => Promise.resolve({ error: { message: 'TypeError: Failed to fetch' }, status: 0 })).client })).toBe('unconfirmed');
    expect(await sendFeedback({ userId: user, context: 'manual', outcome: 'dismissed' }, { client: client(() => { throw new Error('offline'); }).client })).toBe('unconfirmed');
    vi.useFakeTimers();
    const pending = sendFeedback({ userId: user, context: 'manual', outcome: 'dismissed' }, { client: client(() => new Promise(() => undefined)).client, timeoutMs: 1000 });
    expect(feedbackRequestInFlight()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe('unconfirmed');
    expect(feedbackRequestInFlight()).toBe(false);
  });
  it('sends the frozen row again exactly as it was after a timeout, and a request that outlives the limit finishes in the background', async () => {
    vi.useFakeTimers();
    const row = buildFeedbackRow(answer, newSubmissionId());
    const seen: unknown[] = [];
    let first = true;
    const slow = { from: () => ({ insert: (sent: unknown) => { seen.push(structuredClone(sent)); if (first) { first = false; return new Promise(() => undefined); } return Promise.resolve({ error: null }); } }) } as unknown as FeedbackClient;
    const one = sendFeedbackRow(row, { client: slow, timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await one).toBe('unconfirmed');
    expect(await sendFeedbackRow(row, { client: slow, timeoutMs: 1000 })).toBe('stored');
    expect(seen).toEqual([row, row]);
  });
  it('joins a second activation of the same answer while the first is pending: one request', async () => {
    const row = buildFeedbackRow(answer, newSubmissionId());
    let release: (value: { error: null }) => void = () => undefined;
    const { client: fake, insert } = client(() => new Promise(resolve => { release = resolve as typeof release; }));
    const first = sendFeedbackRow(row, { client: fake });
    const second = sendFeedbackRow(row, { client: fake });
    release({ error: null });
    expect(await Promise.all([first, second])).toEqual(['stored', 'stored']);
    expect(insert).toHaveBeenCalledTimes(1);
  });
  it('sends nothing when the current session belongs to someone else than the person who saw the card', async () => {
    const withSession = (sessionUser: string | null) => {
      const insert = vi.fn(() => Promise.resolve({ error: null }));
      return { client: { from: () => ({ insert }), auth: { getSession: () => Promise.resolve({ data: { session: sessionUser ? { user: { id: sessionUser } } : null } }) } } as unknown as FeedbackClient, insert };
    };
    const same = withSession('user-a'), other = withSession('user-b'), none = withSession(null);
    expect(await sendFeedback({ userId: 'user-a', context: 'manual', outcome: 'dismissed' }, { client: same.client })).toBe('stored');
    expect(same.insert).toHaveBeenCalledTimes(1);
    expect(await sendFeedback({ userId: 'user-a', context: 'manual', outcome: 'dismissed' }, { client: other.client })).toBe('rejected');
    expect(await sendFeedback({ userId: 'user-a', context: 'manual', outcome: 'dismissed' }, { client: none.client })).toBe('rejected');
    expect(other.insert).not.toHaveBeenCalled();
    expect(none.insert).not.toHaveBeenCalled();
    const broken = { from: () => ({ insert: vi.fn() }), auth: { getSession: () => Promise.reject(new Error('offline')) } } as unknown as FeedbackClient;
    expect(await sendFeedback({ userId: 'user-a', context: 'manual', outcome: 'dismissed' }, { client: broken })).toBe('unconfirmed');   // nothing was sent, so trying again is safe
  });
});

describe('how often a person is asked', () => {
  const now = Date.UTC(2026, 11, 6, 12);
  it('stays quiet for 14 days after a context was shown or dismissed, and 30 after it was answered', () => {
    expect(isSuppressed(user, 'pricing_leave', now)).toBe(false);
    markShown(user, 'pricing_leave', now);
    expect(isSuppressed(user, 'pricing_leave', now + 14 * DAY - 1)).toBe(true);
    expect(isSuppressed(user, 'pricing_leave', now + 14 * DAY)).toBe(false);
    markDismissed(user, 'loop_no_matches', now);
    expect(isSuppressed(user, 'loop_no_matches', now + 13 * DAY)).toBe(true);
    expect(isSuppressed(user, 'loop_no_matches', now + 14 * DAY)).toBe(false);
    markSubmitted(user, 'cv_check_limit', now);
    expect(isSuppressed(user, 'cv_check_limit', now + 29 * DAY)).toBe(true);
    expect(isSuppressed(user, 'cv_check_limit', now + 30 * DAY)).toBe(false);
    expect(SHOWN_SUPPRESSION_MS).toBe(14 * DAY);
    expect(SUBMITTED_SUPPRESSION_MS).toBe(30 * DAY);
  });
  it('keeps each person and each context apart, and never limits the manual one', () => {
    markShown(user, 'pricing_leave', now);
    expect(isSuppressed('user-b', 'pricing_leave', now)).toBe(false);
    expect(isSuppressed(user, 'cv_check_limit', now)).toBe(false);
    markShown(user, 'manual', now); markSubmitted(user, 'manual', now);
    expect(isSuppressed(user, 'manual', now)).toBe(false);
  });
  it('lets a submitted answer outlast the 14 days of an older sighting', () => {
    markShown(user, 'pricing_leave', now);
    markSubmitted(user, 'pricing_leave', now + DAY);
    expect(isSuppressed(user, 'pricing_leave', now + 20 * DAY)).toBe(true);
  });
  it('allows one survey per session, except the manual one', () => {
    setSurveysEnabled(true);
    expect(surveyShownThisSession()).toBe(false);
    expect(claimSurvey({ userId: user, context: 'pricing_leave' })).toBe(true);
    expect(surveyShownThisSession()).toBe(true);
    expect(surveyBlocker({ userId: user, context: 'loop_no_matches' })).toBe('session');
    expect(surveyBlocker({ userId: user, context: 'manual' })).toBeNull();
    expect(claimSurvey({ userId: user, context: 'pricing_leave' })).toBe(false);
  });
  it('treats unusable storage as "keep it in memory", so a repeat is still prevented', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    markShown(user, 'pricing_leave', now);
    expect(isSuppressed(user, 'pricing_leave', now + DAY)).toBe(true);
    get.mockRestore(); set.mockRestore();
  });
});

describe('when a survey may not open', () => {
  const gate = (context: Parameters<typeof canOpenSurvey>[0]['context'] = 'pricing_leave', busy = false) => surveyBlocker({ userId: user, context, busy });
  it('is off until the app shell arms it, and for signed-out visitors', () => {
    expect(gate()).toBe('disabled');
    setSurveysEnabled(true);
    expect(gate()).toBeNull();
    expect(surveyBlocker({ userId: null, context: 'manual' })).toBe('signed_out');
    expect(surveyBlocker({ userId: undefined, context: 'manual' })).toBe('signed_out');
  });
  it('waits while a text field has focus, but not for a button or a link', () => {
    setSurveysEnabled(true);
    document.body.innerHTML = '<input id="f"><textarea id="t"></textarea><select id="s"><option>a</option></select><div id="e" contenteditable="true" tabindex="0"></div><button id="b">b</button><a id="l" href="/x">x</a><input id="c" type="checkbox"><input id="sub" type="submit">';
    for (const id of ['f', 't', 's', 'e', 'c']) { (document.getElementById(id) as HTMLElement).focus(); expect(gate(), id).toBe('focus'); }
    for (const id of ['b', 'l', 'sub']) { (document.getElementById(id) as HTMLElement).focus(); expect(gate(), id).toBeNull(); }
  });
  it('waits while the page is busy, a feedback request is in flight, or another dialog is open', () => {
    setSurveysEnabled(true);
    expect(gate('pricing_leave', true)).toBe('busy');
    for (const markup of ['<div role="dialog"></div>', '<div role="alertdialog"></div>', '<div aria-modal="true"></div>', '<dialog open></dialog>']) {
      document.body.innerHTML = markup;
      expect(gate(), markup).toBe('dialog');
    }
  });
  it('does not claim anything while blocked, and claims once when clear', () => {
    setSurveysEnabled(true);
    document.body.innerHTML = '<input id="f">'; (document.getElementById('f') as HTMLElement).focus();
    expect(claimSurvey({ userId: user, context: 'pricing_leave' })).toBe(false);
    expect(isSuppressed(user, 'pricing_leave')).toBe(false);
    expect(surveyShownThisSession()).toBe(false);
    (document.getElementById('f') as HTMLElement).blur();
    expect(claimSurvey({ userId: user, context: 'pricing_leave' })).toBe(true);
    expect(isSuppressed(user, 'pricing_leave')).toBe(true);
  });
  it('can be told a session has been used', () => { markSessionSurvey(); expect(surveyShownThisSession()).toBe(true); });
});

describe('the latest-run trigger and the "later session after onboarding" memory', () => {
  const lane = (status: string) => ({ status });
  const read = [lane('completed'), lane('completed')];
  it('fires only when the latest run completed with no match and every source it names was read to the end', () => {
    expect(latestRunFoundNothing(undefined)).toBe(false);
    expect(latestRunFoundNothing([])).toBe(false);
    expect(latestRunFoundNothing([{ status: 'completed', opportunityIds: [], lanes: read }])).toBe(true);
    expect(latestRunFoundNothing([{ status: 'completed', opportunityIds: ['a'], lanes: read }])).toBe(false);
    expect(latestRunFoundNothing([{ status: 'failed', opportunityIds: [], lanes: read }])).toBe(false);
    expect(latestRunFoundNothing([{ status: 'running', opportunityIds: [], lanes: read }])).toBe(false);
    expect(latestRunFoundNothing([{ status: 'completed', opportunityIds: ['a'], lanes: read }, { status: 'completed', opportunityIds: [], lanes: read }])).toBe(false);
  });
  it('does not ask when a source was left unread, blocked, partly read or not connected, or when the run names no source', () => {
    for (const status of ['partial', 'blocked', 'not_connected', 'not_run']) {
      expect(latestRunFoundNothing([{ status: 'completed', opportunityIds: [], lanes: [lane('completed'), lane(status)] }]), status).toBe(false);
    }
    expect(latestRunFoundNothing([{ status: 'completed', opportunityIds: [], lanes: [] }])).toBe(false);
  });
  it('knows a later session followed a visit that ended in onboarding, never one that ended elsewhere or in the same session', () => {
    const other = '22222222-2222-4222-8222-222222222222';
    window.localStorage.setItem('jv_survey_last_v1:' + user, JSON.stringify({ path: '/onboarding', at: Date.now() - 3 * DAY, sessionId: other }));
    window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: VISIT }));
    noteLocation(user, '/loop');
    expect(previousSessionEndedInOnboarding(user)).toBe(true);
    // The first note of a page load remembers the earlier visit; later notes do not replace it.
    noteLocation(user, '/pricing');
    expect(previousSessionEndedInOnboarding(user)).toBe(true);
    reset();
    window.localStorage.setItem('jv_survey_last_v1:' + user, JSON.stringify({ path: '/pricing', at: Date.now() - 3 * DAY, sessionId: other }));
    noteLocation(user, '/loop');
    expect(previousSessionEndedInOnboarding(user)).toBe(false);
    reset();
    window.localStorage.setItem('jv_survey_last_v1:' + user, JSON.stringify({ path: '/onboarding', at: Date.now() - 60_000, sessionId: VISIT }));
    window.sessionStorage.setItem('jv_visit_v2', JSON.stringify({ id: VISIT }));
    noteLocation(user, '/onboarding');
    expect(previousSessionEndedInOnboarding(user)).toBe(false);
  });
  it('writes nothing to the browser for a person who has not been in onboarding, and keeps the last place current once they have', () => {
    noteLocation(user, '/loop'); noteLocation(user, '/pricing'); noteLocation(user, '/dashboard');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    noteLocation(user, '/onboarding');
    expect(JSON.parse(window.localStorage.getItem('jv_survey_last_v1:' + user) ?? 'null')).toMatchObject({ path: '/onboarding' });
    noteLocation(user, '/loop?utm_source=x#top');
    expect(JSON.parse(window.localStorage.getItem('jv_survey_last_v1:' + user) ?? 'null')).toMatchObject({ path: '/loop' });
    expect(window.localStorage.getItem('jv_survey_last_v1:' + user)).not.toMatch(/utm_source|#top/);
  });
  it('falls back to half an hour of silence when a session id is unknown', () => {
    window.localStorage.setItem('jv_survey_last_v1:' + user, JSON.stringify({ path: '/onboarding', at: Date.now() - 31 * 60_000, sessionId: null }));
    noteLocation(user, '/loop');
    expect(previousSessionEndedInOnboarding(user)).toBe(true);
    reset();
    window.localStorage.setItem('jv_survey_last_v1:' + user, JSON.stringify({ path: '/onboarding', at: Date.now() - 5 * 60_000, sessionId: null }));
    noteLocation(user, '/loop');
    expect(previousSessionEndedInOnboarding(user)).toBe(false);
    expect(previousSessionEndedInOnboarding('nobody')).toBe(false);
  });
});

describe('the invitation: what is remembered when an armed page is left, and where it may show', () => {
  const arm = () => { setSurveysEnabled(true); resetFeedbackCardForTests(undefined, (() => null) as never); };
  const offer = (over: Partial<Parameters<typeof offerInvitation>[0]> = {}, now?: number) => offerInvitation({ userId: user, context: 'pricing_leave', step: '/pricing', fromPath: '/pricing', ...over }, now);
  it('keeps nothing unless the shell is armed, the person is signed in and the card code has already loaded', () => {
    expect(offer()).toBe(false);
    setSurveysEnabled(true);
    expect(offer()).toBe(false);
    expect(pendingInvitation()).toBeNull();
    arm();
    expect(offer({ userId: '' })).toBe(false);
    expect(offer()).toBe(true);
    expect(pendingInvitation()).toMatchObject({ userId: user, context: 'pricing_leave', fromPath: '/pricing' });
  });
  it('writes nothing to the browser', () => {
    arm(); offer(); claimInvitation({ userId: user, pathname: '/dashboard' });
    expect(window.sessionStorage.length).toBe(1);   // only the one-survey-per-session mark made by a claim
    expect(window.localStorage.getItem('jv_survey_last_v1:' + user)).toBeNull();
    reset(); arm(); offer();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
  it('is claimed once, by the same person, on a different page, within 15 seconds, and counts as the one survey of the session', () => {
    arm(); offer({}, 1000);
    expect(claimInvitation({ userId: 'user-b', pathname: '/dashboard', now: 1500 })).toBeNull();
    expect(pendingInvitation()).toBeNull();
    offer({}, 1000);
    expect(claimInvitation({ userId: user, pathname: '/pricing', now: 1500 })).toBeNull();
    offer({}, 1000);
    expect(claimInvitation({ userId: user, pathname: '/dashboard', now: 1000 + INVITATION_TTL_MS + 1 })).toBeNull();
    offer({}, 1000);
    expect(claimInvitation({ userId: user, pathname: '/dashboard', now: 1500 })).toMatchObject({ context: 'pricing_leave' });
    expect(surveyShownThisSession()).toBe(true);
    expect(isSuppressed(user, 'pricing_leave', 1500)).toBe(true);
    expect(claimInvitation({ userId: user, pathname: '/dashboard', now: 1600 })).toBeNull();
  });
  it('is not kept for a context that is suppressed or when a survey was already shown this session', () => {
    arm(); markShown(user, 'pricing_leave');
    expect(offer()).toBe(false);
    reset(); arm(); markSessionSurvey();
    expect(offer()).toBe(false);
  });
  it('never shows on sign-in, the setup, the feedback page or administration, nor where the person carried on', () => {
    for (const path of ['/auth', '/auth/callback', '/onboarding', '/feedback', '/admin', '/admin/users', '/marketing-admin']) expect(invitationAllowedOn('onboarding_leave', path), path).toBe(false);
    expect(invitationAllowedOn('onboarding_leave', '/loop')).toBe(true);
    expect(invitationAllowedOn('onboarding_leave', '/check')).toBe(true);
    expect(invitationAllowedOn('pricing_leave', '/check')).toBe(false);
    expect(invitationAllowedOn('pricing_leave', '/cv-check')).toBe(false);
    expect(invitationAllowedOn('pricing_leave', '/faq')).toBe(true);
    expect(invitationAllowedOn('cv_check_limit', '/pricing')).toBe(false);
    expect(invitationAllowedOn('cv_check_limit', '/dashboard')).toBe(true);
    arm(); offer({ context: 'cv_check_limit', fromPath: '/check' });
    expect(claimInvitation({ userId: user, pathname: '/pricing' })).toBeNull();
  });
  it('is not claimed while a field has focus or a dialog is open on the page that was reached', () => {
    arm(); offer();
    document.body.innerHTML = '<input id="f">'; (document.getElementById('f') as HTMLElement).focus();
    expect(claimInvitation({ userId: user, pathname: '/dashboard' })).toBeNull();
    expect(surveyShownThisSession()).toBe(false);
  });
  it('forgets an earlier copy of the same page but keeps one made from another page', () => {
    arm(); offer({ fromPath: '/pricing' });
    forgetInvitation('/check');
    expect(pendingInvitation()).not.toBeNull();
    forgetInvitation('/pricing');
    expect(pendingInvitation()).toBeNull();
  });
});
