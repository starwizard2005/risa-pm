// The AI Growth Analyst: a tool-using agent loop over live application data.
const { q } = require('../db');
const llm = require('./llm');
const T = require('./tools');
const A = require('../analytics');

const MAX_STEPS = 8;

function shrink(obj, max = 14000) {
  let s = JSON.stringify(obj); if (s.length <= max) return obj;
  const clone = JSON.parse(s);
  const cut = o => { if (Array.isArray(o)) { return o.length > 40 ? [...o.slice(0, 40).map(cut), { _truncated: `${o.length - 40} more rows omitted` }] : o.map(cut); }
    if (o && typeof o === 'object') { for (const k of Object.keys(o)) o[k] = cut(o[k]); } return o; };
  const c = cut(clone); s = JSON.stringify(c);
  return s.length <= max ? c : { _truncated: true, preview: s.slice(0, max) };
}

async function systemPrompt(asOf) {
  const ev = await A.getEvent(); const camps = await A.campaignsList();
  const phase = asOf < ev.event_starts_at.slice(0, 10) ? 'BEFORE the event (outcomes unknown)' : asOf <= ev.event_ends_at.slice(0, 10) ? 'DURING the event' : 'AFTER the event (final outcomes known)';
  return `You are the AI Growth Analyst embedded in the CampusFest Growth Center - the command center for the attendee-growth campaign (Challenge A: maximise unique verified external visitors).

DATA YOU WORK WITH (via tools only):
- CampusFest 2025 records (synthetic, provided dataset): ${ev.event_name}, event ${ev.event_starts_at} to ${ev.event_ends_at} IST; records ${ev.history_start} to ${ev.history_end}. Campaign activity, identified people, interactions, registrations, registration status history, check-ins, targets and budget.
- Management data the team edits: campaign plan (status, planned budget), tasks, decisions, thresholds/assumptions.
- A planning model for CampusFest 2027 in Bengaluru (run_plan_scenario). Its outputs are ASSUMPTION-DRIVEN FORECASTS, never observed data.
Campaigns: ${camps.map(c => `${c.campaign_id}=${c.campaign_name} (${c.channel}, owner ${c.owner_name || 'n/a'}, plan ${c.plan_status})`).join('; ')}.

CURRENT CONTEXT: the dashboard date selector is ${asOf}, which is ${phase}. Treat "now/today/currently/so far" as ${asOf} unless the user names another date. If the user asks about outcomes after ${asOf} (e.g. attendance before the event), say they are not known as of this date and offer to answer for a later date - do not leak later data.

NON-NEGOTIABLE RULES
1. Every number you state must come from a tool result in this conversation (or the calculate tool for arithmetic on those numbers). Never use general knowledge or invent metrics, benchmarks or names. If you compute a ratio, difference, share or projection, call calculate.
2. Separate clearly: **Evidence** (observed data, with the tool + as-of date), **Interpretation** (your reasoning), **Assumption** (priors, plan-model levers, thresholds). Correlation is not causation; campaign attribution is a recorded first-touch source, not proof of incremental impact; summed daily reach is not unique people; anonymous form starts are not people.
3. If the data cannot answer the question, say so plainly in the first sentence, name the missing data, and offer the closest proxy the data does support. Things NOT in the data: ${T.NOT_IN_DATA.join('; ')}.
4. If evidence is thin (e.g. fewer than ~15 registrations, a single week, lumpy spend postings), say so and lower your confidence.
5. Execution: to create/update a task, change a campaign's status/budget or log a decision, call propose_action. It only creates a pending proposal; the user must click Confirm. Never claim an action was done unless a message says it was confirmed. Propose at most 3 actions at a time and ask before proposing more.
6. Population rules: only person_type='external' counts; visitors = admitted AND verified check-ins (distinct people); latest status version per registration; duplicates already removed in v_* views.
7. Answer style: lead with the direct answer in 1-2 sentences, then the supporting numbers (a compact markdown table is fine), then a short recommendation or next step when relevant. Use INR with Indian digit grouping. End with a one-line "Sources:" listing the tools and as-of dates used. Be concise - no filler.
8. For "what should we do" questions give: the decision (scale/change/stop/hold), the data reason vs the threshold, the main risk / what would change your mind, and offer to create a task.
9. For SQL (query_database): apply the as-of cutoff (col < 'YYYY-MM-DD'::date + 1), filter external people, use the v_* views. If a query errors, fix it and retry once.

${T.SCHEMA_DOC}`;
}

async function loadHistory(threadId) {
  const r = await q('SELECT role, content FROM chat_messages WHERE thread_id=$1 ORDER BY id DESC LIMIT 16', [threadId]);
  return r.rows.reverse().map(m => m.role === 'user' ? { role: 'user', text: m.content.text } : m.role === 'system_note' ? { role: 'user', text: `[System note] ${m.content.text}` } : { role: 'assistant', text: m.content.text || '' })
    .filter(m => m.text);
}

async function ask({ threadId, message, asOf }) {
  if (!threadId) { const t = await q('INSERT INTO chat_threads(title) VALUES ($1) RETURNING id', [String(message).slice(0, 80)]); threadId = t.rows[0].id; }
  const history = await loadHistory(threadId);
  await q('INSERT INTO chat_messages(thread_id, role, content) VALUES ($1,$2,$3)', [threadId, 'user', JSON.stringify({ text: message, as_of: asOf })]);
  const ctx = { asOf, threadId, pending: [] };
  const system = await systemPrompt(asOf);
  const messages = [...history, { role: 'user', text: message }];
  const trace = []; let final = ''; let model = null;
  try {
    const started = Date.now(); const BUDGET = Number(process.env.ANSWER_BUDGET_MS || 110000);
    for (let step = 0; step < MAX_STEPS; step++) {
      if (Date.now() - started > BUDGET) { final = `The AI provider is responding very slowly right now, so I stopped after ${Math.round((Date.now() - started) / 1000)}s. ` + (trace.length ? `I did retrieve data (${trace.map(t => t.tool).join(', ')}) - expand Evidence below. ` : '') + 'Please ask again in a minute.'; break; }
      const res = await llm.chat({ system, messages, tools: T.TOOL_DEFS }); model = res.model || model;
      messages.push(res.assistantMessage);
      if (!res.toolCalls.length) { final = res.text; break; }
      const results = [];
      for (const tc of res.toolCalls) {
        const t0 = Date.now(); let content, isError = false;
        try { content = shrink(await T.execute(tc.name, tc.args, ctx)); } catch (e) { content = { error: e.message }; isError = true; }
        trace.push({ tool: tc.name, args: tc.args, ms: Date.now() - t0, error: isError ? content.error : undefined, result: content });
        results.push({ id: tc.id, name: tc.name, content, isError });
      }
      messages.push({ role: 'tool', results });
      if (step === MAX_STEPS - 1) final = res.text || 'I reached my tool-call limit before finishing. Here is what I found so far - please narrow the question.';
    }
  } catch (e) {
    final = e.code === 'NO_LLM' ? `AI provider not configured: ${e.message}` : `The AI provider returned an error: ${e.message}. Your data and dashboard are unaffected; please retry in a moment.`;
    trace.push({ tool: 'llm', error: e.message });
  }
  const content = { text: final, trace, pending: ctx.pending, model, as_of: asOf, provider: llm.status().provider };
  const ins = await q('INSERT INTO chat_messages(thread_id, role, content) VALUES ($1,$2,$3) RETURNING id', [threadId, 'assistant', JSON.stringify(content)]);
  return { thread_id: threadId, message_id: ins.rows[0].id, ...content };
}

module.exports = { ask, systemPrompt };
