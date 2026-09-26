-- READ-ONLY security audit. Changes nothing.
-- Run in the Supabase SQL Editor, then copy the single JSON result cell
-- into a file named security-audit-result.json in E:\Academy
-- (or paste it into the chat).
SELECT json_build_object(
  'rls', (
    SELECT json_agg(json_build_object('table', relname, 'rls', relrowsecurity, 'forced', relforcerowsecurity) ORDER BY relname)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
  ),
  'policies', (
    SELECT json_agg(json_build_object(
      'table', tablename, 'name', policyname, 'cmd', cmd, 'roles', roles,
      'using', qual, 'check', with_check) ORDER BY tablename, policyname)
    FROM pg_policies WHERE schemaname IN ('public', 'storage')
  ),
  'functions', (
    SELECT json_agg(json_build_object(
      'name', p.proname,
      'args', pg_get_function_identity_arguments(p.oid),
      'security_definer', p.prosecdef,
      'anon_can_execute', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'body', left(p.prosrc, 1500)) ORDER BY p.proname)
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
  ),
  'triggers', (
    SELECT json_agg(json_build_object('table', event_object_table, 'name', trigger_name,
      'timing', action_timing, 'event', event_manipulation, 'action', action_statement))
    FROM information_schema.triggers WHERE trigger_schema = 'public'
  ),
  'buckets', (
    SELECT json_agg(json_build_object('id', id, 'public', public)) FROM storage.buckets
  )
) AS audit;
