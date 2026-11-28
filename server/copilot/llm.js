// Provider adapters with one internal contract:
//   chat({ system, messages, tools }) -> { text, toolCalls: [{ id, name, args }], assistantMessage }
// Internal message shapes:
//   { role:'user', text } | { role:'assistant', text, toolCalls, raw } | { role:'tool', results:[{ id, name, content }] }
// `raw` keeps the provider's exact assistant payload so it can be echoed back verbatim (Gemini thought signatures).

let PROVIDER = (process.env.LLM_PROVIDER || (process.env.GEMINI_API_KEY ? 'gemini' : process.env.ANTHROPIC_API_KEY ? 'anthropic' : process.env.OPENAI_API_KEY ? 'openai' : 'none')).toLowerCase();
const GEMINI_MODELS = [...new Set([process.env.GEMINI_MODEL, 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest'].filter(Boolean))];
const TRANSIENT = s => s === 429 || s === 500 || s === 502 || s === 503 || s === 504;
// Gemini thought signatures are model-specific. When a turn produced by one model is replayed to a fallback model,
// replace its signatures with Google's documented bypass value so validation doesn't reject the history.
const SKIP_SIG = 'skip_thought_signature_validator';
let geminiModelInUse = null;

async function post(url, headers, body, { retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS || 35000)) });
    } catch (e) {
      const err = new Error(e.name === 'TimeoutError' || e.name === 'AbortError' ? `LLM request timed out after ${Math.round(Number(process.env.LLM_TIMEOUT_MS || 35000) / 1000)}s` : `LLM network error: ${e.message}`);
      err.status = e.name === 'TimeoutError' || e.name === 'AbortError' ? 504 : 0;
      if (attempt < retries && err.status !== 504) { await new Promise(r => setTimeout(r, 1000)); continue; }
      throw err; // a timed-out model is skipped (no retry) and the next model is tried
    }
    const txt = await res.text(); let json; try { json = JSON.parse(txt); } catch (_) { json = null; }
    if (res.ok) return json;
    const err = new Error(`LLM HTTP ${res.status}: ${(json && (json.error?.message || json.message)) || txt.slice(0, 300)}`); err.status = res.status;
    if (TRANSIENT(res.status) && attempt < retries) { await new Promise(r => setTimeout(r, Number(process.env.LLM_RETRY_MS || 2500) * (attempt + 1))); continue; }
    throw err;
  }
}

// ---------------- Gemini ----------------
function toGeminiSchema(s) {
  if (!s || typeof s !== 'object') return s;
  const o = {}; for (const [k, v] of Object.entries(s)) {
    if (k === 'additionalProperties') continue;
    if (k === 'properties') o.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    else if (k === 'items') o.items = toGeminiSchema(v); else o[k] = v;
  }
  if (o.type === 'object' && (!o.properties || !Object.keys(o.properties).length)) delete o.properties; // empty object params allowed as bare object
  return o;
}
async function gemini({ system, messages, tools }) {
  const key = process.env.GEMINI_API_KEY; if (!key) throw new Error('GEMINI_API_KEY is not set');
  const buildContents = model => {
    const contents = [];
    for (const m of messages) {
      if (m.role === 'user') contents.push({ role: 'user', parts: [{ text: m.text }] });
      else if (m.role === 'assistant') {
        if (m.raw && m.raw.provider === 'gemini') {
          const same = m.raw.model === model;
          contents.push(same ? m.raw.content : { role: 'model', parts: m.raw.content.parts.filter(p => !p.thought).map(p => (p.thoughtSignature || p.functionCall ? { ...p, thoughtSignature: SKIP_SIG } : p)) });
        } else contents.push({ role: 'model', parts: [{ text: m.text || '' }] });
      }
      else if (m.role === 'tool') contents.push({ role: 'user', parts: m.results.map(r => ({ functionResponse: { ...(r.id && !String(r.id).startsWith('g_') ? { id: r.id } : {}), name: r.name, response: { result: r.content } } })) });
    }
    return contents;
  };
  const decl = tools && tools.length ? { tools: [{ functionDeclarations: tools.map(t => { const ps = toGeminiSchema(t.parameters); return { name: t.name, description: t.description, ...(ps && ps.properties ? { parameters: ps } : {}) }; }) }], toolConfig: { functionCallingConfig: { mode: 'AUTO' } } } : {};
  const models = geminiModelInUse ? [geminiModelInUse, ...GEMINI_MODELS.filter(m => m !== geminiModelInUse)] : GEMINI_MODELS;
  let lastErr; const tried = [];
  const deadline = Date.now() + Number(process.env.LLM_STEP_BUDGET_MS || 75000);
  for (const model of models) {
    if (Date.now() > deadline) { tried.push('stopped: time budget used'); break; }
    const body = { systemInstruction: { parts: [{ text: system }] }, contents: buildContents(model), generationConfig: { temperature: 0.2, maxOutputTokens: 4096 }, ...decl };
    try {
      const json = await post(`${(process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/$/, '')}/v1beta/models/${model}:generateContent`, { 'x-goog-api-key': key }, body, { retries: 1 });
      geminiModelInUse = model;
      const cand = (json.candidates || [])[0];
      if (!cand || !cand.content) { const why = cand?.finishReason || json.promptFeedback?.blockReason || 'empty response'; return { text: `(The model returned no content: ${why}.)`, toolCalls: [], model, assistantMessage: { role: 'assistant', text: '' } }; }
      const parts = cand.content.parts || [];
      const toolCalls = parts.filter(p => p.functionCall).map((p, i) => ({ id: p.functionCall.id || `g_${Date.now()}_${i}`, name: p.functionCall.name, args: p.functionCall.args || {} }));
      const text = parts.filter(p => p.text && !p.thought).map(p => p.text).join('');
      return { text, toolCalls, model, assistantMessage: { role: 'assistant', text, toolCalls, raw: { provider: 'gemini', model, content: { role: 'model', parts } } } };
    } catch (e) {
      lastErr = e; tried.push(`${model}: ${e.status || 'network'}`);
      const missingModel = e.status === 404 || (e.status === 400 && /model/i.test(e.message) && /not (found|supported)/i.test(e.message));
      if (missingModel || TRANSIENT(e.status) || !e.status) continue; // overloaded / rate-limited / unknown model -> try the next free model
      throw e;
    }
  }
  if (lastErr) lastErr.message += ` (tried ${tried.join(', ')})`;
  throw lastErr;
}

