import { Suspense, lazy, useEffect, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import FailClosed from '@/components/FailClosed';
// The dialog (and its Radix parts) load only when a person asks for it with "Give feedback".
const DropOffSurvey = lazy(() => import('@/components/DropOffSurvey'));
import { closeSurveyDialog, currentDialog, noteLocation, registerDialogHost, setSurveysEnabled, subscribeDialog } from '@/lib/feedback';

/**
 * Mounted once by the app shell. It arms the questionnaire (pages rendered on their own never show one), renders the one dialog a person asks for with "Give feedback",
 * and notes where this browser last was so a later session can ask once about a visit that ended inside onboarding. It never intercepts a click, and nothing here
 * sends an analytics event. If the dialog's code cannot load, the request is dropped and the page carries on.
 */
export default function SurveyHost() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const request = useSyncExternalStore(subscribeDialog, currentDialog, currentDialog);
  const userId = user?.id;
  useEffect(() => { setSurveysEnabled(true); const unregister = registerDialogHost(); return () => { unregister(); setSurveysEnabled(false); closeSurveyDialog(); }; }, []);
  useEffect(() => { if (userId) noteLocation(userId, pathname); }, [userId, pathname]);
  // A survey belongs to the page and the person it was opened for.
  useEffect(() => { closeSurveyDialog(); }, [pathname]);
  useEffect(() => { if (request && request.userId !== userId) closeSurveyDialog(); }, [request, userId]);
  if (!request || !userId || request.userId !== userId) return null;
  return <FailClosed key={request.seq} onFail={closeSurveyDialog}><Suspense fallback={null}>
    <DropOffSurvey variant="dialog" context={request.context} userId={userId} step={request.step ?? null} onFinish={closeSurveyDialog} />
  </Suspense></FailClosed>;
}
