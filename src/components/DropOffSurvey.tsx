import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import {
  CONTACT_LABEL, DETAIL_HINT, DETAIL_MAX, IDLE_TITLE, PRICE_BANDS, QUESTION, THANKS_TEXT, followUpFor, markDismissed, markSubmitted, reasonLabel, reasonOptions, sendFeedback,
  type FeedbackContext, type FeedbackReason, type PriceBand,
} from '@/lib/feedback';
import './DropOffSurvey.css';

export interface DropOffSurveyProps {
  context: FeedbackContext;
  /** A modal dialog (a bottom sheet on a phone), a card in the page flow, or the same card as a page's own content. */
  variant: 'dialog' | 'inline' | 'page';
  userId: string;
  /** An onboarding step key or a page path; the query string is never stored. */
  step?: string | null;
  /** Called once when the person is done: at once after a dismissal; after an answer once its row was attempted. */
  onFinish?: (outcome: 'submitted' | 'dismissed') => void;
  /** Skip wording on the first screen, e.g. "Skip and leave" when a link out of the page was intercepted. */
  skipLabel?: string;
  /** The person is on their way out: an answer finishes at once, with no thank-you screen, and a failed send never holds them back. */
  leaving?: boolean;
}

type Screen = 'reason' | 'follow' | 'thanks';

/**
 * The drop-off questionnaire (design of 6 Dec 2026): one tap for "What stopped you?", then at most one optional follow-up with an unticked "You can email me about this".
 * The copy states facts only: it promises no reply and no fix.
 */
