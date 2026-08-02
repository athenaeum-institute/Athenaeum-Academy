-- ============================================================
--  Make athenaeum.institute@gmail.com a PERMANENT admin
--  Run this once in the Supabase SQL editor.
-- ============================================================
--
--  Background: the account currently sits at role = 'student'. is_admin()
--  resolves admin rights from profiles.role (its other branch reads the JWT's
--  user_metadata.role, which the Google sign-in flow never sets), so is_admin()
--  is returning false and every admin RLS policy is failing.
--
--  The client-side cause is already fixed in auth.html — signing in no longer
--  rewrites a role that already exists. This script goes further and enforces the
--  master admin in the database, so no future client bug, admin-panel action or
--  stray UPDATE can demote it.

-- ── 1. Repair the row ────────────────────────────────────────
--  Matched on email rather than a hardcoded id, so this still works if the auth
--  account is ever recreated.
UPDATE public.profiles p
   SET role = 'Admin'
  FROM auth.users u
 WHERE u.id = p.id
   AND lower(u.email) = 'athenaeum.institute@gmail.com';

--  If the profile row does not exist at all, create it.
INSERT INTO public.profiles (id, full_name, role)
SELECT u.id,
       coalesce(u.raw_user_meta_data->>'full_name', 'Athenaeum Institute'),
       'Admin'
  FROM auth.users u
 WHERE lower(u.email) = 'athenaeum.institute@gmail.com'
   AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id);


-- ── 2. Make the role permanent ───────────────────────────────
--  Any INSERT or UPDATE that would leave this account on a non-admin role is
--  silently forced back to 'Admin'. Forcing rather than raising an exception is
--  deliberate: auth.html upserts the profile on sign-in, and an exception there
--  would break the login instead of just preserving the role.
CREATE OR REPLACE FUNCTION public.enforce_master_admin()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth.users u
     WHERE u.id = NEW.id
       AND lower(u.email) = 'athenaeum.institute@gmail.com'
  ) THEN
    NEW.role := 'Admin';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_enforce_master_admin ON public.profiles;
CREATE TRIGGER trg_enforce_master_admin
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_master_admin();


-- ── 3. Stop the account being deleted ────────────────────────
--  admin_hard_delete_user() and the admin panel's delete button both remove
--  profile rows. Deleting this one would strip admin rights just as effectively
--  as demoting it, so block that outright.
CREATE OR REPLACE FUNCTION public.protect_master_admin_delete()
RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM auth.users u
     WHERE u.id = OLD.id
       AND lower(u.email) = 'athenaeum.institute@gmail.com'
  ) THEN
    RAISE EXCEPTION 'The master admin account cannot be deleted.';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_protect_master_admin_delete ON public.profiles;
CREATE TRIGGER trg_protect_master_admin_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_master_admin_delete();


-- ── 4. Verify ────────────────────────────────────────────────
--  Expect exactly one row: athenaeum.institute@gmail.com with role 'Admin'.
SELECT u.email, p.role
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
 WHERE TRIM(LOWER(p.role)) = 'admin';

--  Proof the lock holds — this UPDATE is allowed to run but changes nothing.
UPDATE public.profiles p
   SET role = 'student'
  FROM auth.users u
 WHERE u.id = p.id
   AND lower(u.email) = 'athenaeum.institute@gmail.com';

SELECT u.email, p.role AS role_after_demotion_attempt
  FROM public.profiles p
  JOIN auth.users u ON u.id = p.id
 WHERE lower(u.email) = 'athenaeum.institute@gmail.com';
