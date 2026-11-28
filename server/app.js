const express = require('express');
const path = require('path');
const multer = require('multer');
const db = require('./db');
const A = require('./analytics');
const R = require('./rules');
const P = require('./plan');
const ops = require('./ops');
const agent = require('./copilot/agent');
const llm = require('./copilot/llm');
const tools = require('./copilot/tools');

const app = express();
app.use(express.json({ limit: '2mb' }));

// Optional shared password (HTTP Basic) for public deployments: set APP_PASSWORD.
if (process.env.APP_PASSWORD) {
  app.use((req, res, next) => {
    const h = req.headers.authorization || ''; const [, b64] = h.split(' ');
    const pass = b64 ? Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':') : '';
    if (pass === process.env.APP_PASSWORD) return next();
    res.set('WWW-Authenticate', 'Basic realm="CampusFest Growth Center"').status(401).send('Authentication required');
  });
}

let ready = null;
const ensureReady = () => (ready = ready || db.init().catch(e => { ready = null; throw e; }));
app.use('/api', async (req, res, next) => { try { await ensureReady(); next(); } catch (e) { res.status(500).json({ error: 'Database not reachable: ' + e.message }); } });

const wrap = fn => async (req, res) => { try { res.json(await fn(req, res)); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
async function asOfOf(req) { if (isDate(req.query.as_of)) return req.query.as_of; const ev = await A.getEvent(); return ev.history_end; }

app.get('/api/health', wrap(async () => ({ ok: true, llm: llm.status(), time: new Date().toISOString() })));

app.get('/api/meta', wrap(async () => {
  const ev = await A.getEvent(); const camps = await A.campaignsList(); const settings = await db.getSettings();
  const owners = (await db.q(`SELECT DISTINCT owner_name FROM (SELECT owner_name FROM v_campaigns UNION SELECT owner_name FROM tasks) x WHERE owner_name IS NOT NULL ORDER BY 1`)).rows.map(r => r.owner_name);
  const targets = (await db.q('SELECT * FROM targets ORDER BY effective_at')).rows;
  return { event: ev, campaigns: camps, settings, owners, targets, llm: llm.status() };
}));

app.get('/api/snapshot', wrap(async req => {
  const asOf = await asOfOf(req); const s = await A.snapshot(asOf); const dx = R.diagnose(s);
  return { ...s, diagnosis: dx, reallocation: R.reallocation(s, dx) };
}));

app.get('/api/series/weekly', wrap(async req => A.weeklyByCampaign(await asOfOf(req))));
app.get('/api/campaign/:id/series', wrap(async req => {
  const asOf = await asOfOf(req); const d = await A.dailySeries(asOf, req.params.id); return { daily: d, weekly: A.weekly(d) };
}));

// ---- campaigns ----
app.post('/api/campaigns', wrap(async req => ops.createCampaign(req.body)));
app.patch('/api/campaigns/:id', wrap(async req => ops.updateCampaign(req.params.id, req.body)));

// ---- tasks ----
app.get('/api/tasks', wrap(async req => ops.listTasks(req.query)));
app.post('/api/tasks', wrap(async req => ops.createTask(req.body)));
app.patch('/api/tasks/:id', wrap(async req => ops.updateTask(req.params.id, req.body)));
app.delete('/api/tasks/:id', wrap(async req => { await ops.deleteTask(req.params.id); return { ok: true }; }));

// ---- decisions ----
app.get('/api/decisions', wrap(async () => (await db.q(`SELECT d.*, c.campaign_name FROM decisions d LEFT JOIN v_campaigns c USING (campaign_id) ORDER BY d.id DESC`)).rows));
app.post('/api/decisions', wrap(async req => ops.logDecision(req.body)));

// ---- settings (thresholds, assumptions, capacity) ----
app.put('/api/settings/:key', wrap(async req => {
  const key = req.params.key; if (!['thresholds', 'assumptions', 'capacity'].includes(key)) throw new Error('unknown settings key');
  const cur = (await db.getSettings())[key]; const next = { ...cur };
  for (const [k, v] of Object.entries(req.body || {})) { if (!(k in cur)) continue; next[k] = typeof cur[k] === 'number' ? Number(v) : v; if (typeof cur[k] === 'number' && !Number.isFinite(next[k])) throw new Error(`${k} must be a number`); }
  await db.q(`INSERT INTO settings(key,value,updated_at) VALUES ($1,$2,now()) ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()`, [key, JSON.stringify(next)]);
  await db.audit('user', 'update', 'settings', key, next); return next;
}));

// ---- raw data editing ----
app.get('/api/data/:table', wrap(async req => ops.listRows(req.params.table, req.query)));
app.post('/api/data/:table', wrap(async req => ops.upsertRow(req.params.table, req.body)));
app.delete('/api/data/:table/:row', wrap(async req => { await ops.deleteRow(req.params.table, req.params.row); return { ok: true }; }));
app.get('/api/audit', wrap(async () => (await db.q('SELECT * FROM audit_log ORDER BY id DESC LIMIT 200')).rows));

// ---- dataset management ----
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
app.post('/api/dataset/reset', wrap(async () => { await db.init({ force: true }); return { ok: true, message: 'Original dataset reloaded; tasks/plan/settings reset to defaults.' }; }));
app.post('/api/dataset/upload', upload.single('file'), wrap(async req => {
  if (!req.file) throw new Error('Attach an .xlsx file with the same sheets as the original dataset.');
  const data = db.readWorkbook(req.file.buffer);
  await db.loadSource(data, { resetOperational: req.query.reset_ops === '1' });
  return { ok: true, rows: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v.length])) };
}));
app.get('/api/dataset/original', (req, res) => res.download(path.join(__dirname, '..', 'data', 'attendee_dataset.xlsx'), 'CampusFest_2025_Attendee_Dataset.xlsx'));

