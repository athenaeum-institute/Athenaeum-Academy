-- ============================================================
--  Remove all teacher accounts — keep every course
--  Run once in the Supabase SQL editor.
-- ============================================================
--
--  Deletes the teacher accounts so teacher onboarding can start fresh, while
--  leaving all 11 of their courses in place and published.
--
--  Order matters: courses.instructor_id is cleared FIRST. If that foreign key is
--  ON DELETE CASCADE, deleting the accounts while it still points at them would
--  take the courses with it — and the 9 enrollments hanging off those courses,
--  3 of which are paid. Releasing the reference first makes the delete safe
--  regardless of how the constraint is defined.
--
--  Verified before writing this: courses.instructor_id is the ONLY column in the
--  database referencing these 5 users. enrollments, cart_items, ai_usage,
--  notifications, community_posts, post_comments, post_likes, user_progress,
--  exam_results, free_trial_requests, teacher_access_codes, parent_child_links
--  and profiles.parent_id all hold zero rows for them.
--
--  Accounts removed (role = 'Teacher' at time of writing):
--    ahsan ali          ahsanalikhan00069@gmail.com    1 course
--    sadia khan         sadia.khanpisces@gmail.com     2 courses
--    Myna Real M        pakistanimm@gmail.com          4 courses
--    Kashman Safdar     kashmansafdar.adv@gmail.com    1 course
--    Abdullah Khan      theabdullahkhan2005@gmail.com  3 courses
--
--  The master admin is matched by role = 'Admin' and is therefore untouched.
--  THIS IS NOT REVERSIBLE. The people above will need to sign up again and
--  redeem a new access code.

BEGIN;

-- ── Capture the exact target set once ────────────────────────
--  Every later step reads from this, so nothing can drift between statements.
CREATE TEMP TABLE doomed_teachers ON COMMIT DROP AS
SELECT p.id
  FROM public.profiles p
 WHERE TRIM(LOWER(p.role)) = 'teacher';

-- Record the counts we must not change.
CREATE TEMP TABLE before_counts ON COMMIT DROP AS
SELECT (SELECT count(*) FROM public.courses)     AS courses,
       (SELECT count(*) FROM public.enrollments) AS enrollments;

-- ── 1. Release the courses ───────────────────────────────────
UPDATE public.courses
   SET instructor_id = NULL
 WHERE instructor_id IN (SELECT id FROM doomed_teachers);

-- ── 2. Remove the profile rows ───────────────────────────────
DELETE FROM public.profiles
 WHERE id IN (SELECT id FROM doomed_teachers);

-- ── 3. Remove the auth accounts ──────────────────────────────
DELETE FROM auth.users
 WHERE id IN (SELECT id FROM doomed_teachers);

-- ── 4. Abort if anything else was destroyed ──────────────────
--  If a cascade removed a course or an enrollment despite the above, this rolls
--  the whole transaction back rather than leaving you with missing paid students.
DO $$
DECLARE
  c_before int; e_before int; c_after int; e_after int;
BEGIN
  SELECT courses, enrollments INTO c_before, e_before FROM before_counts;
  SELECT count(*) INTO c_after FROM public.courses;
  SELECT count(*) INTO e_after FROM public.enrollments;

  IF c_after <> c_before THEN
    RAISE EXCEPTION 'Aborted: course count changed from % to %. Nothing was deleted.', c_before, c_after;
  END IF;

  IF e_after <> e_before THEN
    RAISE EXCEPTION 'Aborted: enrollment count changed from % to %. Nothing was deleted.', e_before, e_after;
  END IF;
END $$;

COMMIT;


-- ── 5. Verify ────────────────────────────────────────────────
--  Expect: teachers 0, courses 26, enrollments 9, paid_enrollments 3,
--          unassigned_courses 26.
SELECT
  (SELECT count(*) FROM public.profiles WHERE TRIM(LOWER(role)) = 'teacher')       AS teachers,
  (SELECT count(*) FROM public.courses)                                            AS courses,
  (SELECT count(*) FROM public.enrollments)                                        AS enrollments,
  (SELECT count(*) FROM public.enrollments WHERE payment_status = 'paid')           AS paid_enrollments,
  (SELECT count(*) FROM public.courses WHERE instructor_id IS NULL)                 AS unassigned_courses,
  (SELECT count(*) FROM public.profiles WHERE TRIM(LOWER(role)) = 'admin')          AS admins;
