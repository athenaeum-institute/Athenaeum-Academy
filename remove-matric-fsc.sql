-- ================================================================
-- REMOVE MATRIC AND FSC (INTER) COURSES
-- Run once in the Supabase SQL Editor (project hgbaqaofrkljmrvcaisp).
-- Safe to re-run. One transaction: if anything fails, nothing changes.
--
-- Deletes the 14 courses in the 'matric' and 'inter' categories
-- (none of them has enrollments, classes, exams or materials), plus the
-- 2 cart items and 3 teacher access codes that point at them.
-- ================================================================

BEGIN;

-- Rows that reference these courses
DELETE FROM public.cart_items
 WHERE course_id IN (SELECT id FROM public.courses WHERE lower(category) IN ('matric', 'inter'));

DELETE FROM public.teacher_access_codes
 WHERE course_id IN (SELECT id FROM public.courses WHERE lower(category) IN ('matric', 'inter'));

-- Course content, in case any was added since the check
DELETE FROM public.lessons
 WHERE module_id IN (SELECT m.id FROM public.modules m JOIN public.courses c ON c.id = m.course_id
                      WHERE lower(c.category) IN ('matric', 'inter'));
DELETE FROM public.modules
 WHERE course_id IN (SELECT id FROM public.courses WHERE lower(category) IN ('matric', 'inter'));
DELETE FROM public.course_materials
 WHERE course_id IN (SELECT id FROM public.courses WHERE lower(category) IN ('matric', 'inter'));
DELETE FROM public.announcements
 WHERE course_id IN (SELECT id FROM public.courses WHERE lower(category) IN ('matric', 'inter'));

-- The courses themselves
DELETE FROM public.courses WHERE lower(category) IN ('matric', 'inter');

-- Stop the categories coming back by accident
ALTER TABLE public.courses DROP CONSTRAINT IF EXISTS courses_no_matric_inter_check;
ALTER TABLE public.courses ADD CONSTRAINT courses_no_matric_inter_check
  CHECK (lower(coalesce(category, '')) NOT IN ('matric', 'inter'));

COMMIT;

SELECT category, count(*) FROM public.courses GROUP BY category ORDER BY category;
