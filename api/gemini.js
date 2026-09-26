// api/gemini.js
// Vercel Serverless Function to proxy Gemini API securely with Open Source Fallback

// Public project values (the same ones the browser uses). Env overrides allowed.
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://hgbaqaofrkljmrvcaisp.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_FTsvy-qhy1vfn0idE04bPQ_dTLlQZm0';

// Request limits: keep a single call from burning the whole API quota.
const MAX_MESSAGES = 40;
const MAX_TEXT_CHARS = 8000;
const MAX_OUTPUT_TOKENS = 2048;

async function supabaseGet(path, token) {
  const r = await fetch(`${SUPABASE_URL}${path}`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` }
  });
  if (!r.ok) return null;
  return r.json();
}

// Who may use the assistant: any signed-in teacher/parent/admin, or a student
// with an active (paid, unexpired) course. Checked with the caller's own token,
// so row level security applies exactly as it does in the browser.
async function authorize(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return { ok: false, status: 401, message: 'Please sign in to use Athenaeum Assistant.' };

  const user = await supabaseGet('/auth/v1/user', token);
  if (!user || !user.id) return { ok: false, status: 401, message: 'Your session has expired. Please sign in again.' };

  const profiles = await supabaseGet(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role`, token);
  const role = ((profiles && profiles[0] && profiles[0].role) || 'student').toLowerCase();
  if (role !== 'student') return { ok: true };

  const now = encodeURIComponent(new Date().toISOString());
  const active = await supabaseGet(
    `/rest/v1/enrollments?student_id=eq.${encodeURIComponent(user.id)}&payment_status=eq.paid&expires_at=gt.${now}&select=course_id&limit=1`,
    token
  );
  if (!active || active.length === 0) {
    return { ok: false, status: 403, message: 'Athenaeum Assistant is included with an active course. Buy a course to unlock it.' };
  }
  return { ok: true };
}

// Forward only the fields the site uses, with size caps.
function sanitizeBody(body) {
  const clampText = (t) => String(t == null ? '' : t).slice(0, MAX_TEXT_CHARS);
  const contents = Array.isArray(body.contents) ? body.contents.slice(-MAX_MESSAGES) : [];
  const clean = {
    contents: contents.map(m => ({
      role: m && m.role === 'model' ? 'model' : 'user',
      parts: [{ text: clampText(m && m.parts && m.parts[0] && m.parts[0].text) }]
    }))
  };
  const sys = body.system_instruction && body.system_instruction.parts && body.system_instruction.parts[0];
  if (sys) clean.system_instruction = { parts: [{ text: clampText(sys.text) }] };
  const g = body.generationConfig || {};
  clean.generationConfig = {
    temperature: Math.min(Math.max(Number(g.temperature) || 0.7, 0), 1.5),
    maxOutputTokens: Math.min(Number(g.maxOutputTokens) || 1024, MAX_OUTPUT_TOKENS)
  };
  if (g.topK) clean.generationConfig.topK = Math.min(Number(g.topK) || 40, 100);
  if (g.topP) clean.generationConfig.topP = Math.min(Number(g.topP) || 0.95, 1);
  return clean;
}

module.exports = async function handler(req, res) {
  // Same-origin only: no CORS headers, so other websites cannot call this
  // endpoint from a visitor's browser.
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    return res.status(500).json({ error: 'AI service is not configured.' });
  }

  let access;
  try {
    access = await authorize(req);
  } catch (e) {
    console.error('Auth check failed:', e);
    access = { ok: false, status: 503, message: 'Could not verify your access. Please try again.' };
  }
  if (!access.ok) {
    return res.status(access.status).json({ error: { message: access.message } });
  }

  // Callers that need one complete answer (quiz / exam-question generation) send
  // `stream: false` and read the response with response.json().
  const raw = req.body || {};
  const wantStream = raw.stream !== false;
  const geminiBody = sanitizeBody(raw);
  if (!geminiBody.contents.length) {
    return res.status(400).json({ error: { message: 'Empty request.' } });
  }

  try {
    const GEMINI_MODEL = 'gemini-2.5-flash';
    const GEMINI_ENDPOINT = wantStream
      ? `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:streamGenerateContent?alt=sse&key=${GEMINI_API_KEY}`
      : `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`;

    const response = await fetch(GEMINI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(geminiBody)
    });

    if (!response.ok) {
      // In case of error, we can't stream JSON easily. We read as normal.
      const errorData = await response.json().catch(() => ({}));

      // Fallback Interception: If quota exceeded or Too Many Requests
      if (response.status === 429 || (errorData.error && errorData.error.message && errorData.error.message.toLowerCase().includes('quota'))) {
        console.warn('Gemini Quota Exceeded. Switching to Fallback API...');
        return await handleFallback(geminiBody, wantStream, res);
      }

      return res.status(response.status).json(errorData);
    }

    if (!wantStream) {
      return res.status(200).json(await response.json());
    }

    // Set streaming headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    // Stream and process chunks
    await processStream(response, res, true);

  } catch (error) {
    console.error('Error proxying to Gemini:', error);
    if (!res.headersSent) {
      return res.status(500).json({ error: 'Internal Server Error' });
    } else {
      res.end();
    }
  }
}

