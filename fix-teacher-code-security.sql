-- ============================================================
--  SECURITY FIX — teacher access codes
--  Run this once in the Supabase SQL editor.
-- ============================================================
--
--  Two problems with the original setup-teacher-codes.sql:
--
--  1. The policy
--        CREATE POLICY "Users can read unused codes" ... FOR SELECT USING (is_used = false)
--     has no TO clause, so it also grants the `anon` role. Anyone with the
--     publishable key — which ships in supabase-client.js and is therefore public —
--     could list every unused code:
--        GET /rest/v1/teacher_access_codes?select=code&is_used=eq.false
--     then sign up and promote themselves to Teacher.
--
--  2. verify_teacher_code() does not check or set is_used, so a single code works
--     forever for an unlimited number of accounts, and each use reassigns
--     courses.instructor_id to the newest caller.
--
--  Nothing in the front end reads this table directly (teacher-verify.html only
--  calls the RPC), so revoking client read access breaks nothing.

-- 1. Remove the anonymous read path. Admins keep full access through
--    "Admin full access on teacher_access_codes", which stays in place.
DROP POLICY IF EXISTS "Users can read unused codes" ON public.teacher_access_codes;

-- 2. Make redemption single-use and record who used it.
CREATE OR REPLACE FUNCTION public.verify_teacher_code(entered_code TEXT)
RETURNS BOOLEAN AS $$
DECLARE
  code_record RECORD;
  uid UUID;
BEGIN
  uid := auth.uid();
  IF uid IS NULL THEN
    RAISE EXCEPTION 'You must be logged in to verify a code.';
  END IF;

  -- Claim the code atomically so two people cannot redeem it at once.
  UPDATE public.teacher_access_codes
     SET is_used = true,
         used_by = uid,
         used_at = now()
   WHERE code = entered_code
     AND is_used = false
  RETURNING * INTO code_record;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid or already-used security code.';
  END IF;

  UPDATE public.profiles SET role = 'Teacher' WHERE id = uid;

  -- Only claim the course if it has no instructor yet, so redeeming a code can
  -- never take a course away from the teacher already assigned to it.
  UPDATE public.courses
     SET instructor_id = uid
   WHERE id = code_record.course_id
     AND instructor_id IS NULL;

  RETURN true;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 3. The codes below were exposed publicly and must be treated as compromised.
--    Retire them, then generate fresh ones from the admin panel.
UPDATE public.teacher_access_codes
   SET is_used = true, used_at = now()
 WHERE is_used = false;

SELECT 'Teacher code security fix applied. Generate new codes from the admin panel.' AS status;
