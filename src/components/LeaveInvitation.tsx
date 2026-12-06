import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import FailClosed from '@/components/FailClosed';
import { AFTER_LEAVING_NOTE, claimInvitation, type Invitation } from '@/lib/feedback';
import { loadedFeedbackCard } from '@/lib/feedback-card';

/**
 * The only way a drop-off question reaches a person who leaves a page: after they have arrived on the next one, a voluntary card at the top of its content, in the page
 * flow (never fixed, never a dialog, never focused). It is decided in the layout phase of the commit that shows the new page, so the card is part of that page's first
 * paint and nothing is pushed down later. It is drawn only from card code that had already loaded; if that code is missing or throws, nothing is drawn and the page is
 * exactly as it would have been. Nothing here touches the click that brought the person to the page.
 */
export default function LeaveInvitation() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const userId = user?.id;
  const [shown, setShown] = useState<{ invitation: Invitation; pathname: string } | null>(null);
  const handled = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = `${userId ?? ''}|${pathname}`;
    if (handled.current === key) return;
    handled.current = key;
    const claimed = userId ? claimInvitation({ userId, pathname }) : null;
    setShown(claimed ? { invitation: claimed, pathname } : null);
  }, [pathname, userId]);
  const Card = loadedFeedbackCard();
  if (!shown || shown.pathname !== pathname || !Card || !userId || shown.invitation.userId !== userId) return null;
  return <FailClosed key={`${userId}|${pathname}`} onFail={() => setShown(null)}>
    <div className="ds-leave"><Card variant="inline" context={shown.invitation.context} userId={userId} step={shown.invitation.step} note={AFTER_LEAVING_NOTE} compact onFinish={() => setShown(null)} /></div>
  </FailClosed>;
}
