// Execution layer: tasks, campaign plan, decisions, source-data edits. Shared by the REST API and the copilot.
const { q, audit, SOURCE } = require('./db');

const TASK_STATUS = ['todo', 'in_progress', 'blocked', 'done'];
const PRIORITY = ['low', 'medium', 'high'];
const CAMP_STATUS = ['active', 'paused', 'stopped', 'planned'];
const DECISIONS = ['SCALE', 'CHANGE', 'STOP', 'HOLD'];
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s + 'T00:00:00Z'));
const clean = s => (s == null ? null : String(s).trim().slice(0, 2000) || null);

async function campaignExists(id) { if (!id) return true; const r = await q('SELECT 1 FROM v_campaigns WHERE campaign_id=$1', [id]); return r.rowCount > 0; }

async function listTasks({ status, owner_name, campaign_id } = {}) {
  const w = []; const p = [];
  if (status === 'open') w.push(`t.status <> 'done'`); else if (status) { p.push(status); w.push(`t.status = $${p.length}`); }
  if (owner_name) { p.push('%' + owner_name + '%'); w.push(`t.owner_name ILIKE $${p.length}`); }
  if (campaign_id) { p.push(campaign_id); w.push(`t.campaign_id = $${p.length}`); }
  const r = await q(`SELECT t.id, t.title, t.description, t.campaign_id, c.campaign_name, t.owner_name, to_char(t.due_date,'YYYY-MM-DD') due_date, t.status, t.priority, t.created_by, t.source_insight,
                     t.created_at, t.updated_at FROM tasks t LEFT JOIN v_campaigns c USING (campaign_id) ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
                     ORDER BY CASE t.status WHEN 'done' THEN 1 ELSE 0 END, t.due_date NULLS LAST, t.id`, p);
  return r.rows;
}

async function validateTask(t, partial = false) {
  const o = {};
  if (!partial || t.title !== undefined) { o.title = clean(t.title); if (!o.title) throw new Error('Task title is required.'); }
  for (const k of ['description', 'owner_name', 'source_insight']) if (t[k] !== undefined) o[k] = clean(t[k]);
  if (t.campaign_id !== undefined) { o.campaign_id = clean(t.campaign_id); if (o.campaign_id) o.campaign_id = o.campaign_id.toUpperCase(); if (!(await campaignExists(o.campaign_id))) throw new Error(`Unknown campaign_id ${o.campaign_id}`); }
  if (t.due_date !== undefined && t.due_date !== null && t.due_date !== '') { if (!isDate(t.due_date)) throw new Error('due_date must be YYYY-MM-DD'); o.due_date = t.due_date; } else if (t.due_date === '' || t.due_date === null) o.due_date = null;
  if (t.status !== undefined) { if (!TASK_STATUS.includes(t.status)) throw new Error(`status must be one of ${TASK_STATUS}`); o.status = t.status; }
  if (t.priority !== undefined) { if (!PRIORITY.includes(t.priority)) throw new Error(`priority must be one of ${PRIORITY}`); o.priority = t.priority; }
  return o;
}

