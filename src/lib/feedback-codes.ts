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

export const DETAIL_MAX = 300;
export const DETAIL_HINT = "Please don't include personal details.";
export const CONTACT_LABEL = 'You can email me about this';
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

export type FollowUp = { kind: 'none' } | { kind: 'text'; prompt: string; example?: string } | { kind: 'chips'; prompt: string };
/** The one optional follow-up that depends on the answer. */
export function followUpFor(reason: FeedbackReason): FollowUp {
  switch (reason) {
    case 'no_fit_jobs': return { kind: 'text', prompt: 'Which job and city were you hoping for?', example: 'Restaurant manager, Dubai' };
    case 'price': return { kind: 'chips', prompt: 'What would feel fair?' };
    case 'broken': return { kind: 'text', prompt: 'What went wrong?' };
    case 'unclear': case 'trust': case 'too_long': case 'other': return { kind: 'text', prompt: 'What would have helped?' };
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
/** Free text as stored: control characters out, whitespace collapsed, trimmed, at most 300 characters (by code point, so a surrogate pair is never cut). */
export function cleanDetail(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const flat = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const capped = Array.from(flat).slice(0, DETAIL_MAX).join('').trim();
  return capped || null;
}
