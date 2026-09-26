-- ================================================================
-- PAID-ONLY, ONE-MONTH COURSE ACCESS (Udemy-style)
-- Run once in the Supabase SQL Editor of the Athenaeum project
-- (hgbaqaofrkljmrvcaisp). Safe to re-run.
--
-- Model after this:
--   * an enrollment is either 'pending' (payment awaiting review) or 'paid'
--   * a paid enrollment gives access to that course for one month
--   * access = payment_status = 'paid' AND expires_at > now()
--   * buying the course again after it expires starts a new month
--   * there is no free plan and no account-wide plan any more
-- ================================================================

BEGIN;

-- 1. Remove free enrollments
DELETE FROM public.enrollments WHERE payment_status IN ('free', 'trial');
-- 'active' was only ever an alias of paid
UPDATE public.enrollments SET payment_status = 'paid' WHERE payment_status = 'active';

-- 2. Only two statuses remain
DO $fn$
BEGIN
  EXECUTE coalesce(
    (SELECT string_agg(format('ALTER TABLE public.enrollments DROP CONSTRAINT %I', conname), '; ')
       FROM pg_constraint
      WHERE conrelid = 'public.enrollments'::regclass AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%payment_status%'),
    'SELECT 1');
END
$fn$;
ALTER TABLE public.enrollments ALTER COLUMN payment_status SET DEFAULT 'pending';
ALTER TABLE public.enrollments ADD CONSTRAINT enrollments_payment_status_check
  CHECK (payment_status IN ('pending', 'paid'));

-- 3. Access window
ALTER TABLE public.enrollments ADD COLUMN IF NOT EXISTS paid_at    TIMESTAMPTZ;
ALTER TABLE public.enrollments ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Existing paid students get a full month starting today.
UPDATE public.enrollments
   SET paid_at = now(), expires_at = now() + interval '1 month'
 WHERE payment_status = 'paid' AND expires_at IS NULL;

-- 4. Stamp the window whenever an enrollment becomes paid.
--    Covers every path: checkout, site admin approval, admin portal approval.
--    A new month starts when the row turns paid, or when an expired
--    enrollment is paid for again. Otherwise the window cannot be changed
--    except by the service role (admin portal) or an admin.
--
--    SECURITY: only an admin (site admin panel) or the service role (admin
--    portal) may mark an enrollment paid. Students can create or update their
--    own enrollment only as 'pending' (JazzCash/Easypaisa/bank + transaction
--    ID), so nobody can grant themselves access from the browser console.
-- True for the admin portal (service role) or a signed-in Admin profile.
CREATE OR REPLACE FUNCTION public.enrollment_writer_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT coalesce(auth.role(), '') = 'service_role'
      OR EXISTS (
           SELECT 1 FROM public.profiles
           WHERE id = auth.uid() AND lower(trim(role)) = 'admin'
         );
$fn$;

CREATE OR REPLACE FUNCTION public.set_enrollment_expiry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  -- A new paid window is needed when the row becomes paid, or an expired
  -- paid row is paid again.
  IF NEW.payment_status = 'paid' AND (
       TG_OP = 'INSERT'
       OR OLD.payment_status IS DISTINCT FROM 'paid'
       OR OLD.expires_at IS NULL
       OR OLD.expires_at <= now()
     ) THEN
    -- Students cannot approve their own payment.
    IF NOT public.enrollment_writer_is_admin() THEN
      RAISE EXCEPTION 'Only an admin can approve a payment'
        USING ERRCODE = '42501';
    END IF;
    -- An admin may set a custom end date; otherwise one month from now.
    IF NEW.expires_at IS NULL
       OR (TG_OP = 'UPDATE' AND NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at) THEN
      NEW.paid_at    := now();
      NEW.expires_at := now() + interval '1 month';
    END IF;
  ELSIF TG_OP = 'UPDATE' AND NOT public.enrollment_writer_is_admin() THEN
    -- Students cannot move their own access window.
    NEW.paid_at    := OLD.paid_at;
    NEW.expires_at := OLD.expires_at;
  END IF;

  IF NEW.payment_status = 'pending' AND TG_OP = 'INSERT' THEN
    NEW.paid_at    := NULL;
    NEW.expires_at := NULL;
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS enrollments_set_expiry ON public.enrollments;
CREATE TRIGGER enrollments_set_expiry
  BEFORE INSERT OR UPDATE ON public.enrollments
  FOR EACH ROW EXECUTE FUNCTION public.set_enrollment_expiry();

CREATE INDEX IF NOT EXISTS enrollments_student_expiry_idx
  ON public.enrollments (student_id, expires_at);

-- 5. profiles.plan_type is no longer read by the site or the portal —
--    access is per course. The column is left in place because the signup
--    trigger (handle_new_user) still writes it; dropping it would break signup.

-- 6. Announcement audiences: 'paid' now means students with an active course
UPDATE public.announcements SET target = 'paid' WHERE target = 'free';
ALTER TABLE public.announcements DROP CONSTRAINT IF EXISTS announcements_target_check;
ALTER TABLE public.announcements ADD CONSTRAINT announcements_target_check
  CHECK (target IN ('all', 'paid', 'parents', 'teachers'));

COMMIT;

SELECT payment_status, count(*), min(expires_at), max(expires_at)
  FROM public.enrollments GROUP BY payment_status;
