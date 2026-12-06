import { Helmet } from 'react-helmet-async';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import DropOffSurvey from '@/components/DropOffSurvey';
import { isFeedbackContext } from '@/lib/feedback';

/**
 * The drop-off questionnaire as a page: the same survey, for a signed-in person who follows a link to it (`/feedback?ctx=manual`; a later email link would carry the
 * context it asks about). Signed-out visitors are sent to sign in and come back here. Not indexed. Opening it is the person's own choice, so no frequency limit applies.
 */
export default function Feedback() {
  const { user, loading } = useAuth();
  const [params] = useSearchParams();
  const asked = params.get('ctx');
  const context = isFeedbackContext(asked) ? asked : 'manual';
  return <main className="feedback-page" style={{ maxWidth: 720, margin: '0 auto', padding: '36px 24px 80px' }}>
    <Helmet><title>Give feedback | Jobvance</title><meta name="robots" content="noindex,nofollow" /></Helmet>
    <h1 style={{ fontSize: 'clamp(1.6rem, 5vw, 2.2rem)', lineHeight: 1.15, margin: '0 0 12px' }}>Give feedback</h1>
    {loading ? <p role="status">Loading your account…</p>
      : !user ? <>
        <p>Sign in to tell us what stopped you.</p>
        <p><Link to={`/auth?next=${encodeURIComponent(`/feedback?ctx=${context}`)}`}>Sign in</Link></p>
      </>
      : <>
        <p>One tap, then one optional question.</p>
        <DropOffSurvey key={user.id} variant="page" context={context} userId={user.id} step="/feedback" />
      </>}
  </main>;
}
