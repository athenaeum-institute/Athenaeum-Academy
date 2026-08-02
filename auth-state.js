// ============================================================
// Athenaeum — Authentication State Manager
// ============================================================

/**
 * Get current authenticated user session
 */
async function getCurrentUser() {
  try {
    const { data: { session }, error } = await window.supabaseClient.auth.getSession();
    if (error) throw error;
    return session?.user || null;
  } catch (error) {
    console.error("Error getting session:", error);
    return null;
  }
}

/**
 * Fetch user profile (name, plan_type)
 */
async function getUserProfile(userId) {
  try {
    const { data, error } = await window.supabaseClient
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    
    if (error) throw error;
    return data;
  } catch (error) {
    console.error("Error fetching profile:", error);
    return null;
  }
}

/**
 * Redirect based on user role
 */
function redirectBasedOnRole(role) {
  // profiles.role is stored with mixed casing ('Teacher' and 'teacher' both exist),
  // so an exact match sent teachers and admins to the student dashboard.
  const r = (role || '').toLowerCase();
  if (r === 'admin') return 'admin.html';
  if (r === 'teacher') return 'dashboard-teacher.html';
  if (r === 'parent') return 'dashboard-parent.html';
  return 'dashboard-student.html';
}

/**
 * Check if the user is logging in for the very first time
 */
async function isFirstLogin(userId) {
  const profile = await getUserProfile(userId);
  if (!profile) return false;
  // If last_login_date is null or matches created_at (roughly), it's first login
  // Alternatively, we can rely on streak_days === 0 and last_login_date being today.
  // A simpler way: we set last_login_date on registration. If we haven't set it yet, it's first login.
  // For safety, let's check localStorage.
  const key = `first_login_${userId}`;
  if (localStorage.getItem(key)) return false;
  localStorage.setItem(key, 'false');
  return true;
}

/**
 * Check Trial Status
 */
function checkTrialStatus(profile) {
  if (!profile || profile.plan_type !== 'trial') return { active: false, daysLeft: 0 };
  
  // The column is trial_end, not trial_end_date — the old name is never present,
  // so every trial silently fell back to created_at + 72h.
  let endDate;
  if (profile.trial_end) {
    endDate = new Date(profile.trial_end);
  } else if (profile.created_at) {
    endDate = new Date(profile.created_at);
    endDate.setTime(endDate.getTime() + (3 * 24 * 60 * 60 * 1000)); // Exactly 72 hours
  } else {
    // Fallback if neither exists
    endDate = new Date();
    endDate.setDate(endDate.getDate() + 3);
  }
  
  const now = new Date();
  const diffTime = endDate - now;
  const daysLeft = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return { active: daysLeft > 0, daysLeft: Math.max(0, daysLeft) };
}

/**
 * Handle Logout
 */
window.handleLogout = async function() {
  try {
    const user = await getCurrentUser();
    if(user) {
      sessionStorage.removeItem(`welcome_shown_${user.id}`);
      sessionStorage.removeItem(`session_started_${user.id}`);
    }
    
    // Change button text to show progress
    const logoutBtns = document.querySelectorAll("button[onclick*=\"handleLogout\"]");
    logoutBtns.forEach(btn => {
      btn.innerHTML = "<span class=\"material-symbols-outlined spinner\" style=\"animation: spin 1s linear infinite;\">sync</span> Logging out...";
      btn.style.pointerEvents = "none";
    });

    await window.supabaseClient.auth.signOut();
    
    // Hard clear storage
    sessionStorage.clear();
    localStorage.removeItem("supabase.auth.token");
    localStorage.removeItem("welcome_shown");
    
    // Toast notification
    const toast = document.createElement('div');
    toast.style.position = 'fixed';
    toast.style.bottom = '20px';
    toast.style.right = '20px';
    toast.style.background = '#25D366';
    toast.style.color = '#fff';
    toast.style.padding = '12px 24px';
    toast.style.borderRadius = '8px';
    toast.style.zIndex = '10000';
    toast.innerText = 'You have been logged out successfully. See you soon! 👋';
    document.body.appendChild(toast);
    
    setTimeout(() => {
      window.location.href = 'index.html';
    }, 1500);
    
  } catch (error) {
    console.error("Error logging out:", error);
    alert("Logout failed. Please try again.");
    window.location.href = 'index.html';
  }
}

/**
 * Fetch and update cart badge count
 */
window.updateCartBadge = async function(userId) {
  if (!userId) {
    const user = await getCurrentUser();
    if (!user) return;
    userId = user.id;
  }
  try {
    const { count, error } = await window.supabaseClient
      .from('cart_items')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId);
    
    if (error) throw error;
    
    document.querySelectorAll('.cart-badge-count').forEach(badge => {
      badge.textContent = count || '0';
      badge.style.display = count > 0 ? 'flex' : 'none';
    });
  } catch (err) {
    console.error("Error updating cart badge:", err);
  }
}

/**
 * Update Navbar based on Auth State
 */
