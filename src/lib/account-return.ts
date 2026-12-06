import { isSavedCheckContinuationPath, type SavedCheckContinuationPath } from './saved-check-continuation';
import { isApplicationSourcePath, type ApplicationSourcePath } from './application-source-selection';
import { passPlans, type PassPlanKey } from './pass-plans';
import { isLoopSubscriptionPlan, subscriptionPlans, type LoopSubscriptionPlan } from './subscription-plans';
import { FEEDBACK_CONTEXTS, type FeedbackContext } from './feedback-codes';
import {isLocalizedLoopPricingReturn,isLoopLocalCountry,isLoopLocalCurrency,loopPricingReturn,type LocalizedLoopPricingReturn,type LoopPriceMarket} from './loop-local-prices';

const KEY = 'jobvance_account_return_v1';
const TTL = 30 * 60 * 1000;
type LoopReturn = '/loop' | '/loop?audience=student' | '/loop?audience=mba' | '/loop?audience=professional';
const loopPaths: readonly string[] = ['/loop', '/loop?audience=student', '/loop?audience=mba', '/loop?audience=professional'];
const adminSections = ['today', 'growth', 'users', 'revenue', 'marketing', 'acquisition', 'journeys', 'operations', 'support'] as const;
type AdminRoot = '/admin' | `/admin/${typeof adminSections[number]}` | '/admin-original' | '/admin2';
type AdminReturn = AdminRoot | `${AdminRoot}?days=${7 | 30 | 90}`;
const adminRoots = ['/admin', ...adminSections.map(section => `/admin/${section}`), '/admin-original', '/admin2'];
const adminPaths: readonly string[] = adminRoots.flatMap(root => [root, ...[7, 30, 90].map(days => `${root}?days=${days}`)]);
type WorkspaceReturn = '/dashboard' | `/dashboard?tab=${'cv' | 'tailor' | 'tracker' | 'billing'}`;
const workspacePaths: readonly string[] = ['/dashboard', '/dashboard?tab=cv', '/dashboard?tab=tailor', '/dashboard?tab=tracker', '/dashboard?tab=billing'];
// Choosing a pass while signed out returns to the Pricing page with that plan shown, never to checkout.
type PricingReturn = '/pricing' | `/pricing?plan=${PassPlanKey}` | `/pricing?loopPlan=${LoopSubscriptionPlan}` | LocalizedLoopPricingReturn;
const pricingPaths: readonly string[] = ['/pricing', ...passPlans.map(plan => `/pricing?plan=${plan.key}`), ...subscriptionPlans.map(plan => `/pricing?loopPlan=${plan.id}`)];
// The feedback page is a safe destination after sign-in: a fixed path with one allow-listed context, nothing else.
type FeedbackReturn = '/feedback' | `/feedback?ctx=${FeedbackContext}`;
const feedbackPaths: readonly string[] = ['/feedback', ...FEEDBACK_CONTEXTS.map(context => `/feedback?ctx=${context}`)];
type PrivateReturn = LoopReturn | AdminReturn | WorkspaceReturn | SavedCheckContinuationPath | ApplicationSourcePath | '/applications' | '/onboarding' | '/check' | PricingReturn | FeedbackReturn;
const privateReturnPaths = [...loopPaths, ...adminPaths, ...workspacePaths, '/applications', '/onboarding', '/check', ...pricingPaths, ...feedbackPaths];
const isPrivateReturn = (value: unknown): value is PrivateReturn => typeof value === 'string' && (privateReturnPaths.includes(value) || isSavedCheckContinuationPath(value) || isApplicationSourcePath(value) || isLocalizedLoopPricingReturn(value));

/** Carry only the workspace's fixed tab, never other query data or fragments. */
export function workspaceReturnPath(search: string): WorkspaceReturn | ApplicationSourcePath | '/loop' {
  const exact = `/dashboard${search}`;
  if (isApplicationSourcePath(exact)) return exact;
  const tabs = new URLSearchParams(search).getAll('tab');
  const path = `/dashboard?tab=${tabs[0] ?? ''}`;
  return tabs.length === 1 && workspacePaths.includes(path) ? path as WorkspaceReturn : '/loop';
}

