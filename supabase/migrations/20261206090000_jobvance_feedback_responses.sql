-- Drop-off questionnaire answers (design of 6 Dec 2026). One additive table. No existing table, grant or function changes.
-- Signed-in people may INSERT their own rows and nothing else: no select, update or delete for users (reads are by the service role or SQL only).
-- A dismissal is a row (outcome = 'dismissed'), so a response rate exists without any new analytics event kind.
BEGIN;

CREATE TABLE public.jobvance_feedback_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  context text NOT NULL CHECK (context IN ('onboarding_leave','onboarding_idle','onboarding_return','loop_no_matches','pricing_leave','cv_check_limit','manual')),
  -- An onboarding step key or a page path, never a query string or fragment.
  step text CHECK (step IS NULL OR (char_length(step) BETWEEN 1 AND 120 AND step !~ '[?#[:space:]]')),
  outcome text NOT NULL CHECK (outcome IN ('submitted','dismissed')),
  reason text CHECK (reason IS NULL OR reason IN ('no_fit_jobs','too_long','no_cv_now','unclear','trust','price','not_looking','broken','other')),
  price_band text CHECK (price_band IS NULL OR price_band IN ('free','up_to_5','once_9_19','monthly_29_plus')),
  detail text CHECK (detail IS NULL OR (detail = btrim(detail) AND char_length(detail) BETWEEN 1 AND 300)),
  contact_ok boolean NOT NULL DEFAULT false,
  app_version text CHECK (app_version IS NULL OR char_length(app_version) BETWEEN 1 AND 40),
  -- The existing first-party analytics session id, so an answer can be joined to the visit's source tags.
  session_id text CHECK (session_id IS NULL OR char_length(session_id) BETWEEN 1 AND 64),
  CONSTRAINT jobvance_feedback_reason_when_submitted CHECK (outcome <> 'submitted' OR reason IS NOT NULL)
);

CREATE INDEX jobvance_feedback_created_idx ON public.jobvance_feedback_responses (created_at);
CREATE INDEX jobvance_feedback_context_reason_idx ON public.jobvance_feedback_responses (context, reason);
-- Serves the per-person daily limit below.
CREATE INDEX jobvance_feedback_user_created_idx ON public.jobvance_feedback_responses (user_id, created_at DESC);

ALTER TABLE public.jobvance_feedback_responses ENABLE ROW LEVEL SECURITY;
CREATE POLICY jobvance_feedback_owner_insert ON public.jobvance_feedback_responses FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

REVOKE ALL ON public.jobvance_feedback_responses FROM PUBLIC, anon, authenticated;
-- Column-level grant: id, created_at and user_id are always server-set (user_id defaults to the caller).
GRANT INSERT (context, step, outcome, reason, price_band, detail, contact_ok, app_version, session_id) ON public.jobvance_feedback_responses TO authenticated;

-- At most 10 rows per person in any rolling 24 hours, whatever the browser sends. The person's rows are counted by a definer function because
-- the people themselves cannot read the table; the advisory lock makes two concurrent inserts count each other.
CREATE FUNCTION public.jobvance_feedback_rate_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text, 0));
  IF (SELECT count(*) FROM public.jobvance_feedback_responses r WHERE r.user_id = NEW.user_id AND r.created_at > now() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'FEEDBACK_RATE_LIMIT';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.jobvance_feedback_rate_limit() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER jobvance_feedback_rate_limit BEFORE INSERT ON public.jobvance_feedback_responses
  FOR EACH ROW EXECUTE FUNCTION public.jobvance_feedback_rate_limit();

COMMENT ON TABLE public.jobvance_feedback_responses IS 'Optional drop-off questionnaire answers and dismissals. Insert-only for signed-in people; free text is optional, at most 300 characters, and is to be cleared after 180 days (retention to be confirmed by the owner).';

COMMIT;
