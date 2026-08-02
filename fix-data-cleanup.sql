-- ============================================================
--  Data cleanup — run once in the Supabase SQL editor
-- ============================================================

-- 1. Legacy enrollments carry payment_status = 'trial', a value nothing in the
--    front end recognises, so those students saw zero courses and zero live
--    classes. 'free' is what the code writes for a trial enrolment.
--
--    The code now also tolerates 'trial' defensively, but normalising the data
--    keeps a single meaning per value.
--
--    Affected at time of writing (both belong to student
--    64a413ba-dcff-419f-b208-ade1085f3c08):
--      1fc70943-12fd-4df4-9313-b946a6455d4a
--      b88bef53-d2b8-448d-8a5e-aeb146ef8bba
UPDATE public.enrollments
   SET payment_status = 'free'
 WHERE payment_status = 'trial';

-- 2. Lock the column down so no fourth spelling appears later.
ALTER TABLE public.enrollments
  DROP CONSTRAINT IF EXISTS enrollments_payment_status_check;

ALTER TABLE public.enrollments
  ADD CONSTRAINT enrollments_payment_status_check
  CHECK (payment_status IN ('free', 'paid', 'pending'));

-- Note on profiles.role: it is stored with inconsistent casing ('Teacher',
-- 'teacher', 'Student', 'student'). This script deliberately does NOT normalise
-- it, because the front end compares against both spellings — auth-state.js used
-- 'Admin'/'Teacher'/'Parent' while community.html and security.js used
-- 'admin'/'student'/'teacher'. Picking either casing would have broken the other
-- half, so the comparisons were made case-insensitive in code instead.

SELECT 'Data cleanup complete.' AS status;
