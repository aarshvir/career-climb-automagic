-- Drop-off questionnaire answers (design of 6 Dec 2026, corrected after review). One additive table. No existing table, grant or function changes.
-- Fixed choices only: this release stores no free text. Signed-in people may INSERT their own rows and nothing else: no select, update or delete for users
-- (reads are by the service role or SQL only). A dismissal is a row (outcome = 'dismissed') so a response rate exists without a new analytics event kind.
BEGIN;

CREATE TABLE public.jobvance_feedback_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The person who answered. The browser names them in the row (the account it checked when they pressed Send) and the table accepts the row only when the request is
  -- signed by that same account (the insert policy and the trigger below). The default is the signer, for a client that does not name anyone.
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Made once in the browser when a person sends an answer (or dismisses) and sent unchanged by every retry. The insert trigger below answers an exact repeat
  -- from the same person without inserting a second row, and refuses any other use of the same id; the unique constraint is only the backstop.
  submission_id uuid NOT NULL,
  context text NOT NULL CHECK (context IN ('onboarding_leave','onboarding_idle','onboarding_return','loop_no_matches','pricing_leave','cv_check_limit','manual')),
  -- An onboarding step key or a page path, never a query string or fragment.
  step text CHECK (step IS NULL OR (char_length(step) BETWEEN 1 AND 120 AND step !~ '[?#[:space:]]')),
  outcome text NOT NULL CHECK (outcome IN ('submitted','dismissed')),
  reason text CHECK (reason IS NULL OR reason IN ('no_fit_jobs','too_long','no_cv_now','unclear','trust','price','not_looking','broken','other')),
  price_band text CHECK (price_band IS NULL OR price_band IN ('free','up_to_5','once_9_19','monthly_29_plus')),
  job_family text CHECK (job_family IS NULL OR job_family IN ('tech','sales_marketing','finance','hospitality_retail','healthcare','engineering_construction','admin_hr','other_family')),
  contact_ok boolean NOT NULL DEFAULT false,
  app_version text CHECK (app_version IS NULL OR char_length(app_version) BETWEEN 1 AND 40),
  -- The existing first-party analytics session id, so an answer can be joined to the visit's source tags.
  session_id text CHECK (session_id IS NULL OR char_length(session_id) BETWEEN 1 AND 64),
  CONSTRAINT jobvance_feedback_submission_id_key UNIQUE (submission_id),
  -- A dismissal carries no answer at all and never a contact choice.
  CONSTRAINT jobvance_feedback_dismissed_is_blank CHECK (outcome <> 'dismissed' OR (reason IS NULL AND price_band IS NULL AND job_family IS NULL AND contact_ok = false)),
  CONSTRAINT jobvance_feedback_submitted_has_reason CHECK (outcome <> 'submitted' OR reason IS NOT NULL),
  -- The follow-up chips belong to the one reason that asks for them.
  CONSTRAINT jobvance_feedback_price_band_needs_price CHECK (price_band IS NULL OR coalesce(reason, '') = 'price'),
  CONSTRAINT jobvance_feedback_job_family_needs_no_fit CHECK (job_family IS NULL OR coalesce(reason, '') = 'no_fit_jobs')
);

CREATE INDEX jobvance_feedback_created_idx ON public.jobvance_feedback_responses (created_at);
CREATE INDEX jobvance_feedback_context_reason_idx ON public.jobvance_feedback_responses (context, reason);
-- Serves the per-person daily limit below.
CREATE INDEX jobvance_feedback_user_created_idx ON public.jobvance_feedback_responses (user_id, created_at DESC);

ALTER TABLE public.jobvance_feedback_responses ENABLE ROW LEVEL SECURITY;
CREATE POLICY jobvance_feedback_owner_insert ON public.jobvance_feedback_responses FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

REVOKE ALL ON public.jobvance_feedback_responses FROM PUBLIC, anon, authenticated;
-- Column-level grant: id and created_at are always server-set. user_id may be named, but only as the signer's own id (policy and trigger).
GRANT INSERT (user_id, submission_id, context, step, outcome, reason, price_band, job_family, contact_ok, app_version, session_id) ON public.jobvance_feedback_responses TO authenticated;

-- Before every insert (a definer function, because the people themselves cannot read the table):
--  0. Signer. The row's user_id must be the account the request is signed by (auth.uid()), otherwise FEEDBACK_SIGNER_MISMATCH (42501) and nothing is stored under either
--     account. This is also checked by the insert policy, but a replay below returns without inserting, so it never reaches the policy: without this check an exact retry
--     signed by another account would be acknowledged as stored. It runs before anything else, so a changed session is refused whether the answer is new or already stored.
-- Then, under two advisory locks (the person, then the submission id, so two concurrent inserts see each other):
--  1. Replay. If a row with this submission_id exists: from the same person with the same context, step, outcome, reason, price_band, job_family and contact_ok, the
--     insert is an exact retry of an answer that is already stored, and is skipped (RETURN NULL: no error, nothing inserted, the client counts it as stored). Anything
--     else, another person's id or any different field, raises FEEDBACK_SUBMISSION_CONFLICT. This runs before the limit, so an exact retry of the tenth answer succeeds.
--  2. Limit. At most 10 new rows per person in any rolling 24 hours, whatever the browser sends.
CREATE FUNCTION public.jobvance_feedback_rate_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  existing public.jobvance_feedback_responses%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL OR NEW.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'FEEDBACK_SIGNER_MISMATCH' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.submission_id::text, 1));
  SELECT * INTO existing FROM public.jobvance_feedback_responses r WHERE r.submission_id = NEW.submission_id;
  IF FOUND THEN
    IF existing.user_id = NEW.user_id
       AND existing.context = NEW.context
       AND existing.step IS NOT DISTINCT FROM NEW.step
       AND existing.outcome = NEW.outcome
       AND existing.reason IS NOT DISTINCT FROM NEW.reason
       AND existing.price_band IS NOT DISTINCT FROM NEW.price_band
       AND existing.job_family IS NOT DISTINCT FROM NEW.job_family
       AND existing.contact_ok = NEW.contact_ok THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'FEEDBACK_SUBMISSION_CONFLICT';
  END IF;
  IF (SELECT count(*) FROM public.jobvance_feedback_responses r WHERE r.user_id = NEW.user_id AND r.created_at > now() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'FEEDBACK_RATE_LIMIT';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.jobvance_feedback_rate_limit() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER jobvance_feedback_rate_limit BEFORE INSERT ON public.jobvance_feedback_responses
  FOR EACH ROW EXECUTE FUNCTION public.jobvance_feedback_rate_limit();

COMMENT ON TABLE public.jobvance_feedback_responses IS 'Optional drop-off questionnaire answers and dismissals. Fixed choices only, no free text. Insert-only for signed-in people. Stored with the account and deleted with it (ON DELETE CASCADE). A row is accepted only from a request signed by the account it names; an exact retry of a stored answer is skipped by the insert trigger; any other reuse of a submission_id is refused.';

COMMIT;
