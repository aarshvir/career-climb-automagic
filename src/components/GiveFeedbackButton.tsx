import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { cleanStep, openSurveyDialog } from '@/lib/feedback';
import './GiveFeedbackButton.css';

/** "Give feedback": opens the questionnaire dialog (signed-in people only); falls back to the /feedback page when a dialog cannot open here. */
export default function GiveFeedbackButton({ className, children = 'Give feedback' }: { className?: string; children?: string }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (!user?.id) return null;
  const userId = user.id;
  // Deferred one tick so a menu this button sits in has closed (an open menu is a dialog) before the survey asks to open.
  const open = () => { window.setTimeout(() => { if (!openSurveyDialog({ userId, context: 'manual', step: cleanStep(pathname) })) navigate('/feedback?ctx=manual'); }, 0); };
  // Not part of the click recording: that a person asked to give feedback is theirs, like everything inside the questionnaire.
  return <button type="button" className={className} data-analytics="off" onClick={open}>{children}</button>;
}