async function createTask(t, actor = 'user') {
  const v = await validateTask(t);
  const r = await q(`INSERT INTO tasks(title,description,campaign_id,owner_name,due_date,status,priority,created_by,source_insight) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [v.title, v.description || null, v.campaign_id || null, v.owner_name || null, v.due_date || null, v.status || 'todo', v.priority || 'medium', actor, v.source_insight || null]);
  await audit(actor, 'create', 'task', r.rows[0].id, v); return (await listTasks()).find(x => x.id === r.rows[0].id);
}

async function updateTask(id, t, actor = 'user') {
  const v = await validateTask(t, true); const keys = Object.keys(v);
  if (!keys.length) throw new Error('Nothing to update.');
  const r = await q(`UPDATE tasks SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING id`, [id, ...keys.map(k => v[k])]);
  if (!r.rowCount) throw new Error(`Task ${id} not found`);
  await audit(actor, 'update', 'task', id, v); return (await listTasks()).find(x => x.id === Number(id));
}

async function deleteTask(id, actor = 'user') { const r = await q('DELETE FROM tasks WHERE id=$1', [id]); if (!r.rowCount) throw new Error('not found'); await audit(actor, 'delete', 'task', id, {}); }

async function updateCampaign(id, c, actor = 'user') {
  id = String(id).toUpperCase(); if (!(await campaignExists(id))) throw new Error(`Unknown campaign ${id}`);
  const v = {};
  if (c.campaign_status !== undefined || c.status !== undefined) { v.status = c.campaign_status ?? c.status; if (!CAMP_STATUS.includes(v.status)) throw new Error(`status must be one of ${CAMP_STATUS}`); }
  if (c.planned_budget_inr !== undefined && c.planned_budget_inr !== null && c.planned_budget_inr !== '') { v.planned_budget_inr = Number(c.planned_budget_inr); if (!Number.isFinite(v.planned_budget_inr) || v.planned_budget_inr < 0) throw new Error('planned_budget_inr must be >= 0'); }
  if (c.notes !== undefined) v.notes = clean(c.notes);
  const meta = {}; for (const k of ['campaign_name', 'owner_name', 'objective', 'target_audience']) if (c[k] !== undefined && clean(c[k])) meta[k] = clean(c[k]);
  if (!Object.keys(v).length && !Object.keys(meta).length) throw new Error('Nothing to update.');
  await q(`INSERT INTO campaign_plan(campaign_id,status,planned_budget_inr,notes) VALUES ($1, COALESCE($2,'active'), $3, $4)
           ON CONFLICT (campaign_id) DO UPDATE SET status=COALESCE($2, campaign_plan.status), planned_budget_inr=COALESCE($3, campaign_plan.planned_budget_inr),
           notes=CASE WHEN $5 THEN $4 ELSE campaign_plan.notes END, updated_at=now()`, [id, v.status ?? null, v.planned_budget_inr ?? null, v.notes ?? null, v.notes !== undefined]);
  if (Object.keys(meta).length) {
    const keys = Object.keys(meta);
    await q(`UPDATE campaigns SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')}, _edited_at=now() WHERE campaign_id=$1`, [id, ...keys.map(k => meta[k])]);
  }
  await audit(actor, 'update', 'campaign', id, { ...v, ...meta });
  return (await q('SELECT * FROM v_campaigns WHERE campaign_id=$1', [id])).rows[0];
}

async function createCampaign(c, actor = 'user') {
  const name = clean(c.campaign_name); if (!name) throw new Error('campaign_name required');
  const ids = (await q(`SELECT campaign_id FROM campaigns WHERE campaign_id ~ '^C[0-9]+$'`)).rows.map(r => Number(r.campaign_id.slice(1)));
  const id = 'C' + String(Math.max(0, ...ids) + 1).padStart(2, '0');
  await q(`INSERT INTO campaigns(campaign_name,channel,target_audience,objective,owner_name,created_at,planned_start_at,planned_end_at,campaign_id,owner_id,_origin)
           VALUES ($1,$2,$3,$4,$5,now(),$6,$7,$8,NULL,'app')`, [name, clean(c.channel) || 'other', clean(c.target_audience), clean(c.objective), clean(c.owner_name),
    isDate(c.planned_start) ? c.planned_start + ' 09:00:00' : null, isDate(c.planned_end) ? c.planned_end + ' 20:00:00' : null, id]);
  await q(`INSERT INTO campaign_plan(campaign_id,status,planned_budget_inr,notes) VALUES ($1,$2,$3,$4)`, [id, CAMP_STATUS.includes(c.status) ? c.status : 'planned', Number(c.planned_budget_inr) || 0, clean(c.notes)]);
  await audit(actor, 'create', 'campaign', id, c);
  return (await q('SELECT * FROM v_campaigns WHERE campaign_id=$1', [id])).rows[0];
}

