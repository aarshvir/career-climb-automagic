import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import DropOffSurvey from '@/components/DropOffSurvey';
import { claimSurvey, onboardingStepKey, previousSessionEndedInOnboarding, type FeedbackContext } from '@/lib/feedback';
import { useIdleSurvey, useLeaveSurvey } from '@/lib/use-drop-off-surveys';

/** A card in the page flow. It claims the one survey of this session when `when` first holds and the gate allows it, and stays until it is answered or skipped. */
export function InlineSurvey({ context, when, step, isBusy }: { context: FeedbackContext; when: boolean; step?: string | null; isBusy?: () => boolean }) {
  const { user } = useAuth();
  const [state, setState] = useState<'idle' | 'shown' | 'gone'>('idle');
  const userId = user?.id;
  useEffect(() => {
    if (state !== 'idle' || !when || !userId) return;
    if (claimSurvey({ userId, context, busy: isBusy?.() ?? false })) setState('shown');
  }, [state, when, userId, context, isBusy]);
  if (state !== 'shown' || !userId) return null;
  return <DropOffSurvey variant="inline" context={context} userId={userId} step={step ?? null} onFinish={() => setState('gone')} />;
}

/** The "Stuck?" card: shown under the step after 45 s without input, click or scroll on that step. */
export function IdleSurvey({ context, active, stepKey, isBusy }: { context: FeedbackContext; active: boolean; stepKey: string; isBusy?: () => boolean }) {
  const { user } = useAuth();
  const shown = useIdleSurvey({ context, active, stepKey, isBusy });
  const [gone, setGone] = useState(false);
  if (!shown || gone || !user?.id) return null;
  return <DropOffSurvey variant="inline" context={context} userId={user.id} step={stepKey} onFinish={() => setGone(true)} />;
}

/**
 * The onboarding triggers, for a setup that is not saved: the leave sheet (a link out of the page, or on a desktop the pointer leaving the top after 20 s) and the
 * "Stuck?" card (45 s idle on one step). The return card (a later session after one that ended in onboarding) is `OnboardingReturnSurvey`.
 */
export function OnboardingSurveys({ active, step, isBusy }: { active: boolean; step: number; isBusy: () => boolean }) {
  const key = onboardingStepKey(step);
  useLeaveSurvey({ context: 'onboarding_leave', armed: active, step: () => key, isBusy, topExitAfterMs: 20_000 });
  return <IdleSurvey context="onboarding_idle" active={active} stepKey={key} isBusy={isBusy} />;
}

/** At the top of /onboarding or /loop: once, in a later session after one that ended inside onboarding, with no saved setup. */
export function OnboardingReturnSurvey({ noSavedSetup, step }: { noSavedSetup: boolean; step: string }) {
  const { user } = useAuth();
  return <InlineSurvey context="onboarding_return" when={noSavedSetup && !!user?.id && previousSessionEndedInOnboarding(user.id)} step={step} />;
}
