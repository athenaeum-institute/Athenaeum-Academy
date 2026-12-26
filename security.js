// Frontend Route Guard using Supabase
document.addEventListener('DOMContentLoaded', async () => {
  // Ensure supabaseClient is loaded
  if (!window.supabaseClient) {
    console.error('Supabase client not loaded. Guard failed.');
    window.location.href = '/auth';
    return;
  }

  // Get current session
  let { data: { session }, error } = await window.supabaseClient.auth.getSession();

  // Handle OAuth redirect delay (sometimes getSession is faster than URL parsing)
  if (!session && window.location.hash.includes('access_token')) {
    await new Promise((resolve) => {
      const { data: { subscription } } = window.supabaseClient.auth.onAuthStateChange((event, newSession) => {
        if (event === 'SIGNED_IN' || newSession) {
          session = newSession;
          subscription.unsubscribe();
          resolve();
        }
      });
      // Fallback timeout just in case
      setTimeout(() => resolve(), 2000);
    });
  }

  // If no session exists, redirect instantly
  if (!session || error) {
    if (window.location.hash.includes('error_description=')) {
        alert("Google Login Error: Please check Supabase Redirect URLs configuration.");
    }
    console.warn('Unauthorized access attempt. Redirecting to auth...');
    window.location.href = '/auth';
    return;
  }

  // Session exists. Check user role
  const user = session.user;
  
  // The role lives in the profiles table. This used to read user_metadata.role,
  // which the Google sign-in flow never sets, so every user came back as 'student'
  // and none of the checks below could ever fire — the guard was a login check
  // only, and any signed-in student could open dashboard-teacher.html.
  const { data: profile } = await window.supabaseClient
    .from('profiles')
    .select('role, full_name')
    .eq('id', user.id)
    .maybeSingle();

  // Stored casing is inconsistent ('Teacher' and 'teacher' both occur).
  // Trust only profiles.role, matching the database is_admin() policy.
  const role = (profile?.role || 'student').trim().toLowerCase();

  const fullName = profile?.full_name || user.user_metadata?.full_name || user.email.split('@')[0];
  // URLs are extensionless (vercel.json cleanUrls), so /admin — not /admin.html —
  // is what reaches the browser. The extension is stripped anyway so this still
  // matches a .html URL opened directly, before the redirect fires.
  const currentPath = window.location.pathname.toLowerCase().replace(/\.html$/, '');

  // Route enforcement. Admins are the superuser and may view any dashboard, so
  // they are never bounced. Everyone else is kept out of pages above their level.
  const homeFor = {
    admin: '/admin',
    teacher: '/dashboard-teacher',
    parent: '/dashboard-parent',
    student: '/dashboard-student'
  };

  if (role !== 'admin') {
    if (currentPath.includes('/admin')) {
      window.location.href = homeFor[role] || homeFor.student;
      return;
    }
    if (currentPath.includes('teacher') && role !== 'teacher') {
      window.location.href = homeFor[role] || homeFor.student;
      return;
    }
    if (currentPath.includes('parent') && role !== 'parent') {
      window.location.href = homeFor[role] || homeFor.student;
      return;
    }
  }

  // Inject dynamic data for allowed page
  console.log('User authenticated:', user.email, 'Role:', role);

  const initials = fullName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();

  // Update DOM elements on page load
  document.querySelectorAll('.user-name-display').forEach(el => {
    el.textContent = fullName;
  });

  document.querySelectorAll('.user-initials-display').forEach(el => {
    el.textContent = initials;
  });
});
