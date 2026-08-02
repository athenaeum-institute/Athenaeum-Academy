// api/gemini.js
// Vercel Serverless Function to proxy Gemini API securely with Open Source Fallback

module.exports = async function handler(req, res) {
  // CORS configuration (allow frontend to call this endpoint)
  res.setHeader('Access-Control-Allow-Credentials', true);
  res.setHeader('Access-Control-Allow-Origin', '*'); 
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version'
  );

  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  // Only allow POST
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  if (!GEMINI_API_KEY) {
    return res.status(500).json({ error: 'GEMINI_API_KEY environment variable is missing.' });
  }

  // Callers that need one complete answer (quiz / exam-question generation) send
  // `stream: false` and read the response with response.json(). `stream` is not a
  // Gemini field, so it is stripped before the body is forwarded upstream.
  const { stream, ...geminiBody } = req.body || {};
  const wantStream = stream !== false;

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
      return res.status(500).json({ error: 'Internal Server Error', details: error.message });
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
