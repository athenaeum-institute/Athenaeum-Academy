-- ================================================================
-- SECURITY HARDENING
-- Run once in the Supabase SQL Editor (project hgbaqaofrkljmrvcaisp).
-- Safe to re-run. Everything runs in one transaction: if any statement
-- fails, nothing is changed.
-- ================================================================

BEGIN;

-- ----------------------------------------------------------------
-- 1. ADMIN / TEACHER CHECKS: trust only the profiles table.
--    user_metadata is editable by the user (auth.updateUser), so the old
--    checks let anyone become admin.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND lower(trim(role)) = 'admin'
  );
$fn$;

CREATE OR REPLACE FUNCTION public.is_teacher()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND lower(trim(role)) = 'teacher'
  );
$fn$;

-- ----------------------------------------------------------------
-- 2. PROFILES: users cannot change their own role or status.
--    Allowed exceptions: admins, trusted server functions (they run as the
--    table owner, e.g. verify_teacher_code), the admin portal (service role),
--    and a brand-new account choosing student <-> parent at sign-up.
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_profile_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $fn$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR public.is_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    IF NOT (
      coalesce(lower(trim(OLD.role)), 'student') IN ('student', 'parent')
      AND lower(trim(NEW.role)) IN ('student', 'parent')
      AND OLD.created_at > now() - interval '1 day'
    ) THEN
      NEW.role := OLD.role;
    END IF;
  END IF;

  NEW.status := OLD.status;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_protect_profile_fields ON public.profiles;
CREATE TRIGGER trg_protect_profile_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_fields();

-- Sign-up can only create students or parents. Teachers need an access code,
-- admin is assigned by the master-admin trigger or an existing admin.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  INSERT INTO public.profiles (id, full_name, role, plan_type)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(COALESCE(NEW.email, ''), '@', 1)),
    CASE WHEN lower(COALESCE(NEW.raw_user_meta_data->>'role', '')) = 'parent'
         THEN 'parent' ELSE 'student' END,
    'free'
  );
  RETURN NEW;
END;
$fn$;

-- ----------------------------------------------------------------
-- 3. UNSAFE FUNCTIONS
-- ----------------------------------------------------------------
-- No admin check at all.
DROP FUNCTION IF EXISTS public.admin_update_plan(uuid, text);
-- Trusted a caller-supplied "caller_id" instead of auth.uid().
DROP FUNCTION IF EXISTS public.admin_delete_live_class(uuid, uuid);
-- Let any user add any amount of XP. Exams now award XP server-side.
DROP FUNCTION IF EXISTS public.add_student_xp(integer);

-- Still referenced the dropped free_trial_requests table, so every delete failed.
CREATE OR REPLACE FUNCTION public.admin_hard_delete_user(target_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Access denied. Admin only.';
  END IF;
  UPDATE public.teacher_access_codes SET used_by = NULL WHERE used_by = target_user_id;
  UPDATE public.live_classes SET teacher_id = NULL WHERE teacher_id = target_user_id;
  UPDATE public.course_materials SET teacher_id = NULL WHERE teacher_id = target_user_id;
  DELETE FROM auth.users WHERE id = target_user_id;
END;
$fn$;

-- ----------------------------------------------------------------
-- 4. ENROLLMENTS: a paid enrollment cannot be moved to another course
--    or student (pay for a cheap course, switch to an expensive one).
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_enrollment_expiry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.student_id IS DISTINCT FROM OLD.student_id OR NEW.course_id IS DISTINCT FROM OLD.course_id)
     AND NOT public.enrollment_writer_is_admin() THEN
    RAISE EXCEPTION 'An enrollment cannot be moved to another course or student'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.payment_status = 'paid' AND (
       TG_OP = 'INSERT'
       OR OLD.payment_status IS DISTINCT FROM 'paid'
       OR OLD.expires_at IS NULL
       OR OLD.expires_at <= now()
     ) THEN
    IF NOT public.enrollment_writer_is_admin() THEN
      RAISE EXCEPTION 'Only an admin can approve a payment'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.expires_at IS NULL
       OR (TG_OP = 'UPDATE' AND NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at) THEN
      NEW.paid_at    := now();
      NEW.expires_at := now() + interval '1 month';
    END IF;
  ELSIF TG_OP = 'UPDATE' AND NOT public.enrollment_writer_is_admin() THEN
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

