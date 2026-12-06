-- Drop-off questionnaire answers (design of 6 Dec 2026, corrected after review). One additive table. No existing table, grant or function changes.
-- Fixed choices only: this release stores no free text. Signed-in people may INSERT their own rows and nothing else: no select, update or delete for users
-- (reads are by the service role or SQL only). A dismissal is a row (outcome = 'dismissed') so a response rate exists without a new analytics event kind.
BEGIN;

CREATE TABLE public.jobvance_feedback_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Made once in the browser for each deliberate answer or dismissal and reused by a retry, so a slow first write followed by a retry stores one row.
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
-- Column-level grant: id, created_at and user_id are always server-set (user_id defaults to the caller).
GRANT INSERT (submission_id, context, step, outcome, reason, price_band, job_family, contact_ok, app_version, session_id) ON public.jobvance_feedback_responses TO authenticated;

-- At most 10 rows per person in any rolling 24 hours, whatever the browser sends. The person's rows are counted by a definer function because
-- the people themselves cannot read the table; the advisory lock makes two concurrent inserts count each other.
CREATE FUNCTION public.jobvance_feedback_rate_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 0));
  -- A retry of an answer that is already stored is not a new row: the unique index answers it (23505), also for someone at the daily limit.
  IF EXISTS (SELECT 1 FROM public.jobvance_feedback_responses r WHERE r.submission_id = NEW.submission_id) THEN RETURN NEW; END IF;
  IF (SELECT count(*) FROM public.jobvance_feedback_responses r WHERE r.user_id = NEW.user_id AND r.created_at > now() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'FEEDBACK_RATE_LIMIT';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.jobvance_feedback_rate_limit() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER jobvance_feedback_rate_limit BEFORE INSERT ON public.jobvance_feedback_responses
  FOR EACH ROW EXECUTE FUNCTION public.jobvance_feedback_rate_limit();

COMMENT ON TABLE public.jobvance_feedback_responses IS 'Optional drop-off questionnaire answers and dismissals. Fixed choices only, no free text. Insert-only for signed-in people. Stored with the account and deleted with it (ON DELETE CASCADE).';

COMMIT;
