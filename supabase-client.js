// ============================================================
//  Athenaeum — Supabase Client (v2)
//  Project: hgbaqaofrkljmrvcaisp
// ============================================================

const supabaseUrl     = 'https://hgbaqaofrkljmrvcaisp.supabase.co';
const supabaseAnonKey = 'sb_publishable_FTsvy-qhy1vfn0idE04bPQ_dTLlQZm0';

// Create client (works with both legacy anon-key and new publishable-key formats)
window.supabaseClient = window.supabase.createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken:  true,
    persistSession:    true,
    detectSessionInUrl: true,
    storage: window.localStorage,
    storageKey: 'athenaeum-auth',
    experimental: {
      passkey: true
    }
  }
});

// ── Meeting links ────────────────────────────────────────────
// Teachers paste these by hand, so they are untrusted input that ends up inside an
// href. Only http(s) is allowed through — a "javascript:" URL in a class link would
// otherwise run as soon as a student clicked Join.
window.safeMeetingLink = function (url) {
  if (typeof url !== 'string') return null;

  const trimmed = url.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch (e) {
    return null; // not a URL at all
  }
};

// Global XSS Sanitization Utility
window.sanitizeInput = function(str) {
  if (typeof str !== 'string') return '';
  return str
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
    .replace(/\//g, '&#x2F;');
};
function sanitizeInput(str) {
  return window.sanitizeInput(str);
}