-- Three overlapping student UPDATE policies -> one.
DROP POLICY IF EXISTS "Students can update own enrollments" ON public.enrollments;
DROP POLICY IF EXISTS "Students can update their own enrollments" ON public.enrollments;
DROP POLICY IF EXISTS "Students update own enrollments" ON public.enrollments;
CREATE POLICY "Students update own enrollments" ON public.enrollments
  FOR UPDATE TO authenticated
  USING (auth.uid() = student_id OR public.is_admin())
  WITH CHECK (auth.uid() = student_id OR public.is_admin());

-- Reusable: does the caller have an active (paid, unexpired) enrollment?
CREATE OR REPLACE FUNCTION public.has_active_enrollment(p_course_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.enrollments
    WHERE student_id = auth.uid()
      AND payment_status = 'paid'
      AND expires_at > now()
      AND (p_course_id IS NULL OR course_id = p_course_id)
  );
$fn$;

-- ----------------------------------------------------------------
-- 5. LIVE CLASSES: meeting links only for paying students, the course's
--    teacher and admins. Only teachers of the course can create classes.
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS "Admins can do everything" ON public.live_classes;
DROP POLICY IF EXISTS "Admins manage all classes" ON public.live_classes;
DROP POLICY IF EXISTS "Anyone can read live classes" ON public.live_classes;
DROP POLICY IF EXISTS "Authenticated users can insert" ON public.live_classes;
DROP POLICY IF EXISTS "Students see enrolled course classes" ON public.live_classes;
DROP POLICY IF EXISTS "Students see their enrolled course classes" ON public.live_classes;
DROP POLICY IF EXISTS "Teachers can manage own classes" ON public.live_classes;
DROP POLICY IF EXISTS "Teachers manage own classes" ON public.live_classes;
DROP POLICY IF EXISTS "Teachers manage their classes" ON public.live_classes;
DROP POLICY IF EXISTS "live_classes_read" ON public.live_classes;
DROP POLICY IF EXISTS "live_classes_admin" ON public.live_classes;
DROP POLICY IF EXISTS "live_classes_teacher_insert" ON public.live_classes;
DROP POLICY IF EXISTS "live_classes_teacher_update" ON public.live_classes;
DROP POLICY IF EXISTS "live_classes_teacher_delete" ON public.live_classes;

CREATE POLICY "live_classes_read" ON public.live_classes
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR teacher_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.courses c WHERE c.id = live_classes.course_id AND c.instructor_id = auth.uid())
    OR public.has_active_enrollment(live_classes.course_id) AND live_classes.course_id IS NOT NULL
  );

CREATE POLICY "live_classes_admin" ON public.live_classes
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "live_classes_teacher_insert" ON public.live_classes
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_teacher() AND teacher_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.courses c WHERE c.id = live_classes.course_id AND c.instructor_id = auth.uid())
  );

CREATE POLICY "live_classes_teacher_update" ON public.live_classes
  FOR UPDATE TO authenticated
  USING (public.is_teacher() AND teacher_id = auth.uid())
  WITH CHECK (
    public.is_teacher() AND teacher_id = auth.uid()
    AND EXISTS (SELECT 1 FROM public.courses c WHERE c.id = live_classes.course_id AND c.instructor_id = auth.uid())
  );

CREATE POLICY "live_classes_teacher_delete" ON public.live_classes
  FOR DELETE TO authenticated
  USING (public.is_teacher() AND teacher_id = auth.uid());

-- Class notifications go only to students who currently have access.
CREATE OR REPLACE FUNCTION public.notify_students_on_live_class()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  INSERT INTO public.notifications (user_id, title, message, type)
  SELECT e.student_id,
         'New Live Class Scheduled!',
         'A new live class "' || NEW.title || '" has been scheduled for your course by ' || coalesce(NEW.teacher_name, 'your teacher') || '.',
         'live_class'
  FROM public.enrollments e
  WHERE e.course_id = NEW.course_id
    AND e.payment_status = 'paid'
    AND e.expires_at > now();
  RETURN NEW;
