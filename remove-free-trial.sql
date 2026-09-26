-- ================================================================
-- REMOVE FREE TRIAL FEATURE
-- Run once in the Supabase SQL Editor of the Athenaeum project
-- (hgbaqaofrkljmrvcaisp). Safe to re-run.
--
-- After this:
--   * every non-paid account is plan_type = 'free' (no expiry)
--   * the free_trial_requests table is gone
--   * trial_start / trial_end columns are gone
-- ================================================================

BEGIN;

-- 1. Profiles: trial -> free, and new accounts default to free
UPDATE public.profiles SET plan_type = 'free' WHERE plan_type = 'trial';
ALTER TABLE public.profiles ALTER COLUMN plan_type SET DEFAULT 'free';

-- The signup trigger (handle_new_user) may still insert 'trial' explicitly.
-- Normalise it here so no account can land on a trial plan again.
CREATE OR REPLACE FUNCTION public.normalize_plan_type()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.plan_type IS NULL OR NEW.plan_type = 'trial' THEN
    NEW.plan_type := 'free';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_normalize_plan_type ON public.profiles;
CREATE TRIGGER profiles_normalize_plan_type
  BEFORE INSERT OR UPDATE OF plan_type ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.normalize_plan_type();

-- 2. Drop the trial expiry columns
ALTER TABLE public.profiles DROP COLUMN IF EXISTS trial_start;
ALTER TABLE public.profiles DROP COLUMN IF EXISTS trial_end;

-- 3. Enrollments: legacy 'trial' status -> 'free' (no longer grants access)
UPDATE public.enrollments SET payment_status = 'free' WHERE payment_status = 'trial';

-- 4. Announcements: 'trial' audience becomes 'free' (all non-paid students)
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.announcements'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%target%'
  LOOP
    EXECUTE format('ALTER TABLE public.announcements DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
UPDATE public.announcements SET target = 'free' WHERE target = 'trial';
ALTER TABLE public.announcements ADD CONSTRAINT announcements_target_check
  CHECK (target IN ('all', 'paid', 'free', 'parents', 'teachers'));

-- 5. Free trial booking requests
DROP TABLE IF EXISTS public.free_trial_requests CASCADE;

COMMIT;

SELECT plan_type, count(*) FROM public.profiles GROUP BY plan_type;