export default function DropOffSurvey({ context, variant, userId, step = null, onFinish, skipLabel = 'Skip', leaving = false }: DropOffSurveyProps) {
  const [screen, setScreen] = useState<Screen>('reason');
  const [reason, setReason] = useState<FeedbackReason | null>(null);
  const [detail, setDetail] = useState('');
  const [band, setBand] = useState<PriceBand | null>(null);
  const [contact, setContact] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const opener = useRef<HTMLElement | null>(null), sheet = useRef<HTMLDivElement>(null);
  // Where focus was when the survey opened, so a dialog can give it back (Radix only returns focus to a trigger, and this one has none).
  useLayoutEffect(() => { opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null; }, []);
  const finished = useRef(false), mounted = useRef(true), heading = useRef<HTMLHeadingElement>(null), thanks = useRef<HTMLParagraphElement>(null), moved = useRef(false);
  const ids = useId();
  const titleId = `${ids}-title`, fieldId = `${ids}-detail`, hintId = `${ids}-hint`;
  const title = context === 'onboarding_idle' && screen === 'reason' ? IDLE_TITLE : QUESTION;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Focus follows the person's own taps: after the first screen it moves to the new screen's heading or confirmation, never on first paint of an inline card.
  useEffect(() => {
    if (!moved.current && screen === 'reason') return;
    moved.current = true;
    sheet.current?.scrollTo?.(0, 0);   // a new screen starts at its top, whatever the long list before it was scrolled to
    (screen === 'thanks' ? thanks.current : heading.current)?.focus();
  }, [screen]);

  const finish = (outcome: 'submitted' | 'dismissed') => { if (finished.current) return; finished.current = true; onFinish?.(outcome); };
  async function submit(choice: FeedbackReason, extra: { detail?: string; band?: PriceBand | null; contact?: boolean } = {}) {
    setSending(true); setFailed(false);
    const ok = await sendFeedback({ context, step, outcome: 'submitted', reason: choice, detail: extra.detail, priceBand: extra.band, contactOk: extra.contact });
    if (ok) markSubmitted(userId, context);
    if (leaving) { finish('submitted'); return; }
    if (!mounted.current) return;
    setSending(false);
    if (ok) setScreen('thanks'); else setFailed(true);
  }
  function dismiss() {
    if (sending || finished.current) return;
    markDismissed(userId, context);
    void sendFeedback({ context, step, outcome: 'dismissed' });
    finish('dismissed');
  }
  function choose(code: FeedbackReason) {
    if (sending) return;
    setReason(code);
    if (followUpFor(code).kind === 'none') void submit(code); else setScreen('follow');
  }
  /** Close, Esc or a tap outside: before an answer it is a dismissal, after one it just closes. */
  function closeRequested() { if (screen === 'thanks') finish('submitted'); else dismiss(); }

  const follow = reason ? followUpFor(reason) : null;
  const heading_ = screen === 'reason' ? title : screen === 'follow' ? QUESTION : '';
  const content: ReactNode = <>
    {screen === 'reason' && <div role="group" aria-labelledby={titleId} className="ds-options">
      {reasonOptions(context).map(option => <button key={option.code} type="button" className="ds-option" disabled={sending} onClick={() => choose(option.code)}>{option.label}</button>)}
      {sending && <p className="ds-status" role="status">Sending…</p>}
      {failed && <p className="ds-error" role="alert">That did not send. You can try again or skip.</p>}
      {variant !== 'page' && <div className="ds-actions"><button type="button" className="ds-secondary" disabled={sending} onClick={dismiss}>{skipLabel}</button></div>}
    </div>}
    {screen === 'follow' && reason && follow && <form className="ds-follow" onSubmit={event => { event.preventDefault(); if (!sending) void submit(reason, { detail, band, contact }); }}>
      <p className="ds-picked">{reasonLabel(reason, context)}</p>
      {follow.kind === 'text' && <div className="ds-field">
        <label htmlFor={fieldId}>{follow.prompt}</label>
        <textarea id={fieldId} rows={3} maxLength={DETAIL_MAX} value={detail} disabled={sending} aria-describedby={hintId} placeholder={follow.example ? `e.g. ${follow.example}` : undefined} onChange={event => setDetail(event.target.value)} />
        <p id={hintId} className="ds-hint">{DETAIL_HINT}</p>
      </div>}
      {follow.kind === 'chips' && <fieldset className="ds-field ds-chips"><legend>{follow.prompt}</legend>
        <div>{PRICE_BANDS.map(item => <button key={item.code} type="button" className="ds-chip" aria-pressed={band === item.code} disabled={sending} onClick={() => setBand(value => value === item.code ? null : item.code)}>{item.label}</button>)}</div>
      </fieldset>}
      <label className="ds-contact"><input type="checkbox" checked={contact} disabled={sending} onChange={event => setContact(event.target.checked)} /> <span>{CONTACT_LABEL}</span></label>
      {sending && <p className="ds-status" role="status">Sending…</p>}
      {failed && <p className="ds-error" role="alert">That did not send. You can try again or skip.</p>}
      <div className="ds-actions">
        <button type="submit" className="ds-primary" disabled={sending}>Send</button>
        <button type="button" className="ds-secondary" disabled={sending} onClick={() => { if (!sending) void submit(reason); }}>Skip</button>
      </div>
    </form>}
    {screen === 'thanks' && <div className="ds-thanks">
      <p ref={thanks} tabIndex={-1} role="status">{THANKS_TEXT}</p>
      {reason === 'no_cv_now' && <p><Link to="/help#no-cv">Build a CV from my answers (guide)</Link></p>}
      {reason === 'broken' && <p><Link to="/contact">Open the contact page</Link></p>}
      {variant !== 'page' && <div className="ds-actions"><button type="button" className="ds-secondary" onClick={() => finish('submitted')}>Done</button></div>}
    </div>}
  </>;

  if (variant === 'dialog') {
    return <Dialog.Root open onOpenChange={open => { if (!open) closeRequested(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="ds-overlay" />
        <Dialog.Content ref={sheet} className="ds-sheet" data-analytics="off" aria-labelledby={titleId} aria-describedby={undefined} onCloseAutoFocus={event => { event.preventDefault(); if (opener.current?.isConnected) opener.current.focus(); }} onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus(); }}>
          <div className="ds-head">
            {screen === 'thanks' ? <Dialog.Title id={titleId} className="ds-title">Thank you</Dialog.Title> : <Dialog.Title id={titleId} ref={heading} tabIndex={-1} className="ds-title">{heading_}</Dialog.Title>}
            <Dialog.Close className="ds-x" aria-label="Close" disabled={sending}><X aria-hidden="true" size={18} /></Dialog.Close>
          </div>
          {content}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>;
  }
  return <section data-analytics="off" className={`ds-card${variant === 'page' ? ' ds-card--page' : ''}`} aria-labelledby={titleId} onKeyDown={event => { if (event.key === 'Escape' && variant === 'inline') { event.stopPropagation(); closeRequested(); } }}>
    <div className="ds-head">
      {screen === 'thanks' ? <h2 id={titleId} className="ds-title">Thank you</h2> : <h2 id={titleId} ref={heading} tabIndex={-1} className="ds-title">{heading_}</h2>}
      {variant === 'inline' && <button type="button" className="ds-x" aria-label="Close" disabled={sending} onClick={closeRequested}><X aria-hidden="true" size={18} /></button>}
    </div>
    {content}
  </section>;
}