END;
$fn$;

-- ----------------------------------------------------------------
-- 6. COURSE MATERIALS: active paid enrollment only (was free/trial too).
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS "Students see enrolled course materials" ON public.course_materials;
CREATE POLICY "Students see enrolled course materials" ON public.course_materials
  FOR SELECT TO authenticated
  USING (
    teacher_id = auth.uid()
    OR public.is_admin()
    OR EXISTS (SELECT 1 FROM public.courses c WHERE c.id = course_materials.course_id AND c.instructor_id = auth.uid())
    OR public.has_active_enrollment(course_materials.course_id) AND course_materials.course_id IS NOT NULL
  );

-- ----------------------------------------------------------------
-- 7. COURSES / EXAMS: teachers cannot hand courses to someone else, and
--    only teachers can create exams.
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS "Teachers can update own courses" ON public.courses;
CREATE POLICY "Teachers can update own courses" ON public.courses
  FOR UPDATE TO authenticated
  USING (instructor_id = auth.uid())
  WITH CHECK (instructor_id = auth.uid());

DROP POLICY IF EXISTS "Teachers manage own exams" ON public.exams;
CREATE POLICY "Teachers manage own exams" ON public.exams
  FOR ALL TO authenticated
  USING (teacher_id = auth.uid())
  WITH CHECK (teacher_id = auth.uid() AND public.is_teacher());

-- ----------------------------------------------------------------
-- 8. EXAMS: answers never reach the student's browser; grading, results
--    and XP happen on the server.
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone can read exam questions" ON public.exam_questions;
DROP POLICY IF EXISTS "Teachers and admins read exam questions" ON public.exam_questions;
CREATE POLICY "Teachers and admins read exam questions" ON public.exam_questions
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (SELECT 1 FROM public.exams e WHERE e.id = exam_questions.exam_id AND e.teacher_id = auth.uid())
  );

DROP POLICY IF EXISTS "Students can insert own results" ON public.exam_results;

CREATE OR REPLACE FUNCTION public.can_take_exam(p_exam_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.exams e
    WHERE e.id = p_exam_id
      AND (
        public.is_admin()
        OR e.teacher_id = auth.uid()
        OR (e.is_published AND public.has_active_enrollment(e.course_id))
      )
  );
$fn$;