async function logDecision(d, actor = 'user') {
  const dec = String(d.decision || '').toUpperCase(); if (!DECISIONS.includes(dec)) throw new Error(`decision must be one of ${DECISIONS}`);
  const cid = d.campaign_id ? String(d.campaign_id).toUpperCase() : null; if (!(await campaignExists(cid))) throw new Error(`Unknown campaign ${cid}`);
  const r = await q('INSERT INTO decisions(campaign_id,decision,rationale,evidence,as_of_date,decided_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [cid, dec, clean(d.rationale), JSON.stringify(d.evidence || null), isDate(d.as_of_date) ? d.as_of_date : null, actor]);
  await audit(actor, 'create', 'decision', r.rows[0].id, { campaign_id: cid, decision: dec }); return r.rows[0];
}

// ---------- copilot actions (proposal -> confirmation -> execution) ----------
async function validateAction(kind, p) {
  if (kind === 'create_task') { const v = await validateTask(p); v.source_insight = clean(p.description) ? v.source_insight : v.source_insight; return { ...v, status: v.status || 'todo', priority: v.priority || 'medium' }; }
  if (kind === 'update_task') { if (!p.task_id) throw new Error('task_id required'); const ex = await q('SELECT 1 FROM tasks WHERE id=$1', [p.task_id]); if (!ex.rowCount) throw new Error(`Task ${p.task_id} not found`);
    const { task_id, ...rest } = p; const v = await validateTask(rest, true); if (!Object.keys(v).length) throw new Error('No task fields to update'); return { task_id, ...v }; }
  if (kind === 'update_campaign') { if (!p.campaign_id) throw new Error('campaign_id required'); const id = String(p.campaign_id).toUpperCase(); if (!(await campaignExists(id))) throw new Error(`Unknown campaign ${id}`);
    const v = { campaign_id: id }; if (p.campaign_status) { if (!CAMP_STATUS.includes(p.campaign_status)) throw new Error('bad campaign_status'); v.campaign_status = p.campaign_status; }
    if (p.planned_budget_inr != null) { const n = Number(p.planned_budget_inr); if (!Number.isFinite(n) || n < 0) throw new Error('bad planned_budget_inr'); v.planned_budget_inr = n; }
    if (p.notes) v.notes = clean(p.notes); if (Object.keys(v).length === 1) throw new Error('Nothing to change on the campaign'); return v; }
  if (kind === 'log_decision') { const dec = String(p.decision || '').toUpperCase(); if (!DECISIONS.includes(dec)) throw new Error('decision must be SCALE/CHANGE/STOP/HOLD');
    const cid = p.campaign_id ? String(p.campaign_id).toUpperCase() : null; if (!(await campaignExists(cid))) throw new Error(`Unknown campaign ${cid}`); return { campaign_id: cid, decision: dec, rationale: clean(p.rationale) }; }
  throw new Error(`Unknown action kind ${kind}`);
}

async function executeAction(kind, v, actor = 'copilot (user-confirmed)') {
  if (kind === 'create_task') return createTask(v, actor);
  if (kind === 'update_task') { const { task_id, ...rest } = v; return updateTask(task_id, rest, actor); }
  if (kind === 'update_campaign') { const { campaign_id, ...rest } = v; return updateCampaign(campaign_id, rest, actor); }
  if (kind === 'log_decision') return logDecision(v, actor);
  throw new Error('unknown kind');
}

// ---------- generic source-data editing (daily marketing, targets, etc.) ----------
const EDITABLE = ['daily_marketing', 'targets', 'campaigns', 'registrations', 'registration_history', 'checkins', 'people', 'interactions', 'event'];
async function listRows(table, { campaign_id, limit = 500, offset = 0, search } = {}) {
  if (!EDITABLE.includes(table)) throw new Error('table not editable');
  const cols = Object.keys(SOURCE[table].cols); const w = []; const p = [];
  if (campaign_id && cols.includes('campaign_id')) { p.push(campaign_id); w.push(`campaign_id=$${p.length}`); }
  if (search) { p.push('%' + search + '%'); w.push(`(${cols.filter(c => SOURCE[table].cols[c] === 'text').map(c => `${c} ILIKE $${p.length}`).join(' OR ')})`); }
  const order = { daily_marketing: 'activity_date DESC, campaign_id', targets: 'effective_at', campaigns: 'campaign_id' }[table] || '_row';
  const total = (await q(`SELECT count(*) n FROM ${table} ${w.length ? 'WHERE ' + w.join(' AND ') : ''}`, p)).rows[0].n;
  const r = await q(`SELECT _row, ${cols.join(', ')}, _origin, _edited_at FROM ${table} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${order} LIMIT ${Number(limit) | 0} OFFSET ${Number(offset) | 0}`, p);
  return { table, columns: SOURCE[table].cols, total, rows: r.rows };
}
function coerceRow(table, row) {
  const spec = SOURCE[table].cols; const o = {};
  for (const [k, t] of Object.entries(spec)) {
    if (row[k] === undefined) continue; let v = row[k];
    if (v === '' || v === null) { o[k] = null; continue; }
    if (t === 'numeric') { v = Number(v); if (!Number.isFinite(v)) throw new Error(`${k} must be a number`); }
    if (t === 'date' && !isDate(String(v).slice(0, 10))) throw new Error(`${k} must be YYYY-MM-DD`);
    if (t === 'timestamp') { v = String(v).replace('T', ' ').slice(0, 19); if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(v)) throw new Error(`${k} must be YYYY-MM-DD HH:MM`); }
    if (t === 'boolean') v = v === true || v === 'true';
    o[k] = v;
  }
  return o;
}
async function upsertRow(table, row, actor = 'user') {
  if (!EDITABLE.includes(table)) throw new Error('table not editable');
  const v = coerceRow(table, row); const keys = Object.keys(v); if (!keys.length) throw new Error('no fields');
  if (table === 'daily_marketing') {
    if (v.campaign_id && !(await campaignExists(v.campaign_id))) throw new Error(`Unknown campaign ${v.campaign_id}`);
    if (!row._row && !v.activity_id) v.activity_id = `AD-${v.campaign_id || 'X'}-${String(v.activity_date || '').replace(/-/g, '').slice(4)}-APP${Date.now() % 100000}`;
    if (!row._row && v.campaign_id && !v.campaign_name) { const c = (await q('SELECT campaign_name, owner_name, owner_id FROM v_campaigns WHERE campaign_id=$1', [v.campaign_id])).rows[0]; Object.assign(v, { campaign_name: c.campaign_name, owner_name: v.owner_name || c.owner_name, owner_id: c.owner_id }); }
  }
  let res;
  if (row._row) {
    const ks = Object.keys(v);
    res = await q(`UPDATE ${table} SET ${ks.map((k, i) => `${k}=$${i + 2}`).join(', ')}, _edited_at=now() WHERE _row=$1 RETURNING *`, [row._row, ...ks.map(k => v[k])]);
    if (!res.rowCount) throw new Error('row not found');
  } else {
    const ks = Object.keys(v);
    res = await q(`INSERT INTO ${table} (${ks.join(',')}, _origin, _edited_at) VALUES (${ks.map((_, i) => '$' + (i + 1)).join(',')}, 'app', now()) RETURNING *`, ks.map(k => v[k]));
  }
  await audit(actor, row._row ? 'update' : 'insert', table, res.rows[0]._row, v); return res.rows[0];
}
async function deleteRow(table, rowId, actor = 'user') {
  if (!EDITABLE.includes(table)) throw new Error('table not editable');
  const r = await q(`DELETE FROM ${table} WHERE _row=$1 RETURNING *`, [rowId]); if (!r.rowCount) throw new Error('row not found');
  await audit(actor, 'delete', table, rowId, r.rows[0]);
}

module.exports = { listTasks, createTask, updateTask, deleteTask, updateCampaign, createCampaign, logDecision, validateAction, executeAction, listRows, upsertRow, deleteRow, EDITABLE };
