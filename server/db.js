// Database layer: Postgres (local, Supabase, Neon, Render...). DATABASE_URL selects the server.
const { Pool, types } = require('pg');
const path = require('path');
const XLSX = require('xlsx');

// Return DATE / TIMESTAMP columns as plain strings (no JS timezone shifting). All source times are IST wall-clock.
types.setTypeParser(1082, v => v);           // date
types.setTypeParser(1114, v => v.replace(' ', 'T')); // timestamp without tz
types.setTypeParser(1700, v => Number(v));   // numeric -> number
types.setTypeParser(20, v => Number(v));     // bigint (count) -> number

const connectionString = process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/growth';
const useSSL = /supabase|neon|render|amazonaws|sslmode=require/.test(connectionString) && !/localhost|127\.0\.0\.1/.test(connectionString);
const pool = new Pool({ connectionString, ssl: useSSL ? { rejectUnauthorized: false } : false, max: Number(process.env.PG_POOL_MAX || 5) });

const q = (text, params) => pool.query(text, params);
// Analytics queries: CTE row estimates are poor, so the planner picks nested loops (O(n^2)). Hash joins are always right here.
async function qa(text, params) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query('SET LOCAL enable_nestloop = off'); const r = await c.query(text, params); await c.query('COMMIT'); return r; }
  catch (e) { try { await c.query('ROLLBACK'); } catch (_) {} throw e; } finally { c.release(); }
}

// ---------- Source tables (faithful copies of the workbook sheets) ----------
// Each gets an internal _row id so exact duplicate source rows (import retries) can be stored and edited.
const SOURCE = {
  event:        { sheet: 'Event', cols: { event_name: 'text', history_start: 'date', history_end: 'date', event_starts_at: 'timestamp', event_ends_at: 'timestamp', timezone: 'text', currency: 'text', fictional: 'boolean' } },
  targets:      { sheet: 'Targets', cols: { effective_at: 'timestamp', identified_external_people_goal: 'numeric', registration_goal: 'numeric', unique_external_visitors_goal: 'numeric', marketing_budget_inr: 'numeric', target_version: 'text' } },
  campaigns:    { sheet: 'Campaigns', cols: { campaign_name: 'text', channel: 'text', target_audience: 'text', objective: 'text', owner_name: 'text', created_at: 'timestamp', planned_start_at: 'timestamp', planned_end_at: 'timestamp', campaign_id: 'text', owner_id: 'text' } },
  daily_marketing: { sheet: 'Daily Marketing', cols: { campaign_name: 'text', owner_name: 'text', activity_date: 'date', impressions: 'numeric', clicks: 'numeric', reported_reach: 'numeric', landing_page_sessions: 'numeric', registration_starts: 'numeric', marketing_spend_inr: 'numeric', platform: 'text', activity_id: 'text', campaign_id: 'text', owner_id: 'text' } },
  people:       { sheet: 'People', cols: { person_name: 'text', person_type: 'text', first_seen_at: 'timestamp', first_touch_source: 'text', first_campaign_name: 'text', owner_name: 'text', person_id: 'text', first_campaign_id: 'text', owner_id: 'text' } },
  interactions: { sheet: 'Interest and Engagement', cols: { person_name: 'text', campaign_name: 'text', owner_name: 'text', occurred_at: 'timestamp', event_type: 'text', detail: 'text', interaction_id: 'text', person_id: 'text', campaign_id: 'text', owner_id: 'text' } },
  registrations:{ sheet: 'Registrations', cols: { person_name: 'text', campaign_name: 'text', owner_name: 'text', registered_at: 'timestamp', registration_id: 'text', person_id: 'text', campaign_id: 'text', owner_id: 'text' } },
  registration_history: { sheet: 'Registration History', cols: { person_name: 'text', campaign_name: 'text', owner_name: 'text', effective_at: 'timestamp', status: 'text', history_id: 'text', registration_id: 'text', person_id: 'text', campaign_id: 'text', owner_id: 'text' } },
  checkins:     { sheet: 'Check-ins', cols: { person_name: 'text', campaign_name: 'text', owner_name: 'text', occurred_at: 'timestamp', result: 'text', verification: 'text', source: 'text', event_id: 'text', person_id: 'text', registration_id: 'text', campaign_id: 'text', owner_id: 'text' } },
};

const DDL = `
CREATE TABLE IF NOT EXISTS campaign_plan (
  campaign_id text PRIMARY KEY, status text NOT NULL DEFAULT 'active', planned_budget_inr numeric, notes text,
  updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS tasks (
  id serial PRIMARY KEY, title text NOT NULL, description text, campaign_id text, owner_name text,
  due_date date, status text NOT NULL DEFAULT 'todo', priority text NOT NULL DEFAULT 'medium',
  created_by text NOT NULL DEFAULT 'user', source_insight text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS decisions (
  id serial PRIMARY KEY, campaign_id text, decision text NOT NULL, rationale text, evidence jsonb, as_of_date date,
  decided_by text DEFAULT 'user', created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS chat_threads (id serial PRIMARY KEY, title text, created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS chat_messages (id serial PRIMARY KEY, thread_id int REFERENCES chat_threads(id) ON DELETE CASCADE,
  role text NOT NULL, content jsonb NOT NULL, created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS pending_actions (id serial PRIMARY KEY, thread_id int, kind text NOT NULL, payload jsonb NOT NULL,
  summary text, status text NOT NULL DEFAULT 'pending', result jsonb, created_at timestamptz DEFAULT now(), resolved_at timestamptz);
CREATE TABLE IF NOT EXISTS audit_log (id serial PRIMARY KEY, actor text, action text, entity text, entity_id text, detail jsonb, created_at timestamptz DEFAULT now());
`;