CREATE OR REPLACE FUNCTION public.assert_can_take_exam(p_exam_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT public.can_take_exam(p_exam_id) THEN
    RAISE EXCEPTION 'You need an active enrollment in this course to take this exam'
      USING ERRCODE = '42501';
  END IF;
  RETURN true;
END;
$fn$;

-- Exam + questions WITHOUT correct answers.
CREATE OR REPLACE FUNCTION public.get_exam_for_student(p_exam_id uuid)
RETURNS json
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT json_build_object(
    'exam', (
      SELECT to_jsonb(e) || jsonb_build_object('courses', jsonb_build_object('title', c.title))
      FROM public.exams e LEFT JOIN public.courses c ON c.id = e.course_id
      WHERE e.id = p_exam_id
    ),
    'questions', coalesce((
      SELECT json_agg(to_jsonb(q) - 'correct_option' ORDER BY q.order_index)
      FROM public.exam_questions q
      WHERE q.exam_id = p_exam_id
    ), '[]'::json)
  )
  WHERE public.assert_can_take_exam(p_exam_id);
$fn$;

-- Grade on the server, store the result, award 10 XP per correct answer,
-- and return the correct options for the review screen.
CREATE OR REPLACE FUNCTION public.submit_exam(p_exam_id uuid, p_answers jsonb, p_time_taken integer)
RETURNS json
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $fn$
  WITH chk AS (
    SELECT public.assert_can_take_exam(p_exam_id) AS ok
  ),
  q AS (
    SELECT id, correct_option, coalesce(marks, 1) AS marks,
           upper(trim(coalesce(p_answers, '{}'::jsonb) ->> id::text)) = upper(trim(correct_option)) AS correct
    FROM public.exam_questions
    WHERE exam_id = p_exam_id
  ),
  agg AS (
    SELECT coalesce(sum(marks) FILTER (WHERE correct), 0) AS score,
           coalesce(sum(marks), 0) AS question_total,
           count(*) FILTER (WHERE correct) * 10 AS xp
    FROM q
  ),
  ex AS (
    SELECT coalesce(nullif(e.total_marks, 0), (SELECT question_total FROM agg)) AS total
    FROM public.exams e WHERE e.id = p_exam_id
  ),
  ins AS (
    INSERT INTO public.exam_results
      (student_id, exam_id, score, total_marks, percentage, time_taken_minutes, answers, xp_awarded)
    SELECT auth.uid(), p_exam_id, agg.score, ex.total,
           CASE WHEN ex.total > 0 THEN round(agg.score * 100.0 / ex.total) ELSE 0 END,
           greatest(coalesce(p_time_taken, 0), 0), coalesce(p_answers, '{}'::jsonb), agg.xp
    FROM agg, ex, chk
    WHERE chk.ok
    RETURNING score, total_marks, percentage, xp_awarded
  ),
  upd AS (
    UPDATE public.profiles
       SET xp = coalesce(xp, 0) + (SELECT xp_awarded FROM ins)
     WHERE id = auth.uid() AND EXISTS (SELECT 1 FROM ins)
    RETURNING id
  )
  SELECT json_build_object(
    'score', ins.score,
    'total_marks', ins.total_marks,
    'percentage', ins.percentage,
    'xp_awarded', ins.xp_awarded,
    'correct', (SELECT json_object_agg(id, upper(trim(correct_option))) FROM q),
    'xp_updated', (SELECT count(*) FROM upd)
  )
  FROM ins;
$fn$;

-- ----------------------------------------------------------------
-- 9. PARENTS: only parent accounts can link, and links cannot be
--    inserted pre-verified from the browser.
-- ----------------------------------------------------------------
DROP POLICY IF EXISTS "Parents can insert links" ON public.parent_child_links;

CREATE OR REPLACE FUNCTION public.link_child_by_email(student_email text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND lower(trim(role)) = 'parent') THEN
    RETURN json_build_object('success', false, 'message', 'Only parent accounts can link a student.');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users u JOIN public.profiles p ON p.id = u.id
    WHERE lower(u.email) = lower(trim(student_email)) AND lower(trim(p.role)) = 'student'
  ) THEN
    RETURN json_build_object('success', false, 'message', 'Student not found or not registered.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.parent_child_links l JOIN auth.users u ON u.id = l.student_id
    WHERE l.parent_id = auth.uid() AND lower(u.email) = lower(trim(student_email))
  ) THEN
    RETURN json_build_object('success', false, 'message', 'Student is already linked to your account.');
  END IF;

  INSERT INTO public.parent_child_links (parent_id, student_id, is_verified)
  SELECT auth.uid(), u.id, true
  FROM auth.users u JOIN public.profiles p ON p.id = u.id
  WHERE lower(u.email) = lower(trim(student_email)) AND lower(trim(p.role)) = 'student'
  LIMIT 1;

  RETURN json_build_object('success', true, 'message', 'Student linked successfully!');
END;
$fn$;

-- ----------------------------------------------------------------
-- 10. FUNCTION PERMISSIONS: signed-out visitors cannot call app functions.
--     (is_admin / is_teacher stay callable: public read policies use them.)
-- ----------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_assign_teacher(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_delete_live_class(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_hard_delete_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_enrollment_status(uuid, uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_status(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.generate_teacher_code(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.verify_teacher_code(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_child_by_email(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_student_streak() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_exam_for_student(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_exam(uuid, jsonb, integer) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.admin_assign_teacher(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_delete_live_class(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_hard_delete_user(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_enrollment_status(uuid, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_status(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.generate_teacher_code(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.verify_teacher_code(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.link_child_by_email(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_student_streak() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_exam_for_student(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_exam(uuid, jsonb, integer) TO authenticated, service_role;

COMMIT;

SELECT 'Security hardening applied' AS result;