// ----------------------------------------------------------------------
// STREAM PROCESSOR
// ----------------------------------------------------------------------
async function processStream(response, res, isGemini) {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let lines = buffer.split('\n');
      buffer = lines.pop(); // keep incomplete line
      
      for (let line of lines) {
        if (line.startsWith('data:') && !line.includes('[DONE]')) {
          const dataStr = line.slice(5).trim();
          if (!dataStr) continue;
          
          try {
            const data = JSON.parse(dataStr);
            let text = isGemini 
              ? (data.candidates?.[0]?.content?.parts?.[0]?.text || '') 
              : (data.choices?.[0]?.delta?.content || '');
            
            if (text) {
              res.write(`data: ${JSON.stringify({ text })}\n\n`);
            }
          } catch (e) {
            // Ignore incomplete JSON parsing errors
          }
        }
      }
    }
  } catch (err) {
    console.error('Stream reading error:', err);
  } finally {
    res.end();
  }
}

// ----------------------------------------------------------------------
// FALLBACK HANDLER (Uses Groq LLaMA-3 by default)
// ----------------------------------------------------------------------
async function handleFallback(geminiBody, wantStream, res) {
  const FALLBACK_API_KEY = process.env.FALLBACK_API_KEY;
  if (!FALLBACK_API_KEY) {
    if (!res.headersSent) {
      return res.status(429).json({ error: { message: 'API quota has been exceeded. No fallback key configured in Vercel environment.' } });
    }
    return res.end();
  }

  try {
    const messages = [];

    // 1. Translate System Instruction
    if (geminiBody.system_instruction && geminiBody.system_instruction.parts && geminiBody.system_instruction.parts[0]) {
      messages.push({
        role: 'system',
        content: geminiBody.system_instruction.parts[0].text
      });
    }

    // 2. Translate Chat History (user/model -> user/assistant)
    if (geminiBody.contents && Array.isArray(geminiBody.contents)) {
      for (const msg of geminiBody.contents) {
        messages.push({
          role: msg.role === 'model' ? 'assistant' : 'user',
          content: msg.parts[0].text
        });
      }
    }

    // 3. Prepare OpenAI-compatible payload (works for OpenRouter, Groq, TogetherAI)
    // "openrouter/free" is not a real model slug — OpenRouter rejects it with a 400,
    // so the fallback never actually answered. Use a concrete free model, overridable
    // from the environment when the free tier for it changes.
    const openAiPayload = {
      model: process.env.FALLBACK_MODEL || 'meta-llama/llama-3.3-70b-instruct:free',
      messages: messages,
      temperature: geminiBody.generationConfig?.temperature || 0.7,
      max_tokens: geminiBody.generationConfig?.maxOutputTokens || 1024,
      stream: wantStream
    };

    // 4. Execute Fetch to OpenRouter
    const fallbackResponse = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${FALLBACK_API_KEY}`,
        'HTTP-Referer': 'https://athenaeumacademy.com', // Recommended by OpenRouter
        'X-Title': 'Athenaeum Assistant'
      },
      body: JSON.stringify(openAiPayload)
    });

    if (!fallbackResponse.ok) {
      const err = await fallbackResponse.json().catch(() => ({}));
      if (!res.headersSent) {
        return res.status(fallbackResponse.status).json({ 
          error: { message: `Fallback API failed: ${err.error?.message || 'Unknown error'}` } 
        });
      }
      return res.end();
    }

    // Non-streaming callers expect the Gemini response shape, so reshape it here
    // rather than making every caller understand two formats.
    if (!wantStream) {
      const json = await fallbackResponse.json();
      const text = json.choices?.[0]?.message?.content || '';
      return res.status(200).json({
        candidates: [{ content: { parts: [{ text }] } }]
      });
    }

    // Set streaming headers
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();
    }

    // Stream and process chunks
    await processStream(fallbackResponse, res, false);

  } catch (err) {
    console.error('Fallback Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({ error: { message: 'Fallback failed due to internal error.' } });
    }
    res.end();
  }
}
