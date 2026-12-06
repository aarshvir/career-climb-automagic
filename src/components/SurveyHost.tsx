import { Suspense, lazy, useEffect, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
// The dialog (and its Radix parts) load only when a survey is actually asked for.
const DropOffSurvey = lazy(() => import('@/components/DropOffSurvey'));
import { closeSurveyDialog, currentDialog, noteLocation, registerDialogHost, setSurveysEnabled, subscribeDialog } from '@/lib/feedback';

/**
 * Mounted once by the app shell. It arms the questionnaire (pages rendered on their own never show one), renders the one survey dialog that the triggers ask for,
 * continues to the original destination when a survey interrupted a link, and notes where this browser last was so a later session can ask once about a visit that
 * ended inside onboarding. Nothing here sends an analytics event.
 */
export default function SurveyHost() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const request = useSyncExternalStore(subscribeDialog, currentDialog, currentDialog);
  const userId = user?.id;
  useEffect(() => { setSurveysEnabled(true); const unregister = registerDialogHost(); return () => { unregister(); setSurveysEnabled(false); closeSurveyDialog(); }; }, []);
  useEffect(() => { if (userId) noteLocation(userId, pathname); }, [userId, pathname]);
  // A survey belongs to the page and the person it was opened for.
  useEffect(() => { closeSurveyDialog(); }, [pathname]);
  useEffect(() => { if (request && request.userId !== userId) closeSurveyDialog(); }, [request, userId]);
  if (!request || !userId || request.userId !== userId) return null;
  return <Suspense fallback={null}><DropOffSurvey key={request.seq} variant="dialog" context={request.context} userId={userId} step={request.step ?? null} leaving={!!request.leaveTo} skipLabel={request.leaveTo ? 'Skip and leave' : 'Skip'}
    onFinish={() => { const to = request.leaveTo; closeSurveyDialog(); if (to) navigate(to); }} /></Suspense>;
}