// ---------------- Anthropic ----------------
async function anthropic({ system, messages, tools }) {
  const key = process.env.ANTHROPIC_API_KEY; if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
  const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
  const msgs = [];
  for (const m of messages) {
    if (m.role === 'user') msgs.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') msgs.push(m.raw && m.raw.provider === 'anthropic' ? { role: 'assistant', content: m.raw.content } : { role: 'assistant', content: m.text || '(no text)' });
    else if (m.role === 'tool') msgs.push({ role: 'user', content: m.results.map(r => ({ type: 'tool_result', tool_use_id: r.id, content: JSON.stringify(r.content), ...(r.isError ? { is_error: true } : {}) })) });
  }
  const json = await post(`${(process.env.ANTHROPIC_API_BASE || 'https://api.anthropic.com').replace(/\/$/, '')}/v1/messages`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    { model, max_tokens: 4096, temperature: 0.2, system, messages: msgs, tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })) });
  const content = json.content || [];
  const toolCalls = content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, args: b.input || {} }));
  const text = content.filter(b => b.type === 'text').map(b => b.text).join('');
  return { text, toolCalls, model, assistantMessage: { role: 'assistant', text, toolCalls, raw: { provider: 'anthropic', content } } };
}

// ---------------- OpenAI-compatible (OpenAI, Groq, OpenRouter, Together, local vLLM/Ollama) ----------------
async function openai({ system, messages, tools }) {
  const key = process.env.OPENAI_API_KEY; if (!key) throw new Error('OPENAI_API_KEY is not set');
  const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const msgs = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') msgs.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') msgs.push(m.raw && m.raw.provider === 'openai' ? m.raw.content : { role: 'assistant', content: m.text || '' });
    else if (m.role === 'tool') for (const r of m.results) msgs.push({ role: 'tool', tool_call_id: r.id, content: JSON.stringify(r.content) });
  }
  const json = await post(`${base}/chat/completions`, { authorization: `Bearer ${key}` },
    { model, temperature: 0.2, messages: msgs, tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) });
  const msg = json.choices?.[0]?.message || { role: 'assistant', content: '' };
  const toolCalls = (msg.tool_calls || []).map(tc => { let a = {}; try { a = JSON.parse(tc.function.arguments || '{}'); } catch (_) {} return { id: tc.id, name: tc.function.name, args: a }; });
  return { text: msg.content || '', toolCalls, model, assistantMessage: { role: 'assistant', text: msg.content || '', toolCalls, raw: { provider: 'openai', content: msg } } };
}

const ADAPTERS = { gemini, anthropic, openai };
function status() {
  return { provider: PROVIDER, configured: PROVIDER !== 'none' && !!ADAPTERS[PROVIDER] || PROVIDER === 'mock',
    model: PROVIDER === 'gemini' ? (geminiModelInUse || GEMINI_MODELS[0]) : PROVIDER === 'anthropic' ? (process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5') : PROVIDER === 'openai' ? (process.env.OPENAI_MODEL || 'gpt-4o-mini') : PROVIDER };
}
async function chat(args) {
  if (PROVIDER === 'mock') return require('./mock').chat(args); // deterministic scripted provider used by the automated tests
  const a = ADAPTERS[PROVIDER]; if (!a) throw Object.assign(new Error('No LLM provider configured. Set GEMINI_API_KEY (free at aistudio.google.com) or ANTHROPIC_API_KEY / OPENAI_API_KEY.'), { code: 'NO_LLM' });
  return a(args);
}
function _setProvider(p) { PROVIDER = p; geminiModelInUse = null; } // tests only
module.exports = { chat, status, _setProvider };
