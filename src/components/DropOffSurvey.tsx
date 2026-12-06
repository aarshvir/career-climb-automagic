import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import {
  BUILD_CV_LINK_LABEL, BUILD_CV_LINK_TO, CONTACT_LABEL, IDLE_TITLE, buildFeedbackRow, fieldHasFocus, JOB_FAMILIES, PRICE_BANDS, QUESTION, THANKS_TEXT, followUpFor, markDismissed, markSubmitted, newSubmissionId, reasonLabel, reasonOptions, sendFeedback, sendFeedbackRow,
  type FeedbackContext, type FeedbackReason, type FeedbackRow, type JobFamily, type PriceBand,
} from '@/lib/feedback';
import './DropOffSurvey.css';

export interface DropOffSurveyProps {
  context: FeedbackContext;
  /** A modal dialog (a bottom sheet on a phone) the person asked for, a card in the page flow, or the same card as a page's own content. */
  variant: 'dialog' | 'inline' | 'page';
  userId: string;
  /** An onboarding step key or a page path; the query string is never stored. */
  step?: string | null;
  /** Called once when the person is done: at once after a dismissal or a skip; after an answer, from the thank-you screen. */
  onFinish?: (outcome: 'submitted' | 'dismissed') => void;
  skipLabel?: string;
  /** One line under the heading, for a card that appears on a page the person did not ask for. */
  note?: string;
  /** Start as the heading, the note and two buttons (Choose an answer, Skip), so a card on a page the person did not ask for never fills their first screen; the options show after their tap. */
  compact?: boolean;
}

type Screen = 'reason' | 'follow' | 'thanks';
/**
 * Where the one answer this card sends is: not sent yet, on the wire, not confirmed (it may have been stored), or definitely refused (nothing was stored). A refusal proves only
 * that the request it answered was refused, so `rejected` is only ever the state of an answer whose every try so far was refused; once any try could not be confirmed, a later
 * refusal leaves the answer `unconfirmed`.
 */
type Phase = 'idle' | 'sending' | 'unconfirmed' | 'rejected';

/**
 * The drop-off questionnaire (design of 6 Dec 2026, corrected after review): one tap for "What stopped you?", then, for some answers, one optional second screen of
 * fixed choices with an unticked "You can email me a reply about this answer". There is no free text. The copy states facts only: it promises no reply and no fix.
 *
 * One answer has one identity and one payload. The `submission_id` and the row are made when the person sends (or makes a one-tap answer) and are never rebuilt: from then on
 * the choices and the contact box are read-only, "Try again" resends exactly that row, and only a response with no error counts as stored. A timeout, a network error or a 5xx
 * is unconfirmed ("We couldn't confirm this was saved."); a definite refusal of every try means nothing was stored, but a refusal of a retry says nothing about an earlier try that
 * could not be confirmed, so that doubt stays until an exact acknowledgement. The row names the person who answered (`user_id`), so a request signed by another session is refused
 * by the table. A write never holds the person: Skip, Close and navigation stay available
 * throughout and a pending write finishes in the background. The card belongs to the account it was opened for; a parent keys it by user id, and a late result from an old
 * owner can neither change what a new owner sees nor write under the new account.
 */