// Deduplicated, analysis-ready views. "Exact repeated IDs are import copies and count once" (source guidance).
const VIEWS = `
CREATE OR REPLACE VIEW v_daily AS SELECT DISTINCT ON (activity_id) * FROM daily_marketing ORDER BY activity_id, _row DESC;
CREATE OR REPLACE VIEW v_history AS SELECT DISTINCT ON (history_id) * FROM registration_history ORDER BY history_id, _row DESC;
CREATE OR REPLACE VIEW v_checkins AS SELECT DISTINCT ON (event_id) * FROM checkins ORDER BY event_id, _row DESC;
CREATE OR REPLACE VIEW v_people AS SELECT DISTINCT ON (person_id) * FROM people ORDER BY person_id, _row DESC;
CREATE OR REPLACE VIEW v_interactions AS SELECT DISTINCT ON (interaction_id) * FROM interactions ORDER BY interaction_id, _row DESC;
CREATE OR REPLACE VIEW v_registrations AS SELECT DISTINCT ON (registration_id) * FROM registrations ORDER BY registration_id, _row DESC;
CREATE OR REPLACE VIEW v_campaigns AS SELECT DISTINCT ON (campaign_id) c.*, COALESCE(p.status,'active') AS plan_status, p.planned_budget_inr, p.notes AS plan_notes
  FROM campaigns c LEFT JOIN campaign_plan p USING (campaign_id) ORDER BY campaign_id, _row DESC;
`;

const DEFAULT_SETTINGS = {
  thresholds: {
    window_days: 14,          // trailing window for efficiency signals
    scale_cpr_ratio: 0.8,     // trailing CPR <= 0.8x blended CPR -> candidate to SCALE
    change_cpr_ratio: 1.25,   // trailing CPR >= 1.25x blended -> CHANGE
    stop_cpr_ratio: 2.0,      // trailing CPR >= 2x blended -> STOP / cut
    min_regs_for_signal: 15,  // below this, evidence is too thin to act on efficiency
    min_days_live: 14,        // a campaign younger than this can be CHANGEd but never STOPped (launch costs post as lumps)
    cancel_rate_flag: 0.08,   // cancellation share of registrations that triggers a CHANGE flag
    reg_rate_flag_ratio: 0.9, // campaign identified->registered rate below 0.9x portfolio is a bottleneck
    show_rate_flag: 0.70      // post-event: verified visitors / confirmed registrations below this is weak
  },
  assumptions: {
    show_rate_prior: 0.72,    // planning prior for confirmed->visitor before the event (PheedLoop free-event median no-show 28%)
    expected_walkins: 100,    // planning prior for unregistered external walk-ins (not observable before the event)
    registration_close: '2025-04-11' // registrations assumed to stop on the eve of the event
  },
  capacity: { daily_visitor_cap: 3500, day1_share_prior: 0.70 }
};

function excelSerialToISO(v, kind) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    const ms = Math.round((v - 25569) * 86400 * 1000);
    const iso = new Date(ms).toISOString(); // serial is wall-clock; treat as UTC to avoid shifting
    return kind === 'date' ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
  }
  const s = String(v).trim();
  if (kind === 'date') return s.slice(0, 10);
  return s.replace('T', ' ').replace(/([+-]\d\d:\d\d|Z)$/, '').slice(0, 19);
}

function coerce(v, type) {
  if (v === undefined || v === null || v === '') return null;
  if (type === 'date' || type === 'timestamp') return excelSerialToISO(v, type);
  if (type === 'numeric') { const n = Number(v); return Number.isFinite(n) ? n : null; }
  if (type === 'boolean') return v === true || String(v).toLowerCase() === 'true';
  return String(v);
}

function readWorkbook(fileOrBuffer) {
  const wb = Buffer.isBuffer(fileOrBuffer) ? XLSX.read(fileOrBuffer, { type: 'buffer' }) : XLSX.readFile(fileOrBuffer);
  const out = {};
  for (const [table, spec] of Object.entries(SOURCE)) {
    const ws = wb.Sheets[spec.sheet];
    if (!ws) throw new Error(`Workbook is missing sheet "${spec.sheet}"`);
    const rows = XLSX.utils.sheet_to_json(ws, { defval: null, raw: true });
    out[table] = rows.filter(r => Object.values(r).some(v => v !== null && v !== ''))
      .map(r => { const o = {}; for (const [c, t] of Object.entries(spec.cols)) o[c] = coerce(r[c], t); return o; });
  }
  return out;
}

