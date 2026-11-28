// End-to-end tests: node test/run_tests.js  (needs DATABASE_URL or local Postgres; reseeds the database!)
process.env.LLM_PROVIDER = process.env.LLM_PROVIDER || 'gemini';
const http = require('http');
const assert = require('assert');
const db = require('../server/db');
const A = require('../server/analytics');
const R = require('../server/rules');
const P = require('../server/plan');
const T = require('../server/copilot/tools');
const ops = require('../server/ops');
let pass = 0, fail = 0;
async function test(name, fn) { try { await fn(); pass++; console.log('  ✓', name); } catch (e) { fail++; console.log('  ✗', name, '\n     ', e.message); } }

// Fake LLM servers capture requests and replay scripted responses.
function fakeServer(handler) { return new Promise(res => { const reqs = []; const s = http.createServer((req, r) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { const body = JSON.parse(b || '{}'); reqs.push({ url: req.url, headers: req.headers, body }); const out = handler(body, reqs.length, req); if (out.hang) return; r.writeHead(out.status || 200, { 'content-type': 'application/json' }); r.end(JSON.stringify(out.json)); }); }); s.listen(0, () => res({ server: s, reqs, url: `http://127.0.0.1:${s.address().port}` })); }); }

(async () => {
  console.log('Seeding original dataset...'); await db.init({ force: true });

  console.log('\n[1] Snapshot correctness (values cross-checked with an independent pandas computation)');
  const fin = await A.snapshot('2025-04-20');
  await test('final totals', () => { assert.deepStrictEqual([fin.totals.identified, fin.totals.registered, fin.totals.confirmed, fin.totals.visitors, fin.totals.spend], [3625, 2800, 2500, 2050, 274000]); });
  await test('status mix final', () => assert.deepStrictEqual(fin.status_mix, { confirmed: 2500, cancelled: 183, waitlisted: 88, interested: 29 }));
  await test('visitors by campaign + walk-ins', () => { const m = Object.fromEntries(fin.campaigns.map(c => [c.campaign_id, c.visitors])); assert.deepStrictEqual(m, { C01: 390, C02: 340, C03: 175, C04: 385, C05: 275, C06: 195, C07: 165, WALKIN: 125 }); });
  await test('visitors by day (repeat admissions count once per day)', () => assert.deepStrictEqual(fin.data_quality.visitors_by_day.map(d => d.visitors), [1430, 1345]));
  await test('duplicates removed', () => assert.deepStrictEqual(fin.data_quality.duplicates_removed, { checkins_dupes: 20, history_dupes: 4, daily_dupes: 2 }));
  await test('targets: revised plan in effect at end', () => { assert.strictEqual(fin.target.version, 'Attendee revised plan'); assert.strictEqual(fin.target.visitors.goal, 2200); });
  const mid = await A.snapshot('2025-03-15');
  await test('mid-campaign 2025-03-15', () => { assert.deepStrictEqual([mid.totals.identified, mid.totals.registered, mid.totals.spend, mid.totals.visitors], [2393, 1562, 189575, 0]); });
  const early = await A.snapshot('2025-03-14');
  await test('target version switches on 2025-03-15 (launch plan before)', () => { assert.strictEqual(early.target.version, 'Attendee launch plan'); assert.strictEqual(early.target.budget.budget, 240000); });
  const eve = await A.snapshot('2025-04-11');
  await test('no leakage: no visitors on event eve; statuses final', () => { assert.strictEqual(eve.totals.visitors, 0); assert.strictEqual(eve.phase, 'pre_event'); assert.strictEqual(eve.totals.spend, 276500); });
  await test('day-1 snapshot only counts day-1 visitors', async () => { const d1 = await A.snapshot('2025-04-12'); assert.strictEqual(d1.totals.visitors, 1430); assert.strictEqual(d1.phase, 'during_event'); });
  await test('before any activity', async () => { const s = await A.snapshot('2025-01-15'); assert.strictEqual(s.totals.registered, 0); assert.strictEqual(s.totals.spend, 0); });

  console.log('\n[2] Rules engine');
  await test('final: Paid Social & Creators STOP, College/Referrals/Organic/Community SCALE', () => { const d = Object.fromEntries(R.diagnose(fin).recommendations.map(r => [r.campaign_id, r.decision])); assert.strictEqual(d.C02, 'STOP'); assert.strictEqual(d.C03, 'STOP'); for (const c of ['C04', 'C05', 'C06', 'C07']) assert.strictEqual(d[c], 'SCALE'); });
  await test('thin evidence never produces STOP (College on 2025-03-08)', async () => { const s = await A.snapshot('2025-03-08'); const r = R.diagnose(s).recommendations.find(x => x.campaign_id === 'C04'); assert.notStrictEqual(r.decision, 'STOP'); });
  await test('reallocation caps recipients', () => { const ra = R.reallocation(mid, R.diagnose(mid)); for (const g of ra.gains) assert.ok(g.amount_inr <= g.cap_inr); });
  await test('threshold edit changes decisions', async () => { await db.q(`UPDATE settings SET value = value || '{"stop_cpr_ratio": 5, "change_cpr_ratio": 4}' WHERE key='thresholds'`); const s = await A.snapshot('2025-04-20'); const d = R.diagnose(s).recommendations.find(x => x.campaign_id === 'C03'); assert.notStrictEqual(d.decision, 'STOP'); await db.q(`UPDATE settings SET value = value || '{"stop_cpr_ratio": 2, "change_cpr_ratio": 1.25}' WHERE key='thresholds'`); });

  console.log('\n[3] Changed data flows through analytics');
  await test('adding a spend row updates totals and campaign CPR', async () => {
    const row = await ops.upsertRow('daily_marketing', { campaign_id: 'C02', activity_date: '2025-03-10', impressions: 1000, clicks: 50, reported_reach: 800, landing_page_sessions: 40, registration_starts: 10, marketing_spend_inr: 10000, platform: 'test' });
    const s = await A.snapshot('2025-04-20'); assert.strictEqual(s.totals.spend, 284000); assert.strictEqual(s.campaigns.find(c => c.campaign_id === 'C02').spend, 103000);
    const s0 = await A.snapshot('2025-03-09'); assert.strictEqual(s0.campaigns.find(c => c.campaign_id === 'C02').spend, fin.campaigns.find(c => c.campaign_id === 'C02').spend - (await db.q(`SELECT sum(marketing_spend_inr) s FROM v_daily WHERE campaign_id='C02' AND activity_date>'2025-03-09' AND platform<>'test'`)).rows[0].s);
    await ops.deleteRow('daily_marketing', row._row); const s2 = await A.snapshot('2025-04-20'); assert.strictEqual(s2.totals.spend, 274000);
  });
  await test('editing a target changes goal attainment', async () => { const r = (await db.q(`SELECT _row FROM targets WHERE target_version='Attendee revised plan'`)).rows[0]; await ops.upsertRow('targets', { _row: r._row, unique_external_visitors_goal: 2000 }); const s = await A.snapshot('2025-04-20'); assert.strictEqual(s.target.visitors.goal, 2000); await ops.upsertRow('targets', { _row: r._row, unique_external_visitors_goal: 2200 }); });
  await test('changing a check-in to unverified removes the visitor', async () => { const r = (await db.q(`SELECT _row, person_id FROM checkins WHERE person_id='E0003'`)).rows; for (const x of r) await ops.upsertRow('checkins', { _row: x._row, verification: 'unverified' }); const s = await A.snapshot('2025-04-20'); assert.strictEqual(s.totals.visitors, 2049); for (const x of r) await ops.upsertRow('checkins', { _row: x._row, verification: 'verified' }); });
  await test('pausing a campaign is persisted', async () => { await ops.updateCampaign('C03', { campaign_status: 'paused', planned_budget_inr: 20000 }); const c = (await A.campaignsList()).find(x => x.campaign_id === 'C03'); assert.strictEqual(c.plan_status, 'paused'); assert.strictEqual(Number(c.planned_budget_inr), 20000); });

  console.log('\n[4] Task management + validation');
  await test('create/update/delete task', async () => { const t = await ops.createTask({ title: 'Test', campaign_id: 'c04', due_date: '2025-03-01', priority: 'high' }); assert.strictEqual(t.campaign_id, 'C04'); const u = await ops.updateTask(t.id, { status: 'done' }); assert.strictEqual(u.status, 'done'); await ops.deleteTask(t.id); });
  await test('rejects bad input', async () => { await assert.rejects(ops.createTask({ title: '' })); await assert.rejects(ops.createTask({ title: 'x', campaign_id: 'C99' })); await assert.rejects(ops.createTask({ title: 'x', due_date: '13/03/2025' })); await assert.rejects(ops.updateCampaign('C01', { campaign_status: 'exploded' })); });

  console.log('\n[5] Copilot tools');
  const ctx = { asOf: '2025-03-15', pending: [] };
  await test('query_database is read-only', async () => { await assert.rejects(T.execute('query_database', { sql: 'DELETE FROM tasks' }, ctx)); await assert.rejects(T.execute('query_database', { sql: 'SELECT 1; DROP TABLE tasks' }, ctx)); await assert.rejects(T.execute('query_database', { sql: "WITH x AS (DELETE FROM tasks RETURNING *) SELECT * FROM x" }, ctx)); });
  await test('query_database answers an ad-hoc question', async () => { const r = await T.execute('query_database', { sql: "SELECT count(DISTINCT c.person_id) n FROM v_checkins c JOIN v_people p USING(person_id) WHERE p.person_type='external' AND result='admitted' AND verification='verified' AND source='manual' AND person_id NOT IN (SELECT person_id FROM v_checkins WHERE source='scanner' AND result='admitted' AND verification='verified')" }, ctx); assert.strictEqual(r.rows[0].n, 165); });
  await test('calculate is exact and sandboxed', async () => { const r = await T.execute('calculate', { expression: '(2200-2050)/2200' }, ctx); assert.strictEqual(r.result, 0.068182); await assert.rejects(T.execute('calculate', { expression: 'import({}, {})' }, ctx)); await assert.rejects(T.execute('calculate', { expression: 'evaluate("1+1")' }, ctx)); });
  await test('get_overview honours as_of', async () => { const r = await T.execute('get_overview', {}, ctx); assert.strictEqual(r.totals.registered, 1562); assert.strictEqual(r.phase, 'pre_event'); });
  await test('windowed campaign metrics', async () => { const r = await T.execute('get_campaign_metrics', { window_days: 7, campaign_ids: ['C04'] }, { asOf: '2025-04-06', pending: [] }); assert.strictEqual(r.campaigns.length, 1); assert.ok(r.campaigns[0].registered > 0); });
  await test('propose_action validates and stays pending', async () => { const c2 = { asOf: '2025-03-15', pending: [] }; await assert.rejects(T.execute('propose_action', { kind: 'create_task', summary: 'x', title: 'y', campaign_id: 'C42' }, c2)); const r = await T.execute('propose_action', { kind: 'update_campaign', summary: 'pause', campaign_id: 'C03', campaign_status: 'paused' }, c2); assert.strictEqual(r.status, 'awaiting_user_confirmation'); });
  await test('plan scenario replay reproduces 2025', async () => { const r = await T.execute('run_plan_scenario', { scenario: 'replay_2025' }, ctx); assert.ok(Math.abs(r.totals.att - 2050) < 1); });
  await test('data dictionary lists what is not in the data', async () => { const r = await T.execute('get_data_dictionary', {}, ctx); assert.ok(r.not_in_data.some(x => /gender/.test(x))); });

  console.log('\n[6] LLM adapters against fake provider servers');
  const llm = require('../server/copilot/llm'); const agent = require('../server/copilot/agent');
  // Gemini: first call -> functionCall (with thought signature), second -> text. Verify echo + functionResponse.
  const g = await fakeServer((body, n) => n === 1 ? { json: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'get_overview', args: { as_of: '2025-03-15' } }, thoughtSignature: 'SIG123' }] } }] } }
    : { json: { candidates: [{ content: { role: 'model', parts: [{ text: 'Registrations are **1,562**. Sources: get_overview (2025-03-15)' }] } }] } });
  process.env.GEMINI_API_KEY = 'test'; process.env.GEMINI_API_BASE = g.url; process.env.GEMINI_MODEL = 'gemini-test'; llm._setProvider('gemini');
  const ga = await agent.ask({ message: 'How many registrations so far?', asOf: '2025-03-15' });
  await test('gemini: tool loop + final text', () => { assert.match(ga.text, /1,562/); assert.strictEqual(ga.trace[0].tool, 'get_overview'); });
  await test('gemini: request shape (system, tools, echoed signature, functionResponse)', () => {
    const b1 = g.reqs[0].body, b2 = g.reqs[1].body; assert.ok(b1.systemInstruction.parts[0].text.includes('NON-NEGOTIABLE')); assert.strictEqual(g.reqs[0].headers['x-goog-api-key'], 'test');
    const decl = b1.tools[0].functionDeclarations; assert.ok(decl.find(d => d.name === 'query_database').parameters.required.includes('sql')); assert.ok(!('parameters' in decl.find(d => d.name === 'get_data_dictionary')));
    assert.ok(!JSON.stringify(decl).includes('additionalProperties'));
    const echoed = b2.contents[b2.contents.length - 2]; assert.strictEqual(echoed.role, 'model'); assert.strictEqual(echoed.parts[0].thoughtSignature, 'SIG123');
    const fr = b2.contents[b2.contents.length - 1].parts[0].functionResponse; assert.strictEqual(fr.name, 'get_overview'); assert.strictEqual(fr.response.result.totals.registered, 1562);
  });
  await test('gemini: model fallback on 404', async () => { const g2 = await fakeServer((b, n, req) => req.url.includes('bad-model') ? { status: 404, json: { error: { message: 'models/bad-model is not found' } } } : { json: { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] } });
    process.env.GEMINI_API_BASE = g2.url; process.env.GEMINI_MODEL = 'bad-model'; delete require.cache[require.resolve('../server/copilot/llm')]; const l2 = require('../server/copilot/llm'); const r = await l2.chat({ system: 's', messages: [{ role: 'user', text: 'hi' }], tools: [] }); assert.strictEqual(r.text, 'ok'); assert.notStrictEqual(r.model, 'bad-model'); g2.server.close(); });
  await test('gemini: overloaded model (503) falls back to the next model with bypass signature', async () => {
    process.env.LLM_RETRY_MS = '10';
    const g3 = await fakeServer((b, n, req) => {
      if (req.url.includes('busy-model')) return n === 1 ? { json: { candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'calculate', args: { expression: '1+1' } }, thoughtSignature: 'SIG_BUSY' }] } }] } } : { status: 503, json: { error: { message: 'This model is currently experiencing high demand.' } } };
      return { json: { candidates: [{ content: { role: 'model', parts: [{ text: 'fallback ok' }] } }] } };
    });
    process.env.GEMINI_API_BASE = g3.url; process.env.GEMINI_MODEL = 'busy-model';
    delete require.cache[require.resolve('../server/copilot/llm')]; delete require.cache[require.resolve('../server/copilot/agent')];
    const ag = require('../server/copilot/agent'); const r = await ag.ask({ message: 'x', asOf: '2025-04-20' });
    assert.strictEqual(r.text, 'fallback ok'); const fb = g3.reqs.find(q => !q.url.includes('busy-model'));
    const echoed = fb.body.contents.find(c => c.role === 'model'); assert.strictEqual(echoed.parts[0].thoughtSignature, 'skip_thought_signature_validator');
    g3.server.close(); process.env.GEMINI_MODEL = 'gemini-test';
    delete require.cache[require.resolve('../server/copilot/llm')]; delete require.cache[require.resolve('../server/copilot/agent')];
  });
  await test('gemini: a hanging model times out and the next model answers', async () => {
    process.env.LLM_TIMEOUT_MS = '300';
    const g4 = await fakeServer((b, n, req) => req.url.includes('hang-model') ? { hang: true } : { json: { candidates: [{ content: { role: 'model', parts: [{ text: 'fast model ok' }] } }] } });
    process.env.GEMINI_API_BASE = g4.url; process.env.GEMINI_MODEL = 'hang-model';
    delete require.cache[require.resolve('../server/copilot/llm')]; delete require.cache[require.resolve('../server/copilot/agent')];
    const t0 = Date.now(); const r = await require('../server/copilot/agent').ask({ message: 'x', asOf: '2025-04-20' });
    assert.strictEqual(r.text, 'fast model ok'); assert.ok(Date.now() - t0 < 5000);
    g4.server.closeAllConnections && g4.server.closeAllConnections(); g4.server.close(); delete process.env.LLM_TIMEOUT_MS; process.env.GEMINI_MODEL = 'gemini-test';
    delete require.cache[require.resolve('../server/copilot/llm')]; delete require.cache[require.resolve('../server/copilot/agent')];
  });
  await test('gemini: follow-up keeps conversation history', async () => { process.env.GEMINI_API_BASE = g.url; await agent.ask({ threadId: ga.thread_id, message: 'And how does that compare with the goal?', asOf: '2025-03-15' }); const last = g.reqs[g.reqs.length - 1].body; const texts = last.contents.filter(c => c.role === 'user').map(c => (c.parts[0] || {}).text).filter(Boolean); assert.ok(texts.includes('How many registrations so far?')); assert.ok(texts.includes('And how does that compare with the goal?')); });
  g.server.close();
  // Anthropic
  const an = await fakeServer((body, n) => n === 1 ? { json: { content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'tu_1', name: 'propose_action', input: { kind: 'create_task', summary: 'Pause creators', title: 'Pause Creator Partners', campaign_id: 'C03', due_date: '2025-03-18', priority: 'high' } }] } }
    : { json: { content: [{ type: 'text', text: 'I drafted a task - please click Confirm.' }] } });
  process.env.ANTHROPIC_API_KEY = 'k'; process.env.ANTHROPIC_API_BASE = an.url; llm._setProvider('anthropic');
  const aa = await agent.ask({ message: 'Create a task to pause creators', asOf: '2025-03-15' });
  await test('anthropic: tool_use -> tool_result round trip and pending action', () => { const b2 = an.reqs[1].body; const last = b2.messages[b2.messages.length - 1]; assert.strictEqual(last.content[0].type, 'tool_result'); assert.strictEqual(last.content[0].tool_use_id, 'tu_1'); assert.strictEqual(b2.messages[b2.messages.length - 2].content[1].type, 'tool_use'); assert.strictEqual(aa.pending.length, 1); assert.strictEqual(an.reqs[0].headers['anthropic-version'], '2023-06-01'); });
  await test('confirmation executes the action exactly once', async () => { const id = aa.pending[0].id; const before = (await ops.listTasks()).length; const a = (await db.q('SELECT * FROM pending_actions WHERE id=$1', [id])).rows[0]; assert.strictEqual(a.status, 'pending'); await ops.executeAction(a.kind, a.payload); await db.q(`UPDATE pending_actions SET status='executed' WHERE id=$1`, [id]); assert.strictEqual((await ops.listTasks()).length, before + 1); });
  an.server.close();
  // OpenAI-compatible
  const oa = await fakeServer((body, n) => n === 1 ? { json: { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'calculate', arguments: '{"expression":"274000/2050"}' } }] } }] } }
    : { json: { choices: [{ message: { role: 'assistant', content: 'About INR 133.7 per visitor.' } }] } });
  process.env.OPENAI_API_KEY = 'k'; process.env.OPENAI_BASE_URL = oa.url; llm._setProvider('openai');
  const oo = await agent.ask({ message: 'Cost per visitor?', asOf: '2025-04-20' });
  await test('openai-compatible: tool_calls -> tool messages', () => { const b2 = oa.reqs[1].body; const t = b2.messages[b2.messages.length - 1]; assert.strictEqual(t.role, 'tool'); assert.strictEqual(t.tool_call_id, 'call_1'); assert.strictEqual(JSON.parse(t.content).result, 133.658537); assert.match(oo.text, /133\.7/); });
  oa.server.close();
  await test('provider errors are reported, not thrown', async () => { process.env.OPENAI_BASE_URL = 'http://127.0.0.1:9'; const r = await agent.ask({ message: 'hi', asOf: '2025-04-20' }); assert.match(r.text, /AI provider returned an error/); });

  console.log('\n[7] Planning model');
  await test('JS model base/stretch', () => { assert.strictEqual(Math.round(P.scenario('base').totals.att), 2753); assert.strictEqual(Math.round(P.scenario('stretch').totals.att), 3870); assert.ok(P.scenario('base').totals.spend <= 300000); });

  console.log(`\n${pass} passed, ${fail} failed`);
  await db.init({ force: true }); await db.pool.end(); process.exit(fail ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