async function updateNavbar() {
  const user = await getCurrentUser();
  const navActions = document.querySelector('.nav-actions');
  const mobileActions = document.querySelector('.mobile-actions');
  
  if (!navActions) return;

  if (user) {
    const profile = await getUserProfile(user.id);
    
    // ── BLOCKED / DELETED CHECK ──────────────────────────────
    // If admin has deleted or blocked this account (or if profile is missing entirely), force logout immediately
    if (!profile || profile.status === 'deleted' || profile.status === 'blocked') {
      await window.supabaseClient.auth.signOut();
      sessionStorage.clear();
      localStorage.clear(); // Clear all stale tokens
      
      if (profile && profile.status === 'blocked') {
        alert('Your account has been blocked. Please contact support.');
      } else if (profile && profile.status === 'deleted') {
        alert('Your account has been removed. Please contact support.');
      } else {
        // Silent logout for deleted accounts via SQL wipe
        console.warn("User profile not found. Force logging out stale session.");
      }
      
      window.location.href = 'index.html';
      return;
    }
    // ────────────────────────────────────────────────────────
    
    const firstName = profile?.full_name?.split(' ')[0] || 'Student';
    const initial = firstName.charAt(0).toUpperCase();
    const role = profile?.role || 'Student';
    const planType = profile?.plan_type || 'trial';
    
    const dashboardUrl = redirectBasedOnRole(role);
    const badgeText = planType === 'paid' ? '✨ Premium Member' : '✨ Free Trial';

    // Update cart badge
    window.updateCartBadge(user.id);

    // Desktop Nav Update
    const loginBtn = document.getElementById('btn-login');
    const startLearningBtn = document.getElementById('btn-start-learning');
    
    if (loginBtn) loginBtn.style.display = 'none';
    if (startLearningBtn) startLearningBtn.style.display = 'none';

    // Create User Dropdown
    if (!document.getElementById('nav-user-wrapper')) {
      const userWrapper = document.createElement('div');
      userWrapper.id = 'nav-user-wrapper';
      userWrapper.className = 'nav-user-wrapper';
      userWrapper.innerHTML = `
        <button class="nav-user-btn" onclick="document.getElementById('nav-user-dropdown').classList.toggle('show')">
          <div class="nav-user-avatar" style="transition: transform 0.2s;" onmouseover="this.style.transform='scale(1.1)'" onmouseout="this.style.transform='scale(1)'">${esc(initial)}</div>
          ${esc(firstName)} <span class="material-symbols-outlined" style="font-size:18px">expand_more</span>
        </button>
        <div id="nav-user-dropdown" class="nav-user-dropdown">
          <div style="padding: 10px 12px; display:flex; flex-direction:column; gap:2px;">
            <strong style="color: var(--clr-primary); font-size: 14px;">👤 ${esc(profile?.full_name || 'Student')}</strong>
            <span style="font-size: 11px; color: var(--clr-on-surface-var);">${badgeText}</span>
          </div>
          <hr>
          <a href="${dashboardUrl}">
            <span class="material-symbols-outlined">space_dashboard</span> My Dashboard
          </a>
          <a href="courses.html">
            <span class="material-symbols-outlined">library_books</span> My Courses
          </a>
          <a href="#" onclick="if(window.toggleUstadAI) toggleUstadAI(); return false;">
            <span class="material-symbols-outlined">smart_toy</span> Athenaeum Assistant
          </a>
          <a href="community.html">
            <span class="material-symbols-outlined">forum</span> Community Feed
          </a>
          <a href="#">
            <span class="material-symbols-outlined">settings</span> Settings
          </a>
          <hr>
          <button onclick="handleLogout()">
            <span class="material-symbols-outlined">logout</span> Logout
          </button>
        </div>
      `;
      navActions.appendChild(userWrapper);
      
      // Close dropdown when clicking outside
      document.addEventListener('click', (e) => {
        if (!userWrapper.contains(e.target)) {
          const dropdown = document.getElementById('nav-user-dropdown');
          if(dropdown) dropdown.classList.remove('show');
        }
      });
    }

    // Mobile Nav Update
    if (mobileActions) {
      mobileActions.innerHTML = `
        <a href="${dashboardUrl}" class="btn btn-primary full-width">My Dashboard</a>
        <button onclick="handleLogout()" class="btn btn-ghost full-width" style="margin-top: 10px;">Logout</button>
      `;
    }

  } else {
    // Ensure default state is visible
    const loginBtn = document.getElementById('btn-login');
    const startLearningBtn = document.getElementById('btn-start-learning');
    if (loginBtn) loginBtn.style.display = 'inline-flex';
    if (startLearningBtn) startLearningBtn.style.display = 'inline-flex';
    
    const userWrapper = document.getElementById('nav-user-wrapper');
    if (userWrapper) userWrapper.remove();
  }
}

/**
 * Update Hero Section based on Auth State
 */