async function insertRows(client, table, cols, rows) {
  const names = Object.keys(cols);
  const chunk = 500;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const params = []; const tuples = part.map((r, j) => '(' + names.map((n, k) => { params.push(r[n]); return `$${j * names.length + k + 1}`; }).join(',') + ')');
    await client.query(`INSERT INTO ${table} (${names.join(',')}) VALUES ${tuples.join(',')}`, params);
  }
}

async function loadSource(data, { resetOperational = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DROP VIEW IF EXISTS v_daily, v_history, v_checkins, v_people, v_interactions, v_registrations, v_campaigns');
    for (const [table, spec] of Object.entries(SOURCE)) {
      await client.query(`DROP TABLE IF EXISTS ${table}`);
      await client.query(`CREATE TABLE ${table} (_row serial PRIMARY KEY, ${Object.entries(spec.cols).map(([c, t]) => `${c} ${t}`).join(', ')}, _origin text DEFAULT 'source', _edited_at timestamptz)`);
      await insertRows(client, table, spec.cols, data[table]);
    }
    await client.query(DDL);
    if (resetOperational) {
      await client.query('TRUNCATE campaign_plan, tasks, decisions, settings, pending_actions, audit_log RESTART IDENTITY');
    }
    await client.query(VIEWS);
    await client.query(`CREATE INDEX IF NOT EXISTS ix_people_pid ON people(person_id); CREATE INDEX IF NOT EXISTS ix_reg_pid ON registrations(person_id);
      CREATE INDEX IF NOT EXISTS ix_hist_rid ON registration_history(registration_id); CREATE INDEX IF NOT EXISTS ix_chk_pid ON checkins(person_id);
      CREATE INDEX IF NOT EXISTS ix_int_pid ON interactions(person_id); CREATE INDEX IF NOT EXISTS ix_daily_c ON daily_marketing(campaign_id, activity_date);`);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  await q('ANALYZE'); // fresh tables have no statistics -> terrible plans (nested loops) until analysed
  await ensureSettings();
  if (resetOperational) await seedOperational();
}

async function ensureSettings() {
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await q(`INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING`, [k, JSON.stringify(v)]);
  }
}

// Example execution data so the management tool is not empty on first load (clearly marked as app-created).
async function seedOperational() {
  const plan = [['C01', 42000], ['C02', 93000], ['C03', 59000], ['C04', 31000], ['C05', 19000], ['C06', 14000], ['C07', 16000]];
  for (const [id, b] of plan) await q(`INSERT INTO campaign_plan(campaign_id,status,planned_budget_inr,notes) VALUES ($1,'active',$2,$3) ON CONFLICT DO NOTHING`, [id, b, 'Planned budget = 2025 net posted spend (editable allocation).']);
  const tasks = [
    ['Audit Paid Social creatives for fatigue', 'Weekly CPR rose sharply in early March; refresh creatives or cut prospecting ad sets.', 'C02', 'Arjun Verma', '2025-03-14', 'done', 'high'],
    ['Sign 10 more college clubs for group registrations', 'College Partnerships has the best show-up economics; expand the club list.', 'C04', 'Meera Iyer', '2025-03-21', 'in_progress', 'high'],
    ['Launch referral reminder to confirmed registrants', 'Ask confirmed registrants to invite 3 friends via squad link.', 'C05', 'Dev Malhotra', '2025-03-25', 'todo', 'medium'],
    ['Send D-3 and D-1 WhatsApp reminders to all confirmed registrants', 'Show-up engine: reduce no-shows among confirmed registrants.', null, 'Nisha Rao', '2025-04-09', 'todo', 'high'],
    ['Re-confirm waitlisted and interested registrants', 'Registrations stuck in interested/waitlisted have not converted; release or confirm them.', null, 'Meera Iyer', '2025-04-08', 'todo', 'medium']
  ];
  for (const t of tasks) await q(`INSERT INTO tasks(title,description,campaign_id,owner_name,due_date,status,priority,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'seed')`, t);
}

async function init({ force = false } = {}) {
  await q(DDL);
  const exists = await q(`SELECT to_regclass('public.people') AS t`);
  if (!exists.rows[0].t || force) {
    const data = readWorkbook(path.join(__dirname, '..', 'data', 'attendee_dataset.xlsx'));
    await loadSource(data, { resetOperational: true });
    return { seeded: true };
  }
  await q(VIEWS); await ensureSettings();
  return { seeded: false };
}

async function getSettings() {
  const r = await q('SELECT key, value FROM settings');
  const s = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  for (const row of r.rows) s[row.key] = { ...(s[row.key] || {}), ...row.value };
  return s;
}

async function audit(actor, action, entity, entity_id, detail) {
  await q('INSERT INTO audit_log(actor,action,entity,entity_id,detail) VALUES ($1,$2,$3,$4,$5)', [actor, action, entity, entity_id == null ? null : String(entity_id), JSON.stringify(detail || {})]);
}

module.exports = { pool, q, qa, init, SOURCE, readWorkbook, loadSource, getSettings, audit, DEFAULT_SETTINGS };