// ---- 2027 plan model ----
app.get('/api/plan', wrap(async req => {
  let ov = {}; if (req.query.overrides) ov = JSON.parse(req.query.overrides);
  const res = P.scenario(req.query.scenario || 'base', ov);
  return { ...res, monte_carlo: P.monteCarlo(res.params, 4000), contributions: P.contributions(res.params), ranges: P.RANGES, notes: P.ASSUMPTION_NOTES, base: P.BASE, stretch: P.STRETCH, calibration_2025: P.C25 };
}));

// ---- AI copilot ----
app.get('/api/copilot/status', wrap(async () => llm.status()));
app.get('/api/copilot/dictionary', wrap(async () => tools.dataDictionary()));
app.post('/api/copilot/ask', wrap(async req => {
  const { message, thread_id, as_of } = req.body || {};
  if (!message || !String(message).trim()) throw new Error('message required');
  const asOf = isDate(as_of) ? as_of : (await A.getEvent()).history_end;
  return agent.ask({ threadId: thread_id || null, message: String(message).slice(0, 4000), asOf });
}));
app.get('/api/copilot/threads', wrap(async () => (await db.q('SELECT t.id, t.title, t.created_at, count(m.id) n FROM chat_threads t LEFT JOIN chat_messages m ON m.thread_id=t.id GROUP BY t.id ORDER BY t.id DESC LIMIT 30')).rows));
app.get('/api/copilot/threads/:id', wrap(async req => {
  const msgs = (await db.q('SELECT id, role, content, created_at FROM chat_messages WHERE thread_id=$1 ORDER BY id', [req.params.id])).rows;
  const pend = (await db.q('SELECT id, kind, payload, summary, status, result FROM pending_actions WHERE thread_id=$1', [req.params.id])).rows;
  return { id: Number(req.params.id), messages: msgs, actions: pend };
}));
app.post('/api/actions/:id/:verb(confirm|reject)', wrap(async req => {
  const a = (await db.q('SELECT * FROM pending_actions WHERE id=$1', [req.params.id])).rows[0];
  if (!a) throw new Error('No such action'); if (a.status !== 'pending') throw new Error(`Action already ${a.status}`);
  let result = null, status = 'rejected';
  if (req.params.verb === 'confirm') { result = await ops.executeAction(a.kind, a.payload); status = 'executed'; }
  await db.q('UPDATE pending_actions SET status=$2, result=$3, resolved_at=now() WHERE id=$1', [a.id, status, JSON.stringify(result)]);
  if (a.thread_id) await db.q('INSERT INTO chat_messages(thread_id, role, content) VALUES ($1,$2,$3)', [a.thread_id, 'system_note',
    JSON.stringify({ text: status === 'executed' ? `User CONFIRMED action #${a.id} (${a.kind}): ${a.summary}. Result: ${JSON.stringify(result).slice(0, 400)}` : `User REJECTED action #${a.id} (${a.kind}): ${a.summary}.` })]);
  return { id: a.id, status, result };
}));

app.use(express.static(path.join(__dirname, '..', 'public')));
app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

module.exports = { app, ensureReady };
