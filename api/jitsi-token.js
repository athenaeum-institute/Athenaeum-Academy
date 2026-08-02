// api/jitsi-token.js
// Mints a short-lived JaaS (8x8.vc) JWT so the class teacher joins as moderator.
//
// The free meet.jit.si server never grants moderator to an anonymous guest, which is
// why teachers used to get stuck on "waiting for someone to let you in". Here the
// server decides who the host is and says so inside a signed token, so Jitsi grants
// moderator on arrival with no Jitsi login involved.
//
// Required Vercel environment variables:
//   JAAS_APP_ID      vpaas-magic-cookie-xxxxxxxxxxxxxxxx   (JaaS console -> Settings -> API Keys)
//   JAAS_KID         vpaas-magic-cookie-xxxxxxxxxxxxxxxx/abc123   (the key ID of the keypair)
//   JAAS_PRIVATE_KEY -----BEGIN PRIVATE KEY----- ... (the RSA private key you downloaded)
//   SUPABASE_URL     https://hgbaqaofrkljmrvcaisp.supabase.co
//   SUPABASE_ANON_KEY  the publishable/anon key
//
// If the JaaS vars are absent the endpoint reports "not configured" and the frontend
// quietly falls back to meet.jit.si, so deploying this before you have credentials is safe.

const crypto = require('crypto');

const TOKEN_TTL_SECONDS = 3 * 60 * 60; // 3 hours — longer than any class, short enough to matter

function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function signRs256(payload, privateKey, kid) {
  const header = { alg: 'RS256', typ: 'JWT', kid: kid };
  const signingInput =
    base64url(JSON.stringify(header)) + '.' + base64url(JSON.stringify(payload));

  const signature = crypto
    .createSign('RSA-SHA256')
    .update(signingInput)
    .sign(privateKey)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return signingInput + '.' + signature;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const APP_ID = process.env.JAAS_APP_ID;
  const KID = process.env.JAAS_KID;
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;

  let privateKey = process.env.JAAS_PRIVATE_KEY;
  // Vercel env vars are often pasted with literal \n rather than real newlines.
  if (privateKey) privateKey = privateKey.replace(/\\n/g, '\n');

  if (!APP_ID || !KID || !privateKey) {
    // Not an error the user needs to see — the frontend falls back to meet.jit.si.
    return res.status(501).json({ error: 'JaaS is not configured on this deployment.' });
  }

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return res.status(500).json({ error: 'Supabase environment variables are missing.' });
  }

  const room = (req.body && req.body.room ? String(req.body.room) : '').trim();
  if (!room) {
    return res.status(400).json({ error: 'Missing room.' });
  }

  // The caller's Supabase access token. Never trust a role sent by the browser —
  // we re-derive who this person is, and whether they own the class, server-side.
  const authHeader = req.headers.authorization || '';
  const accessToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!accessToken) {
    return res.status(401).json({ error: 'Not authenticated.' });
  }

  const supabaseHeaders = {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken}`
  };

  try {
    // 1. Who is calling?
    const userResp = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: supabaseHeaders });
    if (!userResp.ok) {
      return res.status(401).json({ error: 'Invalid session.' });
    }
    const user = await userResp.json();
    if (!user || !user.id) {
      return res.status(401).json({ error: 'Invalid session.' });
    }

    // 2. Does the class exist, and who teaches it? RLS applies via the caller's token,
    //    so a user who cannot see the class cannot get a token for its room either.
    const classResp = await fetch(
      `${SUPABASE_URL}/rest/v1/live_classes?jitsi_room_name=eq.${encodeURIComponent(room)}&select=id,title,teacher_id`,
      { headers: supabaseHeaders }
    );
    const classRows = classResp.ok ? await classResp.json() : [];
    const liveClass = Array.isArray(classRows) && classRows.length ? classRows[0] : null;

    if (!liveClass) {
      return res.status(403).json({ error: 'No such class, or you do not have access to it.' });
    }

    // 3. Role, for the admin override.
    const profileResp = await fetch(
      `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,full_name`,
      { headers: supabaseHeaders }
    );
    const profileRows = profileResp.ok ? await profileResp.json() : [];
    const profile = Array.isArray(profileRows) && profileRows.length ? profileRows[0] : null;
    const role = (profile && profile.role ? profile.role : 'Student').toLowerCase();

    const isModerator = liveClass.teacher_id === user.id || role === 'admin';

    const displayName =
      (profile && profile.full_name) ||
      (user.user_metadata && user.user_metadata.full_name) ||
      user.email ||
      'Participant';

    const now = Math.floor(Date.now() / 1000);

    const payload = {
      aud: 'jitsi',
      iss: 'chat',
      sub: APP_ID,
      room: room,
      iat: now,
      nbf: now - 10, // small allowance for clock skew
      exp: now + TOKEN_TTL_SECONDS,
      context: {
        user: {
          id: user.id,
          name: displayName,
          email: user.email || '',
          avatar: '',
          // JaaS expects these as strings, not booleans.
          moderator: isModerator ? 'true' : 'false'
        },
        features: {
          livestreaming: 'false',
          recording: isModerator ? 'true' : 'false',
          transcription: 'false',
          'outbound-call': 'false'
        }
      }
    };

    const jwt = signRs256(payload, privateKey, KID);

    return res.status(200).json({
      jwt: jwt,
      appId: APP_ID,
      room: room,
      moderator: isModerator,
      displayName: displayName,
      title: liveClass.title || null
    });
  } catch (err) {
    console.error('jitsi-token error:', err);
    return res.status(500).json({ error: 'Could not issue a meeting token.' });
  }
};