async function updateHeroSection() {
  const heroCopy = document.querySelector('.hero-copy');
  if (!heroCopy) return; // Only run on pages with hero (like index.html)

  const user = await getCurrentUser();
  if (!user) return; // Keep default if not logged in
  
  const profile = await getUserProfile(user.id);
  const firstName = profile?.full_name?.split(' ')[0] || 'Student';
  const role = profile?.role || 'Student';
  
  const dashboardUrl = redirectBasedOnRole(role);

  const titleEl = document.querySelector('.hero-title');
  const ctas = document.querySelector('.hero-ctas');

  if (titleEl) {
    // Smooth transition
    titleEl.style.opacity = '0';
    setTimeout(() => {
      titleEl.innerHTML = `Welcome back, <span class="accent-text">${sanitizeInput(firstName)}!</span> 👋<br><span style="font-size: 24px; color: var(--clr-on-surface-var); font-weight: 500; display:block; margin-top:10px;">Ready to continue your learning journey?</span>`;
      titleEl.style.transition = 'opacity 0.5s ease';
      titleEl.style.opacity = '1';
    }, 300);
  }

  if (ctas) {
    ctas.style.opacity = '0';
    setTimeout(() => {
      ctas.innerHTML = `
        <a href="${dashboardUrl}" class="btn btn-primary btn-lg">
          Go to Dashboard <span class="material-symbols-outlined">rocket_launch</span>
        </a>
        <a href="courses.html" class="btn btn-outline btn-lg">
          Browse Courses
        </a>
      `;
      ctas.style.transition = 'opacity 0.5s ease';
      ctas.style.opacity = '1';
    }, 300);
  }
}

/**
 * Show Premium Welcome Overlay once per session
 */
async function showWelcomeMessage() {
  const user = await getCurrentUser();
  if (!user) return;
  
  const sessionKey = `welcome_shown_${user.id}`;
  if (sessionStorage.getItem(sessionKey)) return; // Already shown this session
  
  const profile = await getUserProfile(user.id);
  const firstName = profile?.full_name?.split(' ')[0] || 'Student';
  const planType = profile?.plan_type || 'trial';
  const role = profile?.role || 'Student';
  const streak = profile?.streak_days || 1;
  const trialStatus = checkTrialStatus(profile);
  
  const dashboardUrl = redirectBasedOnRole(role);

  const badgeText = planType === 'paid' ? '✨ Premium Member' : `✨ Free Trial: ${trialStatus.daysLeft} days left`;

  // Build the modal
  const modal = document.createElement('div');
  modal.className = 'premium-welcome-modal';
  modal.innerHTML = `
    <button class="welcome-close-btn" onclick="this.parentElement.classList.remove('show')">✕</button>
    <div class="welcome-header">
      <div class="welcome-emoji">👋</div>
      <div class="welcome-content">
        <h4>Welcome back, ${firstName}!</h4>
      </div>
    </div>
    <div class="welcome-footer">
      <div style="display:flex; flex-direction:column; gap:4px; margin-bottom: 8px;">
        <span style="font-size: 13px; font-weight: 700; color: #ff5722;">🔥 ${streak} Day Streak!</span>
        <span class="welcome-badge">${badgeText}</span>
      </div>
      <a href="${dashboardUrl}" class="welcome-btn">Go to Dashboard →</a>
    </div>
  `;

  document.body.appendChild(modal);

  // Trigger animation
  setTimeout(() => {
    modal.classList.add('show');
  }, 500);

  // Auto dismiss
  setTimeout(() => {
    const m = document.querySelector('.premium-welcome-modal');
    if (m) m.classList.remove('show');
    setTimeout(() => { if(m) m.remove() }, 500);
  }, 5500);

  // Mark as shown
  sessionStorage.setItem(sessionKey, 'true');
}

// Global Init on Page Load
document.addEventListener('DOMContentLoaded', () => {
  if (window.supabaseClient) {
    updateNavbar();
    
    // Only run these on index.html (detect by hero presence)
    if (document.getElementById('hero')) {
      updateHeroSection();
      showWelcomeMessage();
    }
  }
});

/**
 * Handle Start Course Click
 */
window.startCourse = async function(courseId) {
  if (!courseId) return;
  try {
    // "live" is never written to the status column — every screen derives it from the
    // start/end window instead, so matching on status here found nothing and this
    // always fell through to the mock exam. Match the time window the same way.
    const nowIso = new Date().toISOString();
    const { data: liveClasses } = await window.supabaseClient
      .from('live_classes')
      .select('*')
      .eq('course_id', courseId)
      .neq('status', 'cancelled')
      .lte('start_time', nowIso)
      .gte('end_time', nowIso);

    const meetLink = liveClasses && liveClasses.length
      ? window.safeMeetingLink(liveClasses[0].meeting_link)
      : null;

    if (meetLink) {
      window.open(meetLink, '_blank', 'noopener');
    } else {
      window.location.href = 'mock-exam.html';
    }
  } catch (e) {
    console.error(e);
    window.location.href = 'mock-exam.html';
  }
};
