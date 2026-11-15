// ============================================================
//  Athenaeum — phone number prompt
//  Google sign-in gives us a name and email but no phone number. After sign-in,
//  any user without one is asked for it before they can continue, and the number
//  is saved to profiles.phone. Shown on every page load until a number is saved.
// ============================================================
(function () {
  'use strict';

  // Not on the sign-in page itself (it redirects straight away) or the admin panel.
  const path = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '');
  if (path === '/auth' || path === '/admin') return;

  const SAVED_KEY = 'athenaeum-phone-saved';

  // Pakistani mobile numbers: 03XXXXXXXXX, 3XXXXXXXXX, 923XXXXXXXXX or +923XXXXXXXXX.
  // Returns the number as +923XXXXXXXXX, or null when it is not a valid mobile.
  function normalizePhone(raw) {
    let digits = String(raw || '').replace(/[^\d]/g, '');
    if (digits.startsWith('0092')) digits = digits.slice(4);
    else if (digits.startsWith('92')) digits = digits.slice(2);
    else if (digits.startsWith('0')) digits = digits.slice(1);
    return /^3\d{9}$/.test(digits) ? '+92' + digits : null;
  }

  // Numbers entered elsewhere (e.g. by an admin) may be in other formats; any
  // value with at least 10 digits counts as already provided.
  function hasPhone(value) {
    return String(value || '').replace(/[^\d]/g, '').length >= 10;
  }

  function injectStyles() {
    if (document.getElementById('phone-prompt-styles')) return;
    const style = document.createElement('style');
    style.id = 'phone-prompt-styles';
    style.textContent = `
      #phone-prompt-overlay {
        position: fixed; inset: 0; z-index: 100000;
        background: rgba(0, 20, 40, 0.72);
        display: flex; align-items: center; justify-content: center;
        padding: 16px; font-family: 'Urbanist', system-ui, sans-serif;
      }
      #phone-prompt-overlay .pp-card {
        background: #ffffff; color: #0f172a;
        width: 100%; max-width: 420px; border-radius: 16px;
        padding: 28px 24px 22px; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
      }
      #phone-prompt-overlay .pp-icon {
        width: 48px; height: 48px; border-radius: 50%;
        background: #d6eaf8; color: #005088;
        display: flex; align-items: center; justify-content: center;
        font-size: 24px; margin-bottom: 14px;
      }
      #phone-prompt-overlay h2 {
        margin: 0 0 6px; font-size: 1.35rem; font-weight: 800; color: #003a65;
        font-family: 'Merriweather', Georgia, serif;
      }
      #phone-prompt-overlay p { margin: 0 0 18px; color: #475569; font-size: 0.95rem; line-height: 1.5; }
      #phone-prompt-overlay label { display: block; font-weight: 700; font-size: 0.85rem; margin-bottom: 6px; color: #0f172a; }
      #phone-prompt-overlay .pp-field {
        display: flex; align-items: stretch; border: 1.5px solid #cbd5e1;
        border-radius: 10px; overflow: hidden; background: #fff;
      }
      #phone-prompt-overlay .pp-field:focus-within { border-color: #005088; box-shadow: 0 0 0 3px rgba(0, 80, 136, 0.18); }
      #phone-prompt-overlay .pp-prefix {
        padding: 0 12px; display: flex; align-items: center;
        background: #f1f5f9; color: #334155; font-weight: 700; border-right: 1.5px solid #cbd5e1;
      }
      #phone-prompt-overlay input {
        flex: 1; min-width: 0; border: 0; outline: 0; padding: 12px;
        font-size: 16px; font-family: inherit; color: #0f172a; background: transparent;
      }
      #phone-prompt-overlay .pp-error { min-height: 1.2em; margin: 8px 0 0; color: #b91c1c; font-size: 0.85rem; }
      #phone-prompt-overlay .pp-save {
        width: 100%; margin-top: 12px; padding: 13px; border: 0; border-radius: 10px;
        background: #005088; color: #fff; font-size: 1rem; font-weight: 800;
        font-family: inherit; cursor: pointer;
      }
      #phone-prompt-overlay .pp-save:hover { background: #003a65; }
      #phone-prompt-overlay .pp-save:disabled { opacity: 0.6; cursor: wait; }
      #phone-prompt-overlay .pp-foot { margin-top: 14px; text-align: center; font-size: 0.85rem; color: #64748b; }
      #phone-prompt-overlay .pp-signout {
        background: none; border: 0; padding: 0; color: #005088; font-weight: 700;
        cursor: pointer; font-family: inherit; font-size: inherit; text-decoration: underline;
      }
    `;
    document.head.appendChild(style);
  }

  function showPrompt(userId) {
    if (document.getElementById('phone-prompt-overlay')) return;
    injectStyles();

    const overlay = document.createElement('div');
    overlay.id = 'phone-prompt-overlay';
    overlay.innerHTML = `
      <div class="pp-card" role="dialog" aria-modal="true" aria-labelledby="pp-title" aria-describedby="pp-desc">
        <div class="pp-icon" aria-hidden="true">📱</div>
        <h2 id="pp-title">Add your phone number</h2>
        <p id="pp-desc">We use it to contact you about classes, payments and your account. It is never shown publicly.</p>
        <form id="pp-form" novalidate>
          <label for="pp-phone">Mobile number</label>
          <div class="pp-field">
            <span class="pp-prefix">+92</span>
            <input id="pp-phone" type="tel" inputmode="numeric" autocomplete="tel-national"
                   placeholder="3XX XXXXXXX" maxlength="15" required aria-describedby="pp-error">
          </div>
          <p class="pp-error" id="pp-error" role="alert"></p>
          <button type="submit" class="pp-save" id="pp-save">Save and continue</button>
        </form>
        <div class="pp-foot">Not you? <button type="button" class="pp-signout" id="pp-signout">Sign out</button></div>
      </div>
    `;
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    const input = overlay.querySelector('#pp-phone');
    const error = overlay.querySelector('#pp-error');
    const save = overlay.querySelector('#pp-save');
    setTimeout(() => input.focus(), 50);

    // Required: no Escape or click-outside dismissal. Keep focus inside the card.
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') e.preventDefault();
      if (e.key === 'Tab') {
        const items = overlay.querySelectorAll('input, button');
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    input.addEventListener('input', () => { error.textContent = ''; });

    overlay.querySelector('#pp-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const phone = normalizePhone(input.value);
      if (!phone) {
        error.textContent = 'Enter a valid Pakistani mobile number, e.g. 0300 1234567.';
        input.focus();
        return;
      }
      save.disabled = true;
      save.textContent = 'Saving...';
      try {
        const { error: dbError } = await window.supabaseClient
          .from('profiles')
          .update({ phone })
          .eq('id', userId);
        if (dbError) throw dbError;
        try { sessionStorage.setItem(SAVED_KEY, userId); } catch (_) {}
        overlay.remove();
        document.body.style.overflow = '';
      } catch (err) {
        console.error('Saving phone number failed:', err);
        error.textContent = 'Could not save your number. Please try again.';
        save.disabled = false;
        save.textContent = 'Save and continue';
      }
    });

    overlay.querySelector('#pp-signout').addEventListener('click', async () => {
      try { await window.supabaseClient.auth.signOut(); } catch (_) {}
      try { sessionStorage.clear(); } catch (_) {}
      window.location.href = '/';
    });
  }

  async function check() {
    if (!window.supabaseClient) return;
    try {
      const { data: { session } } = await window.supabaseClient.auth.getSession();
      const user = session?.user;
      if (!user) return;
      try { if (sessionStorage.getItem(SAVED_KEY) === user.id) return; } catch (_) {}

      const { data: profile, error } = await window.supabaseClient
        .from('profiles')
        .select('role, phone')
        .eq('id', user.id)
        .maybeSingle();
      if (error || !profile) return;
      if ((profile.role || '').toLowerCase() === 'admin') return;

      if (hasPhone(profile.phone)) {
        try { sessionStorage.setItem(SAVED_KEY, user.id); } catch (_) {}
        return;
      }
      showPrompt(user.id);
    } catch (err) {
      console.error('Phone prompt check failed:', err);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', check);
  } else {
    check();
  }
})();
