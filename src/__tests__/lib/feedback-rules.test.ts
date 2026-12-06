import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONTEXT_REASONS, FEEDBACK_CONTEXTS, FEEDBACK_REASONS, PRICE_BANDS, SHOWN_SUPPRESSION_MS, SUBMITTED_SUPPRESSION_MS, THANKS_TEXT, analyticsSessionId, buildFeedbackRow, canOpenSurvey, claimSurvey, cleanDetail, cleanStep,
  feedbackRequestInFlight, followUpFor, isSuppressed, latestRunFoundNothing, markDismissed, markSessionSurvey, markShown, markSubmitted, noteLocation, onboardingStepKey, previousSessionEndedInOnboarding,
  reasonLabel, reasonOptions, resetSurveyMemoryForTests, sendFeedback, setSurveysEnabled, surveyBlocker, surveyShownThisSession, type FeedbackClient,
} from '@/lib/feedback';

/** The questionnaire's codes, wording and rules (design of 6 Dec 2026). All data is fictional and nothing leaves the test. */
const DAY = 86_400_000;
const user = 'user-a';
const VISIT = '11111111-1111-4111-8111-111111111111';
const reset = () => { window.localStorage.clear(); window.sessionStorage.clear(); resetSurveyMemoryForTests(); };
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
  it('asks the one follow-up that fits the answer, or none', () => {
    expect(followUpFor('no_fit_jobs')).toEqual({ kind: 'text', prompt: 'Which job and city were you hoping for?', example: 'Restaurant manager, Dubai' });
    expect(followUpFor('price')).toEqual({ kind: 'chips', prompt: 'What would feel fair?' });
    expect(followUpFor('broken')).toEqual({ kind: 'text', prompt: 'What went wrong?' });
    for (const reason of ['unclear', 'trust', 'too_long', 'other'] as const) expect(followUpFor(reason)).toEqual({ kind: 'text', prompt: 'What would have helped?' });
    for (const reason of ['no_cv_now', 'not_looking'] as const) expect(followUpFor(reason)).toEqual({ kind: 'none' });
  });
  it('promises nothing in its copy', () => {
    const copy = [THANKS_TEXT, ...FEEDBACK_REASONS.flatMap(reason => [reasonLabel(reason, 'manual'), reasonLabel(reason, 'onboarding_leave'), JSON.stringify(followUpFor(reason))])].join(' ');
    expect(THANKS_TEXT).toBe('Thanks, this goes straight to the team.');
    expect(copy).not.toMatch(/we('| wi)ll|will (reply|respond|fix|get back)|get back to you|fix(ed)? (it|this)|within|soon/i);
  });
});

