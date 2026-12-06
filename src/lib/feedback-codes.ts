/**
 * Codes, wording and pure rules of the drop-off questionnaire (design of 6 Dec 2026). No imports and no side effects, so the sign-in return allow-list, the
 * migration test and the components can all read the same lists. The stored codes must match the check constraints of
 * `supabase/migrations/20261206090000_jobvance_feedback_responses.sql` (a test compares them).
 */
export const FEEDBACK_CONTEXTS = ['onboarding_leave', 'onboarding_idle', 'onboarding_return', 'loop_no_matches', 'pricing_leave', 'cv_check_limit', 'manual'] as const;
export type FeedbackContext = typeof FEEDBACK_CONTEXTS[number];
export const FEEDBACK_REASONS = ['no_fit_jobs', 'too_long', 'no_cv_now', 'unclear', 'trust', 'price', 'not_looking', 'broken', 'other'] as const;
export type FeedbackReason = typeof FEEDBACK_REASONS[number];
export const FEEDBACK_OUTCOMES = ['submitted', 'dismissed'] as const;
export type FeedbackOutcome = typeof FEEDBACK_OUTCOMES[number];
/** The four "what would feel fair?" chips: stored code and shown wording. */
export const PRICE_BANDS = [
  { code: 'free', label: 'Only free' },
  { code: 'up_to_5', label: 'Up to $5' },
  { code: 'once_9_19', label: '$9-19 once' },
  { code: 'monthly_29_plus', label: '$29+/month' },
] as const;
export type PriceBand = typeof PRICE_BANDS[number]['code'];

/** The optional "what kind of job?" chips shown after "It didn't find jobs that fit me": stored code and shown wording. */
export const JOB_FAMILIES = [
  { code: 'tech', label: 'Tech / IT' },
  { code: 'sales_marketing', label: 'Sales / marketing' },
  { code: 'finance', label: 'Finance / accounting' },
  { code: 'hospitality_retail', label: 'Hospitality / retail' },
  { code: 'healthcare', label: 'Healthcare' },
  { code: 'engineering_construction', label: 'Engineering / construction' },
  { code: 'admin_hr', label: 'Admin / HR' },
  { code: 'other_family', label: 'Something else' },
] as const;
export type JobFamily = typeof JOB_FAMILIES[number]['code'];

/** Offered only on the second screen, unticked. It states what ticking allows and promises nothing. */
export const CONTACT_LABEL = 'You can email me a reply about this answer';
export const BUILD_CV_LINK_LABEL = 'How to build a first CV';
export const BUILD_CV_LINK_TO = '/help#no-cv';
/** One line under the heading of a card that appears on the page after the one the person left. */
export const AFTER_LEAVING_NOTE = 'Optional. You can ignore this card.';
export const THANKS_TEXT = 'Thanks, this goes straight to the team.';
export const QUESTION = 'What stopped you?';
export const IDLE_TITLE = "Stuck? Tell us what's missing";

export const isFeedbackContext = (value: unknown): value is FeedbackContext => typeof value === 'string' && (FEEDBACK_CONTEXTS as readonly string[]).includes(value);

const ONBOARDING: readonly FeedbackReason[] = ['no_fit_jobs', 'too_long', 'no_cv_now', 'unclear', 'trust', 'not_looking', 'broken', 'other'];
/** Reasons shown for each context, in the fixed order of the design (never shuffled, so answers stay comparable). */
export const CONTEXT_REASONS: Record<FeedbackContext, readonly FeedbackReason[]> = {
  onboarding_leave: ONBOARDING,
  onboarding_idle: ONBOARDING,
  onboarding_return: ONBOARDING,
  loop_no_matches: ['no_fit_jobs', 'unclear', 'broken', 'not_looking', 'other'],
  pricing_leave: ['price', 'unclear', 'no_fit_jobs', 'not_looking', 'other'],
  cv_check_limit: ['price', 'unclear', 'broken', 'not_looking', 'other'],
  manual: FEEDBACK_REASONS,
};

const WORDING: Record<FeedbackReason, string> = {
  no_fit_jobs: "It didn't find jobs that fit me",
  too_long: 'Setting up takes too long',
  no_cv_now: "I don't have my CV with me right now",
  unclear: "I'm not sure what it does for me",
  trust: "I'm not comfortable sharing my CV",
  price: 'It costs more than I want to pay',
  not_looking: "I'm not job hunting right now / just looking",
  broken: "Something didn't work",
  other: 'Something else',
};
const ONBOARDING_NO_FIT = "I don't think it covers my kind of job";

/** The wording shown for a reason; on the onboarding contexts the "no fit" answer is about coverage, as nothing has been searched yet. */
export function reasonLabel(reason: FeedbackReason, context: FeedbackContext): string {
  return reason === 'no_fit_jobs' && context.startsWith('onboarding_') ? ONBOARDING_NO_FIT : WORDING[reason];
}
export function reasonOptions(context: FeedbackContext): Array<{ code: FeedbackReason; label: string }> {
  return CONTEXT_REASONS[context].map(code => ({ code, label: reasonLabel(code, context) }));
}

/**
 * What the second screen shows for an answer: nothing (the answer is sent on the tap), one optional fixed-choice set, or only the contact choice.
 * There is no free text in this release.
 */
export type FollowUp = { kind: 'none' } | { kind: 'contact' } | { kind: 'chips'; field: 'job_family' | 'price_band'; prompt: string };
export function followUpFor(reason: FeedbackReason): FollowUp {
  switch (reason) {
    case 'no_fit_jobs': return { kind: 'chips', field: 'job_family', prompt: 'What kind of job were you hoping for?' };
    case 'price': return { kind: 'chips', field: 'price_band', prompt: 'What would feel fair?' };
    case 'unclear': case 'trust': case 'too_long': case 'broken': case 'other': return { kind: 'contact' };
    default: return { kind: 'none' };
  }
}

/** The onboarding step keys, by step index, as stored in `step`. */
export const ONBOARDING_STEP_KEYS = ['roles', 'locations', 'pay', 'privacy', 'cv', 'review'] as const;
export const onboardingStepKey = (step: number): string => ONBOARDING_STEP_KEYS[step] ?? 'roles';

/** An onboarding step key or a page path, never a query string or fragment; null when nothing usable remains. */
export function cleanStep(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const base = value.split(/[?#]/)[0].replace(/[\u0000-\u001f\u007f\s]/g, '').slice(0, 120);
  return base || null;
}
