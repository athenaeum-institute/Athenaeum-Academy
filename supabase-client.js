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
// Any user-supplied URL headed for an href/src. Only http(s) survives, so a
// "javascript:" URL saved as a meeting link, material link or thumbnail cannot
// run when someone clicks it. Returns null when the value is unusable, so call
// sites can render a disabled state instead of a live link.
window.safeUrl = function (url) {
  if (typeof url !== 'string') return null;

  const trimmed = url.trim();
  if (!trimmed) return null;

  // Only genuinely relative paths get resolved against the site. Without this
  // guard any stray text ("to be announced") would resolve to a same-origin URL
  // and render as a live link instead of falling back to the "no link" state.
  const isRelative = trimmed.startsWith('/') || trimmed.startsWith('./');

  try {
    const parsed = isRelative
      ? new URL(trimmed, window.location.origin)
      : new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch (e) {
    return null; // not a URL at all
  }
};
// Original name, kept so existing call sites keep working.
window.safeMeetingLink = window.safeUrl;

// ── Course thumbnails ────────────────────────────────────────
// Returns a clean, verified image URL for a course. Rejects empty values and
// broken non-image URLs (e.g. Google imgres/Shutterstock/pastpapers HTML pages
// or low-res Google thumbnails) and maps each subject to a bespoke local cover.
window.resolveCourseThumbnail = function (course) {
  const raw = typeof course === 'string' ? course : course?.thumbnail_url;
  const cleaned = window.safeUrl(raw);
  const brokenPattern = /google\.com\/imgres|pastpapersinside\.com|shutterstock\.com\/image-vector|encrypted-tbn0\.gstatic\.com|via\.placeholder\.com/i;
  if (cleaned && !brokenPattern.test(cleaned)) {
    return cleaned;
  }

  const haystack = `${course?.title || ''} ${course?.subject || ''} ${course?.category || ''}`.toLowerCase();
  if (/\b(python|coding|programming)\b/.test(haystack)) return '/images/courses/python-programming.jpg';
  if (/\b(media|film|journalism)\b/.test(haystack)) return '/images/courses/media-studies.jpg';
  if (/\b(history|world affairs)\b/.test(haystack)) return '/images/courses/history-world.jpg';
  if (/bio/.test(haystack)) return '/images/courses/biology-ibdp.jpg';
  if (/chem/.test(haystack)) return '/images/courses/chemistry-ibdp.jpg';
  if (/phys/.test(haystack)) return '/images/courses/physics-ibdp.jpg';
  if (/math/.test(haystack)) return '/images/courses/mathematics.jpg';
  if (/\b(english|research|writing|literature)\b/.test(haystack)) return '/images/courses/english-writing.jpg';
  return '/images/courses/middle-school-foundation.jpg';
};

// ── HTML escaping ────────────────────────────────────────────
// Use this on every database value interpolated into an innerHTML template.
// Titles, names, descriptions and post bodies are typed by teachers, admins and
// students, so without escaping a stored "<img src=x onerror=...>" runs in the
// browser of everyone who loads the page.
//
// Separate from sanitizeInput below because that one also trims and escapes "/",
// which corrupts URLs and is wrong for rendering. This does the five characters
// that matter for HTML text and quoted attributes, and nothing else.
window.escapeHtml = function (value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
};
// Short alias — these templates interpolate a lot of fields.
window.esc = window.escapeHtml;

// For a value going inside a single-quoted JS string inside an inline handler,
// e.g.  onclick="editCourse('${jsAttr(c.title)}')".
//
// escapeHtml alone is NOT safe there: the HTML parser decodes &#x27; back into a
// real quote before the JS is parsed, so the value would still close the string.
// The value has to be escaped for JavaScript first and for HTML second, in that
// order. JSON.stringify handles backslashes, newlines and control characters;
// the single quote is then backslash-escaped because that is our delimiter.
window.jsAttr = function (value) {
  const jsLiteral = JSON.stringify(String(value === null || value === undefined ? '' : value))
    .slice(1, -1)          // drop the quotes JSON.stringify added
    .replace(/'/g, "\\'"); // we sit inside single quotes
  return window.escapeHtml(jsLiteral);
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

// A course is accessible only while its enrollment is paid and inside its
// one-month window. expires_at is stamped by the database when payment is approved.
window.isEnrollmentActive = function (e) {
  if (!e || e.payment_status !== 'paid') return false;
  return !e.expires_at || new Date(e.expires_at) > new Date();
};
window.enrollmentState = function (e) {
  if (!e) return 'none';
  if (e.payment_status === 'pending') return 'pending';
  return window.isEnrollmentActive(e) ? 'active' : 'expired';
};

// Headers for /api/gemini: the server checks this login token before using the AI key.
window.aiAuthHeaders = async function () {
  const { data: { session } } = await window.supabaseClient.auth.getSession();
  const headers = { 'Content-Type': 'application/json' };
  if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
  return headers;
};