export default function DropOffSurvey({ context, variant, userId, step = null, onFinish, skipLabel = 'Skip', note, compact = false }: DropOffSurveyProps) {
  const [screen, setScreen] = useState<Screen>('reason');
  const [reason, setReason] = useState<FeedbackReason | null>(null);
  const [band, setBand] = useState<PriceBand | null>(null);
  const [family, setFamily] = useState<JobFamily | null>(null);
  const [contact, setContact] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  /** The latest try was refused although an earlier try of this answer could not be confirmed: the doubt stays, and the line says why. */
  const [refusedAfterDoubt, setRefusedAfterDoubt] = useState(false);
  const [revealed, setRevealed] = useState(!compact);
  const owner = useRef(userId), opener = useRef<HTMLElement | null>(null), sheet = useRef<HTMLDivElement>(null), card = useRef<HTMLElement>(null);
  // Where focus was when the survey opened, so a dialog can give it back (Radix only returns focus to a trigger, and this one has none).
  useLayoutEffect(() => { opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null; }, []);
  const finished = useRef(false), mounted = useRef(true), heading = useRef<HTMLHeadingElement>(null), thanks = useRef<HTMLParagraphElement>(null), moved = useRef(false);
  // The one answer this card sends, frozen with its identity when the person sends it; whether a request for it is on the wire right now; whether it was ever tried.
  const frozen = useRef<{ row: FeedbackRow } | null>(null), live = useRef(false), attempted = useRef(false), doubt = useRef(false);
  const ids = useId();
  const titleId = `${ids}-title`;
  const title = context === 'onboarding_idle' && screen === 'reason' ? IDLE_TITLE : QUESTION;
  const sending = phase === 'sending', locked = phase !== 'idle';
  const samePerson = owner.current === userId;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const finish = (outcome: 'submitted' | 'dismissed') => { if (finished.current) return; finished.current = true; onFinishRef.current?.(outcome); };
  // A card belongs to the person it was opened for: when the signed-in account changes it closes, and nothing it holds is sent.
  useEffect(() => { if (!samePerson && !finished.current) { finished.current = true; onFinishRef.current?.('dismissed'); } }, [samePerson]);
  // Focus follows the person's own taps: after the first screen it moves to the new screen's heading or confirmation, never on first paint, and never away from a field they went to meanwhile.
  useEffect(() => {
    if (!moved.current && screen === 'reason') return;
    moved.current = true;
    const box = sheet.current ?? card.current;
    if (fieldHasFocus() && !box?.contains(document.activeElement)) return;
    sheet.current?.scrollTo?.(0, 0);   // a new screen starts at its top, whatever the long list before it was scrolled to
    (screen === 'thanks' ? thanks.current : heading.current)?.focus();
  }, [screen]);

  // The options appear on the person's own tap; focus then goes to the heading (never on first paint), unless they have gone to a field meanwhile.
  const firstReveal = useRef(true);
  useEffect(() => {
    if (firstReveal.current) { firstReveal.current = false; return; }
    if (revealed && !(fieldHasFocus() && !(sheet.current ?? card.current)?.contains(document.activeElement))) heading.current?.focus();
  }, [revealed]);

  /** Makes the one identity and the one payload of this answer, the moment the person sends it, and sends it. Called once: the answer is never rebuilt. */
  function sendAnswer(choice: FeedbackReason, extras: { band?: PriceBand | null; family?: JobFamily | null; contact?: boolean } = {}) {
    if (!samePerson || frozen.current) return;
    frozen.current = { row: buildFeedbackRow({ userId, context, step, outcome: 'submitted', reason: choice, priceBand: extras.band, jobFamily: extras.family, contactOk: extras.contact }, newSubmissionId()) };
    attempted.current = true;
    transmit();
  }
  /** Sends the frozen row, again exactly as it was if this is a retry. A second tap while a request is on the wire sends nothing. */
  function transmit() {
    const answer = frozen.current;
    if (!answer || live.current) return;
    live.current = true; setPhase('sending'); setRefusedAfterDoubt(false);
    void sendFeedbackRow(answer.row).then(result => {
      live.current = false;
      if (result === 'unconfirmed') doubt.current = true;
      if (result === 'stored') markSubmitted(userId, context);
      if (!mounted.current || finished.current) return;
      if (result === 'stored') { setPhase('idle'); setScreen('thanks'); return; }
      // A refusal proves only that this request was refused. If an earlier try of the answer could not be confirmed, it may have been stored: the doubt stays.
      const kept = result === 'rejected' && doubt.current;
      setRefusedAfterDoubt(kept); setPhase(kept ? 'unconfirmed' : result);
    });
  }
  /** Close, Esc, a tap outside, or Skip on the first screen: before any answer it is a dismissal; once an answer has been sent (or tried) it only closes. */
  function dismiss() {
    if (finished.current) return;
    if (!attempted.current && samePerson) { markDismissed(userId, context); void sendFeedback({ userId, context, step, outcome: 'dismissed' }); }
    finish('dismissed');
  }
  function choose(code: FeedbackReason) {
    setReason(code);
    if (followUpFor(code).kind === 'none') sendAnswer(code); else setScreen('follow');
  }
  /**
   * Skip on the second screen: the reason is sent alone, in the background, and the card closes at once; if an answer was already sent (or tried) it just closes, with no
   * further write. On the page, Skip before any send still sends the reason alone and stays for its thank-you; once an answer was tried it leaves the question.
   */
  function skipFollow() {
    if (finished.current || !reason) return;
    if (!attempted.current) { sendAnswer(reason); if (variant === 'page') return; }
    finish(phase === 'unconfirmed' || phase === 'rejected' ? 'dismissed' : 'submitted');
  }
  function closeRequested() { if (screen === 'thanks') finish('submitted'); else dismiss(); }

  if (!samePerson) return null;
  const follow = reason ? followUpFor(reason) : null;
  const heading_ = screen === 'reason' ? title : screen === 'follow' ? QUESTION : '';
  const chips = follow?.kind === 'chips' ? (follow.field === 'price_band'
    ? PRICE_BANDS.map(item => ({ code: item.code as string, label: item.label, on: band === item.code, toggle: () => setBand(value => value === item.code ? null : item.code) }))
    : JOB_FAMILIES.map(item => ({ code: item.code as string, label: item.label, on: family === item.code, toggle: () => setFamily(value => value === item.code ? null : item.code) }))) : [];
  const statusLine = <>
    {phase === 'sending' && <p className="ds-status" role="status">Sending…</p>}
    {phase === 'unconfirmed' && <p className="ds-error" role="alert">We couldn't confirm this was saved. {refusedAfterDoubt ? 'The last try was refused, so we still cannot tell whether the first one went through.' : 'It may have gone through.'} Try again sends the same answer.</p>}
    {phase === 'rejected' && <p className="ds-error" role="alert">That was not saved. It was refused, so nothing was stored. {variant === 'page' ? 'You can skip this.' : 'You can close this.'}</p>}
  </>;
  const content: ReactNode = <>
    {screen === 'reason' && !revealed && <div className="ds-actions ds-actions--first">
      <button type="button" className="ds-primary" onClick={() => setRevealed(true)}>Choose an answer</button>
      <button type="button" className="ds-secondary" onClick={dismiss}>{skipLabel}</button>
    </div>}
    {screen === 'reason' && revealed && <div role="group" aria-labelledby={titleId} className="ds-options">
      {statusLine}
      {phase === 'unconfirmed' && <div className="ds-actions ds-actions--first"><button type="button" className="ds-primary" onClick={transmit}>Try again</button></div>}
      {reasonOptions(context).map(option => <button key={option.code} type="button" className="ds-option" disabled={locked} aria-pressed={locked ? reason === option.code : undefined} onClick={() => choose(option.code)}>{option.label}</button>)}
      {(variant !== 'page' || locked) && <div className="ds-actions"><button type="button" className="ds-secondary" onClick={dismiss}>{skipLabel}</button></div>}
    </div>}
    {screen === 'follow' && reason && follow && <form className="ds-follow" onSubmit={event => { event.preventDefault(); if (!frozen.current) sendAnswer(reason, { band, family, contact }); else if (phase === 'unconfirmed') transmit(); }}>
      <p className="ds-picked">{reasonLabel(reason, context)}</p>
      {follow.kind === 'chips' && <fieldset className="ds-field ds-chips"><legend>{follow.prompt} <span className="ds-optional">(optional)</span></legend>
        <div>{chips.map(item => <button key={item.code} type="button" className="ds-chip" aria-pressed={item.on} disabled={locked} onClick={item.toggle}>{item.label}</button>)}</div>
      </fieldset>}
      <label className="ds-contact"><input type="checkbox" checked={contact} disabled={locked} onChange={event => setContact(event.target.checked)} /> <span>{CONTACT_LABEL}</span></label>
      {statusLine}
      <div className="ds-actions">
        {phase !== 'rejected' && <button type="submit" className="ds-primary">{phase === 'unconfirmed' ? 'Try again' : 'Send'}</button>}
        <button type="button" className="ds-secondary" onClick={skipFollow}>Skip</button>
      </div>
    </form>}
    {screen === 'thanks' && <div className="ds-thanks">
      <p ref={thanks} tabIndex={-1} role="status">{THANKS_TEXT}</p>
      {reason === 'no_cv_now' && <p><Link to={BUILD_CV_LINK_TO}>{BUILD_CV_LINK_LABEL}</Link></p>}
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
            <Dialog.Close className="ds-x" aria-label="Close"><X aria-hidden="true" size={18} /></Dialog.Close>
          </div>
          {content}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>;
  }
  return <section ref={card} data-analytics="off" className={`ds-card${variant === 'page' ? ' ds-card--page' : ''}`} aria-labelledby={titleId} onKeyDown={event => { if (event.key === 'Escape' && variant === 'inline') { event.stopPropagation(); closeRequested(); } }}>
    <div className="ds-head">
      {screen === 'thanks' ? <h2 id={titleId} className="ds-title">Thank you</h2> : <h2 id={titleId} ref={heading} tabIndex={-1} className="ds-title">{heading_}</h2>}
      {variant === 'inline' && <button type="button" className="ds-x" aria-label="Close" onClick={closeRequested}><X aria-hidden="true" size={18} /></button>}
    </div>
    {note && screen === 'reason' && <p className="ds-note">{note}</p>}
    {content}
  </section>;
}