/** Bounded destinations and opaque selectors only; never CV text or tokens. */
export function accountDestination(value: string | null): PrivateReturn | '/check' {
  return value === '/dashboard' ? '/loop' : isPrivateReturn(value) ? value : '/loop';
}

/**
 * Names the plan or pass that a validated pricing return path points at, for a line on the sign-in page.
 * It reads only the output of accountDestination (the same validation the redirect uses), carries the
 * plan name alone (never a price) and returns null for every other destination or any rejected value.
 */
export function pricingChoiceFromReturn(value: string | null): { product: 'loop' | 'pass'; name: string } | null {
  const path = accountDestination(value);
  if (!path.startsWith('/pricing?')) return null;
  const query = new URLSearchParams(path.slice('/pricing?'.length));
  const loop = subscriptionPlans.find(plan => plan.id === query.get('loopPlan'));
  if (loop) return { product: 'loop', name: loop.name };
  const pass = passPlans.find(plan => plan.key === query.get('plan'));
  return pass ? { product: 'pass', name: pass.name } : null;
}

/**
 * Where "Continue my setup" goes when the person came from a specific plan: /onboarding with the three values of the pricing return
 * (plan, billing country, currency), all taken from state the pricing page already validates. Anything that does not validate
 * gives the plain /onboarding, so a setup link never carries a value the pricing page would not accept.
 */
export function onboardingPathForChoice(plan: LoopSubscriptionPlan, market: LoopPriceMarket): string {
  try { return `/onboarding${loopPricingReturn(plan, market).slice('/pricing'.length)}`; } catch { return '/onboarding'; }
}

/**
 * The pricing return an onboarding address points back to, or null. Only exactly one plan, one billing country and one currency, each on the
 * pricing allowlists, is read (other query values, such as advertising tags, are ignored). The result is built by loopPricingReturn and must pass the
 * same two checks as a sign-in return (isLocalizedLoopPricingReturn and accountDestination), so it is a path the pricing page itself accepts.
 */
export function pricingReturnFromOnboarding(search: string): LocalizedLoopPricingReturn | null {
  const query = new URLSearchParams(search);
  const plans = query.getAll('loopPlan'), countries = query.getAll('country'), currencies = query.getAll('currency');
  if (plans.length !== 1 || countries.length !== 1 || currencies.length !== 1) return null;
  const [plan] = plans, [country] = countries, [currency] = currencies;
  if (!isLoopSubscriptionPlan(plan) || !isLoopLocalCurrency(currency) || !(isLoopLocalCountry(country) || country === 'other' && currency === 'USD')) return null;
  const path = loopPricingReturn(plan, { country, currency });
  return isLocalizedLoopPricingReturn(path) && accountDestination(path) === path ? path : null;
}

export function rememberLoopReturn(value: string | null, now = Date.now()): void {
  try {
    if (isPrivateReturn(value)) sessionStorage.setItem(KEY, JSON.stringify({ path: value, expiresAt: now + TTL }));
    else sessionStorage.removeItem(KEY);
  } catch { /* Signing in still works when tab storage is unavailable. */ }
}

export function peekLoopReturn(now = Date.now()): PrivateReturn | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw || raw.length > 200) return null;
    const value = JSON.parse(raw);
    return isPrivateReturn(value.path) && typeof value.expiresAt === 'number' && value.expiresAt > now && value.expiresAt <= now + TTL ? accountDestination(value.path) : null;
  } catch { return null; }
}

export function takeLoopReturn(now = Date.now()): PrivateReturn | null {
  const path = peekLoopReturn(now);
  try { sessionStorage.removeItem(KEY); } catch { /* Storage can be disabled. */ }
  return path;
}