describe('what is stored', () => {
  it('trims and caps the text at 300 characters by code point, and drops control characters', () => {
    expect(cleanDetail('  Restaurant manager,\n\tDubai  ')).toBe('Restaurant manager, Dubai');
    expect(cleanDetail('   ')).toBeNull();
    expect(cleanDetail(undefined)).toBeNull();
    expect(cleanDetail('a'.repeat(400))).toHaveLength(300);
    const emoji = cleanDetail('😀'.repeat(400)) as string;
    expect(Array.from(emoji)).toHaveLength(300);
    expect(emoji).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(cleanDetail('x'.repeat(299) + ' ' + 'y'.repeat(10))).toBe('x'.repeat(299));
    expect(cleanDetail('a\u0000b')).toBe('a b');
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
    const submitted = buildFeedbackRow({ context: 'onboarding_leave', outcome: 'submitted', step: 'roles', reason: 'no_fit_jobs', detail: '  Restaurant manager, Dubai ', contactOk: true });
    expect(submitted).toEqual({ context: 'onboarding_leave', step: 'roles', outcome: 'submitted', reason: 'no_fit_jobs', price_band: null, detail: 'Restaurant manager, Dubai', contact_ok: true, app_version: null, session_id: VISIT });
    const dismissed = buildFeedbackRow({ context: 'pricing_leave', outcome: 'dismissed', step: '/pricing?plan=x', reason: 'price', priceBand: 'free', detail: 'ignored', contactOk: true });
    expect(dismissed).toEqual({ context: 'pricing_leave', step: '/pricing', outcome: 'dismissed', reason: null, price_band: null, detail: null, contact_ok: false, app_version: null, session_id: VISIT });
  });
  it('sends the price chip only with the price answer, text only with a text question, and contact consent only when asked', () => {
    const base = { context: 'manual' as const, outcome: 'submitted' as const, priceBand: 'up_to_5' as const, detail: 'some words', contactOk: true };
    expect(buildFeedbackRow({ ...base, reason: 'price' })).toMatchObject({ price_band: 'up_to_5', detail: null, contact_ok: true });
    expect(buildFeedbackRow({ ...base, reason: 'broken' })).toMatchObject({ price_band: null, detail: 'some words', contact_ok: true });
    expect(buildFeedbackRow({ ...base, reason: 'no_cv_now' })).toMatchObject({ price_band: null, detail: null, contact_ok: false });
    expect(buildFeedbackRow({ ...base, reason: 'not_looking' })).toMatchObject({ contact_ok: false });
    expect(buildFeedbackRow({ ...base, reason: 'price', priceBand: null })).toMatchObject({ price_band: null });
    expect(buildFeedbackRow({ ...base, reason: 'broken', contactOk: undefined })).toMatchObject({ contact_ok: false });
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

describe('sending', () => {
  const client = (result: () => unknown): { client: FeedbackClient; insert: ReturnType<typeof vi.fn> } => {
    const insert = vi.fn(() => result());
    return { client: { from: () => ({ insert }) } as unknown as FeedbackClient, insert };
  };
  it('inserts one row into the questionnaire table and reports success', async () => {
    const { client: fake, insert } = client(() => Promise.resolve({ error: null }));
    expect(await sendFeedback({ context: 'manual', outcome: 'submitted', reason: 'other', detail: 'text' }, { client: fake })).toBe(true);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(Object.keys(insert.mock.calls[0][0] as object).sort()).toEqual(['app_version', 'contact_ok', 'context', 'detail', 'outcome', 'price_band', 'reason', 'session_id', 'step']);
  });
  it('never rejects: a refusal, a throw and a stall all return false', async () => {
    expect(await sendFeedback({ context: 'manual', outcome: 'dismissed' }, { client: client(() => Promise.resolve({ error: { message: 'FEEDBACK_RATE_LIMIT' } })).client })).toBe(false);
    expect(await sendFeedback({ context: 'manual', outcome: 'dismissed' }, { client: client(() => { throw new Error('offline'); }).client })).toBe(false);
    vi.useFakeTimers();
    const pending = sendFeedback({ context: 'manual', outcome: 'dismissed' }, { client: client(() => new Promise(() => undefined)).client, timeoutMs: 1000 });
    expect(feedbackRequestInFlight()).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(false);
    expect(feedbackRequestInFlight()).toBe(false);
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
  it('fires only when the latest run completed with no match', () => {
    expect(latestRunFoundNothing(undefined)).toBe(false);
    expect(latestRunFoundNothing([])).toBe(false);
    expect(latestRunFoundNothing([{ status: 'completed', opportunityIds: [] }])).toBe(true);
    expect(latestRunFoundNothing([{ status: 'completed', opportunityIds: ['a'] }])).toBe(false);
    expect(latestRunFoundNothing([{ status: 'failed', opportunityIds: [] }])).toBe(false);
    expect(latestRunFoundNothing([{ status: 'running', opportunityIds: [] }])).toBe(false);
    expect(latestRunFoundNothing([{ status: 'completed', opportunityIds: ['a'] }, { status: 'completed', opportunityIds: [] }])).toBe(false);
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
