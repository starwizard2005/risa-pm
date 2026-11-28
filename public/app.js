/* CampusFest Growth Center - front end (vanilla JS, no build step). All values from the API are escaped or set via textContent. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = v => (v == null || !Number.isFinite(Number(v)) ? '–' : '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 }));
const num = (v, d = 0) => (v == null || !Number.isFinite(Number(v)) ? '–' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: 0 }));
const pct = (v, d = 1) => (v == null || !Number.isFinite(Number(v)) ? '–' : (v * 100).toFixed(d) + '%');
const PALETTE = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const colorOf = id => { const m = /^C(\d+)$/.exec(id || ''); if (!m) return '#9aa3ad'; const i = Number(m[1]) - 1; return i < PALETTE.length ? PALETTE[i] : '#9aa3ad'; };
const ICON = { good: '✓', medium: '!', high: '▲', info: 'i' };

const S = { asOf: null, view: 'overview', meta: null, snap: null, tasks: [], decisions: [], charts: {}, thread: null, sort: { key: 'spend', dir: -1 }, selCampaign: null, plan: { scenario: 'base', overrides: {} }, dataTable: { table: 'daily_marketing', campaign_id: '', search: '', offset: 0 } };

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: opts.body && !(opts.body instanceof FormData) ? { 'content-type': 'application/json' } : {}, ...opts, body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body });
  const j = await res.json().catch(() => ({ error: res.statusText }));
  if (!res.ok) throw new Error(j.error || res.statusText);
  return j;
}
function toast(msg, err = false) { const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 3200); }
function destroyCharts() { for (const c of Object.values(S.charts)) c.destroy(); S.charts = {}; }
function decChip(d) { return `<span class="status dec-${esc(d.split(' ')[0])}">${d.startsWith('SCALE') ? '▲' : d === 'STOP' ? '■' : d === 'CHANGE' ? '↻' : '●'} ${esc(d)}</span>`; }
function alertChip(level) { const cls = level === 'good' ? 'good' : level === 'high' ? 'crit' : level === 'medium' ? 'warn' : 'info'; const label = { good: 'On track', high: 'Critical', medium: 'Watch', info: 'Info' }[level] || level; return `<span class="status ${cls}">${ICON[level] || '•'} ${label}</span>`; }

Chart.defaults.animation = false; Chart.defaults.font.family = getComputedStyle(document.body).fontFamily; Chart.defaults.font.size = 12; Chart.defaults.color = '#5c6470';
Chart.defaults.plugins.legend.labels.boxWidth = 10; Chart.defaults.plugins.legend.labels.boxHeight = 10; Chart.defaults.plugins.tooltip.mode = 'index'; Chart.defaults.plugins.tooltip.intersect = false;
const gridOpts = { color: '#edf0f3' };
function lineDS(label, data, color, extra = {}) { return { label, data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.2, ...extra }; }
function barDS(label, data, color) { return { label, data, backgroundColor: color, borderRadius: 4, borderSkipped: 'start', maxBarThickness: 26, borderColor: '#fff', borderWidth: { top: 0, right: 2, bottom: 0, left: 0 } }; }
function mkChart(id, cfg) { const el = document.getElementById(id); if (!el) return; S.charts[id] = new Chart(el, cfg); }

// ------------------------------------------------------------------------------------------ boot
async function boot() {
  S.meta = await api('/api/meta');
  S.asOf = new URLSearchParams(location.search).get('as_of') || S.meta.event.history_end;
  const inp = $('#asof'); inp.min = S.meta.event.history_start; inp.max = S.meta.event.history_end; inp.value = S.asOf;
  inp.addEventListener('change', () => { if (inp.value) setAsOf(inp.value); });
  $$('[data-jump]').forEach(b => b.addEventListener('click', () => setAsOf(b.dataset.jump)));
  $$('#nav [data-view]').forEach(b => b.addEventListener('click', () => go(b.dataset.view)));
  $('#cpToggle').addEventListener('click', () => $('#copilot').classList.toggle('hidden'));
  if (window.innerWidth < 1200) $('#copilot').classList.add('hidden');
  const st = S.meta.llm; $('#llmPill').textContent = st.configured ? `AI: ${st.provider} · ${st.model}` : 'AI: not configured';
  initCopilot();
  const v = location.hash.replace('#', ''); await refresh(); go(['overview', 'campaigns', 'diagnose', 'decide', 'execute', 'plan', 'data'].includes(v) ? v : 'overview');
}
async function setAsOf(d) { S.asOf = d; $('#asof').value = d; await refresh(); render(); updateCpCtx(); }
async function refresh() {
  const [snap, tasks, decisions] = await Promise.all([api('/api/snapshot?as_of=' + S.asOf), api('/api/tasks'), api('/api/decisions')]);
  S.snap = snap; S.tasks = tasks; S.decisions = decisions;
  const ph = { pre_event: 'Pre-event · forecasting', during_event: 'Event in progress', post_event: 'Post-event · actuals' }[snap.phase];
  $('#phase').textContent = ph; updateCpCtx();
}
function go(view) { S.view = view; location.hash = view; $$('#nav [data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view)); render(); }
function render() { destroyCharts(); const m = $('#main'); m.innerHTML = ''; Promise.resolve().then(() => ({ overview, campaigns, diagnose, decide, execute, plan, data })[S.view](m)).catch(e => { m.innerHTML = '<div class="card"><h3>Error</h3><p>' + esc(e.message) + '</p></div>'; console.error(e); }); }
const recOf = id => (S.snap.diagnosis.recommendations.find(r => r.campaign_id === id) || null);

// ------------------------------------------------------------------------------------------ OVERVIEW
function overview(m) {
  const s = S.snap, t = s.totals, tg = s.target, pre = s.phase === 'pre_event';
  const kpi = (label, value, goal, p, tag, color) => `<div class="card kpi"><div class="label">${label}</div><div class="value num">${value}</div>
    <div class="goal">${goal}</div><div class="meter"><span style="width:${Math.min(100, (p || 0) * 100)}%;background:${color || 'var(--accent)'}"></span></div><div class="tag">${tag || ''}</div></div>`;
  const visitorsVal = pre ? num(s.projection.visitors) : num(t.visitors);
  m.innerHTML = `
  <div class="view-head"><div><h1>Overview</h1><p>${esc(s.event.name)} · as of ${esc(s.as_of)} · ${tg ? 'targets: ' + esc(tg.version) : 'no target version yet'}</p></div></div>
  <div class="grid g4">
    ${kpi('Unique verified visitors', visitorsVal, tg ? `${pre ? 'forecast' : 'actual'} vs goal ${num(tg.visitors.goal)} (${pct((pre ? s.projection.visitors : t.visitors) / tg.visitors.goal)})` : '', tg ? (pre ? s.projection.visitors : t.visitors) / tg.visitors.goal : 0, pre ? 'Forecast: assumption-based (see projection)' : 'North-star metric · admitted + verified, external only', pre ? '#9dc8f7' : undefined)}
    ${kpi('Registered external people', num(t.registered), tg ? `goal ${num(tg.registrations.goal)} (${pct(tg.registrations.pct)})` : '', tg && tg.registrations.pct, pre && s.projection.registrations_at_close ? `Projected at close: ${num(s.projection.registrations_at_close)}` : `Confirmed ${num(t.confirmed)} · cancelled ${num(t.cancelled)}`)}
    ${kpi('Identified external people', num(t.identified), tg ? `goal ${num(tg.identified.goal)} (${pct(tg.identified.pct)})` : '', tg && tg.identified.pct, `CPL ${inr(t.cpl)} · reg rate ${pct(t.reg_rate)}`)}
    ${kpi('Marketing spend (net)', inr(t.spend), tg ? `budget ${inr(tg.budget.budget)} · remaining ${inr(tg.budget.remaining)}` : '', tg && tg.budget.pct, `CPR ${inr(t.cpr)}${t.visitors ? ' · cost/visitor ' + inr(t.cost_per_visitor) : ''}`, tg && tg.budget.pct > 1 ? 'var(--crit)' : undefined)}
  </div>
  <div class="grid g-2-1 mt">
    <div class="card"><div class="card-head"><h3>Person-level funnel</h3><span class="small muted">distinct external people</span></div><div class="sub">Each stage is a population at the cutoff, not a sum of events.</div><div class="funnel" id="funnel"></div>
      <div class="note-box mt">Anonymous activity (not people): ${num(s.anonymous_activity.impressions)} impressions · ${num(s.anonymous_activity.clicks)} clicks · ${num(s.anonymous_activity.lp_sessions)} landing sessions · ${num(s.anonymous_activity.anon_reg_starts)} form starts. ${esc(s.anonymous_activity.caveat)}</div></div>
    <div class="card"><h3>Alerts</h3><div class="sub">Generated by the rules engine from live data</div><ul class="alerts" id="alerts"></ul></div>
  </div>
  <div class="grid g-2-1 mt">
    <div class="card"><div class="card-head"><h3>Cumulative registrations vs goal pace</h3><span class="small muted">daily, external people</span></div><div class="chart-box"><canvas id="cumChart"></canvas></div></div>
    <div class="card"><h3>${pre ? 'Projection' : 'Outcome'}</h3><div class="sub">${esc(s.projection.label)}</div><div id="proj"></div></div>
  </div>
  <div class="grid g2 mt">
    <div class="card"><h3>Registration status mix</h3><div class="sub">Latest status version per registration</div><div class="chart-box short"><canvas id="mixChart"></canvas></div></div>
    <div class="card"><h3>Weekly spend</h3><div class="sub">Net posted ledger (credits negative)</div><div class="chart-box short"><canvas id="spendChart"></canvas></div></div>
  </div>`;
  const f = s.funnel, max = Math.max(1, ...f.map(x => x.n));
  $('#funnel').innerHTML = f.map((x, i) => `<div class="row"><div title="${esc(x.note)}">${esc(x.stage)}</div><div class="bar"><span style="width:${(x.n / max) * 100}%"></span></div><div class="right num"><b>${num(x.n)}</b></div></div>
    ${i < f.length - 1 ? `<div class="row"><div></div><div class="conv">↓ ${f[i].n ? pct(f[i + 1].n / f[i].n) : '–'} ${i === f.length - 2 ? '(includes walk-ins in numerator)' : ''}</div><div></div></div>` : ''}`).join('');
  const al = s.diagnosis.alerts; $('#alerts').innerHTML = al.length ? al.map(a => `<li>${alertChip(a.level)}<span>${esc(a.text)}</span></li>`).join('') : '<li class="muted">No alerts.</li>';
  const p = s.projection;
  $('#proj').innerHTML = pre ? `<div class="kpi"><div class="value num">${num(p.visitors)}</div><div class="goal">forecast unique verified visitors</div></div>
    <table class="t mt"><tr><td>Registrations at close</td><td class="n">${num(p.registrations_at_close)}</td></tr><tr><td>Needed per day for goal</td><td class="n">${num(p.required_regs_per_day, 1)}</td></tr>
    <tr><td>Current run rate / day (trailing)</td><td class="n">${num(p.assumptions.run_rate_per_day, 1)}</td></tr><tr><td>Spend at campaign end</td><td class="n">${inr(p.spend_at_campaign_end)}</td></tr>
    <tr><td>Show-rate prior <span class="pill">assumption</span></td><td class="n">${pct(p.assumptions.show_rate_prior)}</td></tr><tr><td>Walk-in prior <span class="pill">assumption</span></td><td class="n">${num(p.assumptions.expected_walkins)}</td></tr></table>
    <p class="small muted">${esc(p.method)} Edit priors in Decide → Assumptions.</p>`
    : `<div class="kpi"><div class="value num">${num(t.visitors)}</div><div class="goal">unique verified external visitors${tg ? ` · ${pct(t.visitors / tg.visitors.goal)} of goal` : ''}</div></div>
    <table class="t mt"><tr><td>…with a registration</td><td class="n">${num(t.visitors_with_registration)}</td></tr><tr><td>…walk-ins (no registration)</td><td class="n">${num(t.visitors - t.visitors_with_registration)}</td></tr>
    <tr><td>Confirmed → visitor show rate</td><td class="n">${pct(t.show_rate)}</td></tr>${s.data_quality.visitors_by_day.map(d => `<tr><td>Visitors on ${esc(d.day)}</td><td class="n">${num(d.visitors)}</td></tr>`).join('')}
    <tr><td>Cost per verified visitor</td><td class="n">${inr(t.cost_per_visitor)}</td></tr></table>`;
  // charts
  const d = s.daily; const goal = tg ? tg.registrations.goal : null; const close = S.snap.settings.assumptions.registration_close;
  const start = s.event.history_start; const span = Math.max(1, (new Date(close) - new Date(start)) / 864e5);
  mkChart('cumChart', { type: 'line', data: { labels: d.map(x => x.date.slice(5)), datasets: [lineDS('Registered (cumulative)', d.map(x => x.cum_registered), PALETTE[0]),
    ...(goal ? [lineDS(`Linear pace to goal ${num(goal)}`, d.map(x => Math.min(goal, goal * Math.max(0, (new Date(x.date) - new Date(start)) / 864e5) / span)), '#9aa3ad', { borderDash: [5, 4] })] : [])] },
    options: { maintainAspectRatio: false, scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } }, y: { grid: gridOpts, beginAtZero: true } }, plugins: { legend: { position: 'bottom' } } } });
  const mix = s.status_mix; const order = ['confirmed', 'cancelled', 'waitlisted', 'interested'];
  mkChart('mixChart', { type: 'bar', data: { labels: order, datasets: [barDS('Registrations', order.map(k => mix[k] || 0), PALETTE[0])] }, options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: gridOpts }, y: { grid: { display: false } } } } });
  mkChart('spendChart', { type: 'bar', data: { labels: s.weekly.map(w => w.week_start.slice(5)), datasets: [barDS('Spend (₹)', s.weekly.map(w => w.spend), PALETTE[0])] }, options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ' ' + inr(c.raw) } } }, scales: { x: { grid: { display: false } }, y: { grid: gridOpts } } } });
}

// ------------------------------------------------------------------------------------------ CAMPAIGNS
const CAMP_COLS = [
  ['campaign_name', 'Campaign'], ['plan_status', 'Plan'], ['spend', 'Spend', 'inr'], ['budget_used', 'Budget used', 'pct'], ['identified', 'Identified', 'n'], ['registered', 'Registered', 'n'],
  ['reg_rate_mature', 'Reg rate*', 'pct'], ['cancel_rate', 'Cancel %', 'pct'], ['visitors', 'Visitors', 'n'], ['show_rate', 'Show rate', 'pct'], ['cpl', 'CPL', 'inr'], ['cpr', 'CPR', 'inr'],
  ['trail_cpr', 'CPR (14d)', 'inr'], ['cost_per_visitor', 'Cost/visitor', 'inr'], ['decision', 'Signal']];
function campaigns(m) {
  const rows = S.snap.campaigns.map(c => ({ ...c, trail_cpr: c.trailing.cpr, decision: (recOf(c.campaign_id) || {}).decision || '' }));
  const { key, dir } = S.sort; rows.sort((a, b) => ((a[key] ?? -1e15) > (b[key] ?? -1e15) ? 1 : -1) * dir);
  const fmt = (v, t) => t === 'inr' ? inr(v) : t === 'pct' ? pct(v) : t === 'n' ? num(v) : esc(v ?? '–');
  m.innerHTML = `<div class="view-head"><div><h1>Campaigns</h1><p>Lifetime to ${esc(S.asOf)} · first-touch attribution · click a row to drill down and edit</p></div><div class="spacer"></div><button class="btn primary" id="newCamp">+ New campaign</button></div>
  <div class="card"><div class="table-wrap"><table class="t"><thead><tr>${CAMP_COLS.map(([k, l, t]) => `<th class="sortable ${t ? 'n' : ''}" data-k="${k}">${l}${S.sort.key === k ? (dir > 0 ? ' ↑' : ' ↓') : ''}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(r => `<tr class="clickable ${S.selCampaign === r.campaign_id ? 'selected' : ''}" data-id="${esc(r.campaign_id)}">${CAMP_COLS.map(([k, , t]) => k === 'campaign_name' ? `<td class="nowrap"><span class="swatch" style="background:${colorOf(r.campaign_id)}"></span>${esc(r.campaign_name)}<div class="tiny muted">${esc(r.campaign_id)} · ${esc(r.owner_name || '')}</div></td>`
    : k === 'decision' ? `<td>${r.decision ? decChip(r.decision) : ''}</td>` : `<td class="${t ? 'n' : ''}">${fmt(r[k], t)}</td>`).join('')}</tr>`).join('')}
  <tr><td><b>Portfolio</b></td><td></td><td class="n"><b>${inr(S.snap.totals.spend)}</b></td><td></td><td class="n"><b>${num(S.snap.totals.identified)}</b></td><td class="n"><b>${num(S.snap.totals.registered)}</b></td><td class="n">${pct(S.snap.totals.reg_rate_mature)}</td><td class="n">${pct(S.snap.totals.cancel_rate)}</td><td class="n"><b>${num(S.snap.totals.visitors)}</b></td><td class="n">${pct(S.snap.totals.show_rate)}</td><td class="n">${inr(S.snap.totals.cpl)}</td><td class="n">${inr(S.snap.totals.cpr)}</td><td class="n">${inr(S.snap.totals.trailing.cpr)}</td><td class="n">${inr(S.snap.totals.cost_per_visitor)}</td><td></td></tr>
  </tbody></table></div><p class="tiny muted">*Reg rate = registered ÷ identified for people identified ≥14 days before the cutoff (registration lag is 0–14 days, so younger cohorts would look artificially weak). Walk-ins have no campaign, so no cost is attributed (not “free”).</p></div>
  <div id="campDetail"></div>`;
  $$('th.sortable', m).forEach(th => th.addEventListener('click', () => { const k = th.dataset.k; S.sort = { key: k, dir: S.sort.key === k ? -S.sort.dir : -1 }; render(); }));
  $$('tr.clickable', m).forEach(tr => tr.addEventListener('click', () => { S.selCampaign = tr.dataset.id; render(); }));
  $('#newCamp').addEventListener('click', newCampaignModal);
  if (S.selCampaign) campaignDetail(S.selCampaign);
}
async function campaignDetail(id) {
  const c = S.snap.campaigns.find(x => x.campaign_id === id); if (!c) return;
  const rec = recOf(id); const box = $('#campDetail');
  box.innerHTML = `<div class="grid g-2-1 mt"><div class="card"><div class="card-head"><h3><span class="swatch" style="background:${colorOf(id)}"></span>${esc(c.campaign_name)}</h3>${rec ? decChip(rec.decision) : ''}</div>
    <div class="sub">${esc(c.channel || '')} · owner ${esc(c.owner_name || '–')}</div>${rec ? `<p class="small">${esc(rec.why)}</p>` : ''}
    <div class="grid g2"><div><div class="small muted">Weekly registrations</div><div class="chart-box short"><canvas id="cWeekReg"></canvas></div></div><div><div class="small muted">Weekly cost per registration (₹)</div><div class="chart-box short"><canvas id="cWeekCpr"></canvas></div></div></div>
    <table class="t mt"><tr><td>CTR</td><td class="n">${pct(c.ctr, 2)}</td><td>CPM</td><td class="n">${inr(c.cpm)}</td><td>CPC</td><td class="n">${inr(c.cpc)}</td></tr>
    <tr><td>Confirmed</td><td class="n">${num(c.confirmed)}</td><td>Cancelled</td><td class="n">${num(c.cancelled)}</td><td>Waitlisted+interested</td><td class="n">${num(c.waitlisted + c.interested)}</td></tr>
    <tr><td>Brochure downloaders</td><td class="n">${num(c.brochure_downloaders)}</td><td>Opted out</td><td class="n">${num(c.opted_out)}</td><td>Share of spend</td><td class="n">${pct(c.share_of_spend)}</td></tr></table></div>
    <div class="card"><h3>Manage campaign</h3><div class="sub">Changes are saved and analytics refresh immediately.</div>
      <div class="form-grid"><label class="field">Plan status<select id="ecStatus">${['active', 'paused', 'stopped', 'planned'].map(s => `<option ${c.plan_status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label class="field">Planned budget (₹)<input id="ecBudget" type="number" min="0" step="500" value="${c.planned_budget_inr ?? ''}"></label>
      <label class="field">Owner<input id="ecOwner" value="${esc(c.owner_name || '')}"></label></div>
      <label class="field mt">Notes<textarea id="ecNotes">${esc((S.meta.campaigns.find(x => x.campaign_id === id) || {}).plan_notes || '')}</textarea></label>
      <div class="toolbar mt"><button class="btn primary" id="ecSave">Save</button><button class="btn" id="ecTask">+ Task</button><button class="btn" id="ecDecision">Log decision</button><button class="btn" id="ecAsk">Ask AI about this</button></div></div></div>`;
  $('#ecSave').onclick = async () => { try { await api('/api/campaigns/' + id, { method: 'PATCH', body: { campaign_status: $('#ecStatus').value, planned_budget_inr: $('#ecBudget').value, owner_name: $('#ecOwner').value, notes: $('#ecNotes').value } }); S.meta = await api('/api/meta'); await refresh(); render(); toast('Campaign saved'); } catch (e) { toast(e.message, true); } };
  $('#ecTask').onclick = () => taskModal({ campaign_id: id, owner_name: c.owner_name, title: rec ? `${rec.decision}: ${c.campaign_name}` : '', description: rec ? rec.why : '' });
  $('#ecDecision').onclick = () => decisionModal(id, rec);
  $('#ecAsk').onclick = () => askCopilot(`Diagnose ${c.campaign_name} (${id}) as of ${S.asOf}: what is driving its performance, where is the bottleneck, and what should we do?`);
  const ser = await api(`/api/campaign/${id}/series?as_of=${S.asOf}`);
  mkChart('cWeekReg', { type: 'bar', data: { labels: ser.weekly.map(w => w.week_start.slice(5)), datasets: [barDS('Registrations', ser.weekly.map(w => w.registered), colorOf(id))] }, options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false } }, y: { grid: gridOpts, beginAtZero: true } } } });
  mkChart('cWeekCpr', { type: 'line', data: { labels: ser.weekly.map(w => w.week_start.slice(5)), datasets: [lineDS('CPR', ser.weekly.map(w => w.cpr), colorOf(id), { pointRadius: 3, spanGaps: true })] }, options: { maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ' ' + inr(c.raw) } } }, scales: { x: { grid: { display: false } }, y: { grid: gridOpts, beginAtZero: true } } } });
}
function modal(title, inner, onOk, okLabel = 'Save') {
  const bg = document.createElement('div'); bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal"><h3>${esc(title)}</h3>${inner}<div class="foot"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>${esc(okLabel)}</button></div></div>`;
  document.body.appendChild(bg); bg.addEventListener('click', e => { if (e.target === bg || e.target.dataset.x !== undefined) bg.remove(); });
  $('[data-ok]', bg).onclick = async () => { try { await onOk(bg); bg.remove(); } catch (e) { toast(e.message, true); } };
  return bg;
}
const campOptions = sel => `<option value="">(none / portfolio)</option>` + S.meta.campaigns.map(c => `<option value="${esc(c.campaign_id)}" ${sel === c.campaign_id ? 'selected' : ''}>${esc(c.campaign_id)} · ${esc(c.campaign_name)}</option>`).join('');
function taskModal(t = {}) {
  const isEdit = !!t.id;
  modal(isEdit ? `Edit task #${t.id}` : 'New task', `<div class="form-grid"><label class="field" style="grid-column:1/-1">Title<input id="tTitle" value="${esc(t.title || '')}"></label>
    <label class="field">Campaign<select id="tCamp">${campOptions(t.campaign_id)}</select></label><label class="field">Owner<input id="tOwner" list="owners" value="${esc(t.owner_name || '')}"><datalist id="owners">${S.meta.owners.map(o => `<option>${esc(o)}</option>`).join('')}</datalist></label>
    <label class="field">Due date<input id="tDue" type="date" value="${esc(t.due_date || '')}"></label><label class="field">Priority<select id="tPri">${['high', 'medium', 'low'].map(p => `<option ${t.priority === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
    <label class="field">Status<select id="tStatus">${['todo', 'in_progress', 'blocked', 'done'].map(p => `<option ${t.status === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
    <label class="field" style="grid-column:1/-1">Description<textarea id="tDesc">${esc(t.description || '')}</textarea></label></div>`, async () => {
    const body = { title: $('#tTitle').value, campaign_id: $('#tCamp').value || null, owner_name: $('#tOwner').value, due_date: $('#tDue').value || null, priority: $('#tPri').value, status: $('#tStatus').value, description: $('#tDesc').value };
    await api(isEdit ? '/api/tasks/' + t.id : '/api/tasks', { method: isEdit ? 'PATCH' : 'POST', body }); await refresh(); render(); toast(isEdit ? 'Task updated' : 'Task created');
  });
}
function decisionModal(id, rec) {
  modal('Log decision', `<div class="form-grid"><label class="field">Campaign<select id="dCamp">${campOptions(id)}</select></label><label class="field">Decision<select id="dDec">${['SCALE', 'CHANGE', 'STOP', 'HOLD'].map(d => `<option ${rec && rec.decision.startsWith(d) ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
    <label class="field" style="grid-column:1/-1">Rationale<textarea id="dWhy">${esc(rec ? rec.why : '')}</textarea></label></div>`, async () => {
    await api('/api/decisions', { method: 'POST', body: { campaign_id: $('#dCamp').value || null, decision: $('#dDec').value, rationale: $('#dWhy').value, as_of_date: S.asOf, evidence: rec ? rec.evidence : null } }); await refresh(); render(); toast('Decision logged');
  });
}
function newCampaignModal() {
  modal('New campaign', `<div class="form-grid"><label class="field" style="grid-column:1/-1">Name<input id="nName" placeholder="e.g. Squad Referral Loop"></label><label class="field">Channel<input id="nChan" placeholder="referrals"></label>
    <label class="field">Owner<input id="nOwner" list="owners2"><datalist id="owners2">${S.meta.owners.map(o => `<option>${esc(o)}</option>`).join('')}</datalist></label><label class="field">Planned budget (₹)<input id="nBud" type="number" min="0"></label>
    <label class="field">Status<select id="nSt"><option>planned</option><option>active</option></select></label><label class="field">Planned start<input id="nS" type="date"></label><label class="field">Planned end<input id="nE" type="date"></label>
    <label class="field" style="grid-column:1/-1">Objective<input id="nObj"></label><label class="field" style="grid-column:1/-1">Target audience<input id="nAud"></label></div>
    <p class="small muted">New campaigns appear everywhere immediately; add their daily activity in Data &amp; settings → daily_marketing.</p>`, async () => {
    const c = await api('/api/campaigns', { method: 'POST', body: { campaign_name: $('#nName').value, channel: $('#nChan').value, owner_name: $('#nOwner').value, planned_budget_inr: $('#nBud').value, status: $('#nSt').value, planned_start: $('#nS').value, planned_end: $('#nE').value, objective: $('#nObj').value, target_audience: $('#nAud').value } });
    S.meta = await api('/api/meta'); await refresh(); S.selCampaign = c.campaign_id; render(); toast('Campaign ' + c.campaign_id + ' created');
  }, 'Create');
}

// ------------------------------------------------------------------------------------------ DIAGNOSE
function diagnose(m) {
  const s = S.snap, dx = s.diagnosis, post = s.phase !== 'pre_event';
  const camps = s.campaigns.filter(c => /^C\d+$/.test(c.campaign_id));
  const stages = [['ctr', 'Impr → click'], ['lp_to_anon_start', 'Session → form start'], ['reg_rate_mature', 'Identified → registered*'], ['confirm_rate', 'Registered → confirmed'], ...(post ? [['show_rate', 'Confirmed → visitor']] : [])];
  const port = dx.portfolio_rates;
  const heat = (v, p) => { if (v == null || !p) return 'background:#f3f4f6'; const r = v / p - 1; const a = Math.min(1, Math.abs(r) / 0.35); return r >= 0 ? `background:rgba(37,125,224,${0.08 + a * 0.45})` : `background:rgba(236,70,71,${0.08 + a * 0.45})`; };
  m.innerHTML = `<div class="view-head"><div><h1>Diagnose</h1><p>Where the funnel leaks, what changed, and how much of it is real signal</p></div></div>
  <div class="card"><h3>Conversion heatmap vs portfolio</h3><div class="sub">Cell = campaign rate (relative to portfolio). Blue = better than portfolio, red = worse, grey = no data. Diverging scale centred on the portfolio rate.</div>
  <div class="table-wrap"><table class="t"><thead><tr><th>Campaign</th>${stages.map(x => `<th class="n">${x[1]}</th>`).join('')}<th>Worst stage</th></tr></thead><tbody>
  ${camps.map(c => { const r = recOf(c.campaign_id); return `<tr><td class="nowrap"><span class="swatch" style="background:${colorOf(c.campaign_id)}"></span>${esc(c.campaign_name)}</td>${stages.map(([k]) => `<td class="heat" style="${heat(c[k], port[k])}">${pct(c[k], k === 'ctr' ? 2 : 1)}<div class="tiny muted">${c[k] != null && port[k] ? (c[k] / port[k] - 1 >= 0 ? '+' : '') + ((c[k] / port[k] - 1) * 100).toFixed(0) + '%' : ''}</div></td>`).join('')}<td class="small">${r && r.bottleneck ? esc(r.bottleneck.stage) : '<span class="muted">–</span>'}</td></tr>`; }).join('')}
  <tr><td><b>Portfolio</b></td>${stages.map(([k]) => `<td class="heat">${pct(port[k], k === 'ctr' ? 2 : 1)}</td>`).join('')}<td></td></tr></tbody></table></div></div>
  <div class="grid g2 mt"><div class="card"><h3>Weekly registrations by campaign</h3><div class="sub">Change over time · hover for values</div><div class="chart-box tall"><canvas id="wkReg"></canvas></div></div>
    <div class="card"><h3>Weekly cost per registration by campaign (₹)</h3><div class="sub">Spend postings are lumpy (posted every few days), so read 2–3 week patterns, not single weeks</div><div class="chart-box tall"><canvas id="wkCpr"></canvas></div></div></div>
  <div class="grid g2 mt"><div class="card"><h3>Spend share vs ${post ? 'visitor' : 'registration'} share</h3><div class="sub">Efficiency index = outcome share ÷ spend share (1.0 = proportional)</div><div class="chart-box"><canvas id="effChart"></canvas></div></div>
    <div class="card"><h3>Data quality & population rules applied</h3><div id="dq"></div></div></div>`;
  // weekly by campaign
  api('/api/series/weekly?as_of=' + S.asOf).then(W => {
    const series = camps.map(c => W[c.campaign_id] || []); const labels = (series[0] || []).map(w => w.week_start.slice(5));
    mkChart('wkReg', { type: 'line', data: { labels, datasets: camps.map((c, i) => lineDS(c.campaign_name, series[i].map(w => w.registered), colorOf(c.campaign_id), { pointRadius: 2 })) }, options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { x: { grid: { display: false } }, y: { grid: gridOpts, beginAtZero: true } } } });
    mkChart('wkCpr', { type: 'line', data: { labels, datasets: camps.map((c, i) => lineDS(c.campaign_name, series[i].map(w => w.cpr), colorOf(c.campaign_id), { pointRadius: 2, spanGaps: true })) }, options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${inr(c.raw)}` } } }, scales: { x: { grid: { display: false } }, y: { grid: gridOpts, beginAtZero: true, suggestedMax: 600 } } } });
  }).catch(e => toast(e.message, true));
  const eff = dx.efficiency;
  mkChart('effChart', { type: 'bar', data: { labels: eff.map(e => e.name), datasets: [barDS('Share of spend', eff.map(e => e.spend_share), '#257de0'), barDS(post ? 'Share of visitors' : 'Share of registrations', eff.map(e => post ? e.vis_share : e.reg_share), '#f47230')] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${pct(c.raw)}`, afterBody: it => `Efficiency index ${eff[it[0].dataIndex].efficiency_index}` } } }, scales: { y: { grid: gridOpts, ticks: { callback: v => (v * 100) + '%' } }, x: { grid: { display: false } } } } });
  const q = s.data_quality;
  $('#dq').innerHTML = `<table class="t"><tr><td>Import-retry duplicates removed</td><td class="n">${num(q.duplicates_removed.checkins_dupes)} check-ins · ${num(q.duplicates_removed.history_dupes)} status versions · ${num(q.duplicates_removed.daily_dupes)} daily rows</td></tr>
    <tr><td>People by type (identified by cutoff)</td><td class="n">${Object.entries(q.people_by_type).map(([k, v]) => `${esc(k)} ${num(v)}`).join(' · ')}</td></tr>
    <tr><td>Check-in records</td><td class="n small">${q.breakdown.map(b => `${esc(b.person_type)}/${esc(b.result)}/${esc(b.verification)}/${esc(b.source)}: ${num(b.people)} people`).join('<br>') || '–'}</td></tr></table>
    <ul class="small muted"><li>Only external people count; internal/staff/test excluded.</li><li>Visitors = admitted <i>and</i> verified (scanner or manual); denied and pending/unverified are excluded; repeat admissions count once.</li><li>Nurture-email recipients convert worse because emails targeted people who had not registered – selection, not causation.</li><li>Reach, impressions and form starts are anonymous events; summed reach double-counts people.</li></ul>`;
}

// ------------------------------------------------------------------------------------------ DECIDE
function decide(m) {
  const s = S.snap, dx = s.diagnosis, ra = s.reallocation, T = dx.thresholds, A = s.settings.assumptions;
  const order = { 'STOP': 0, 'CHANGE': 1, 'SCALE (fix conversion)': 2, 'SCALE': 3, 'HOLD': 4, 'STOPPED': 5 };
  const recs = [...dx.recommendations].sort((a, b) => order[a.decision] - order[b.decision]);
  m.innerHTML = `<div class="view-head"><div><h1>Decide</h1><p>Scale / change / stop signals · basis: ${esc(dx.basis)}</p></div></div>
  <div class="grid g3">${recs.map(r => `<div class="rec"><div class="card-head"><b><span class="swatch" style="background:${colorOf(r.campaign_id)}"></span>${esc(r.campaign_name)}</b>${decChip(r.decision)}</div>
    <p class="small" style="margin:6px 0 0">${esc(r.why)}</p><ul>${r.evidence.map(e => `<li>${esc(e)}</li>`).join('')}${r.bottleneck ? `<li>Weakest stage: ${esc(r.bottleneck.stage)} (${pct(r.bottleneck.value)} vs ${pct(r.bottleneck.portfolio)} portfolio)</li>` : ''}${r.signals.length ? `<li>Flags: ${r.signals.map(esc).join(', ')}</li>` : ''}</ul>
    <div class="actions"><button class="btn sm" data-task="${esc(r.campaign_id)}">+ Task</button><button class="btn sm" data-dec="${esc(r.campaign_id)}">Log decision</button><button class="btn sm" data-ask="${esc(r.campaign_id)}">Ask AI</button></div></div>`).join('')}</div>
  <div class="grid g2 mt"><div class="card"><h3>Budget reallocation proposal</h3><div class="sub">${esc(ra.assumptions || '')}</div>${ra.moves.length || ra.gains.length ? `
    <table class="t"><thead><tr><th>Move from</th><th class="n">₹</th><th class="n">Regs lost (est.)</th></tr></thead><tbody>${ra.moves.map(x => `<tr><td>${esc(x.from)} <span class="pill">${esc(x.reason)}</span></td><td class="n">${inr(x.amount_inr)}</td><td class="n">${num(x.expected_regs_lost, 1)}</td></tr>`).join('') || '<tr><td colspan=3 class="muted">–</td></tr>'}</tbody></table>
    <table class="t mt"><thead><tr><th>Move to</th><th class="n">₹ (cap)</th><th class="n">Regs gained (est.)</th></tr></thead><tbody>${ra.gains.map(x => `<tr><td>${esc(x.to)}</td><td class="n">${inr(x.amount_inr)} <span class="tiny muted">(${inr(x.cap_inr)})</span></td><td class="n">${num(x.expected_regs_gained, 1)}</td></tr>`).join('') || '<tr><td colspan=3 class="muted">No SCALE recipients</td></tr>'}</tbody></table>
    <p class="small">Held in reserve: <b>${inr(ra.unallocated_reserve_inr)}</b> · net registrations <b>${num(ra.net_regs, 1)}</b> · net visitors (est.) <b>${num(ra.net_visitors_est, 1)}</b></p>` : ''}<p class="small muted">${esc(ra.note || '')}</p>
    <button class="btn" id="raAsk">Ask AI to review this proposal</button></div>
    <div class="card"><h3>Decision thresholds</h3><div class="sub">Editable · every recommendation, alert and the AI analyst use these values</div><div class="form-grid" id="thr">
    ${Object.entries(T).map(([k, v]) => `<label class="field">${esc(k)}<input data-k="${esc(k)}" type="number" step="any" value="${esc(v)}"></label>`).join('')}</div><button class="btn primary mt" id="thrSave">Save thresholds</button>
    <h3 class="mt">Forecast assumptions</h3><div class="sub">Priors used before outcomes are observable (no peeking at later data)</div><div class="form-grid" id="asm">
    <label class="field">show_rate_prior<input data-k="show_rate_prior" type="number" step="0.01" value="${esc(A.show_rate_prior)}"></label><label class="field">expected_walkins<input data-k="expected_walkins" type="number" value="${esc(A.expected_walkins)}"></label><label class="field">registration_close<input data-k="registration_close" type="date" value="${esc(A.registration_close)}"></label></div>
    <button class="btn primary mt" id="asmSave">Save assumptions</button><p class="tiny muted">Default show-rate prior 0.72 = 1 − 28% median no-show for free events (PheedLoop Event Data Lab, 1,070 events).</p></div></div>
  <div class="card mt"><h3>Decision log</h3><div class="table-wrap"><table class="t"><thead><tr><th>#</th><th>Campaign</th><th>Decision</th><th>Rationale</th><th>As of</th><th>By</th></tr></thead><tbody>
    ${S.decisions.map(d => `<tr><td>${d.id}</td><td>${esc(d.campaign_name || d.campaign_id || 'Portfolio')}</td><td>${decChip(d.decision)}</td><td class="small">${esc(d.rationale || '')}</td><td>${esc(d.as_of_date ? String(d.as_of_date).slice(0, 10) : '')}</td><td class="small">${esc(d.decided_by)}</td></tr>`).join('') || '<tr><td colspan=6 class="muted">No decisions logged yet.</td></tr>'}</tbody></table></div></div>`;
  $$('[data-task]', m).forEach(b => b.onclick = () => { const r = recOf(b.dataset.task); taskModal({ campaign_id: r.campaign_id, owner_name: r.owner_name, title: `${r.decision}: ${r.campaign_name}`, description: r.why + '\n' + r.evidence.join('\n'), priority: r.decision === 'STOP' ? 'high' : 'medium' }); });
  $$('[data-dec]', m).forEach(b => b.onclick = () => decisionModal(b.dataset.dec, recOf(b.dataset.dec)));
  $$('[data-ask]', m).forEach(b => b.onclick = () => { const r = recOf(b.dataset.ask); askCopilot(`The rules engine says ${r.decision} for ${r.campaign_name} as of ${S.asOf}. Do you agree? Check the evidence, tell me what could make this signal wrong, and recommend the next action.`); });
  $('#raAsk').onclick = () => askCopilot(`Review the budget reallocation proposal as of ${S.asOf}. Is it sensible, what are the risks, and what would you change?`);
  $('#thrSave').onclick = async () => { const body = Object.fromEntries($$('#thr input').map(i => [i.dataset.k, i.value])); try { await api('/api/settings/thresholds', { method: 'PUT', body }); await refresh(); render(); toast('Thresholds saved – signals recalculated'); } catch (e) { toast(e.message, true); } };
  $('#asmSave').onclick = async () => { const body = Object.fromEntries($$('#asm input').map(i => [i.dataset.k, i.value])); try { await api('/api/settings/assumptions', { method: 'PUT', body }); await refresh(); render(); toast('Assumptions saved – forecast recalculated'); } catch (e) { toast(e.message, true); } };
}

// ------------------------------------------------------------------------------------------ EXECUTE
function execute(m) {
  const cols = [['todo', 'To do'], ['in_progress', 'In progress'], ['blocked', 'Blocked'], ['done', 'Done']];
  const f = S.execFilter || { owner: '', campaign: '' };
  const tasks = S.tasks.filter(t => (!f.owner || t.owner_name === f.owner) && (!f.campaign || t.campaign_id === f.campaign));
  const overdue = t => t.status !== 'done' && t.due_date && t.due_date < S.asOf;
  m.innerHTML = `<div class="view-head"><div><h1>Execute</h1><p>Tasks, owners and deadlines · overdue is judged against the selected date (${esc(S.asOf)})</p></div><div class="spacer"></div>
    <div class="toolbar"><select class="inp" id="fOwner"><option value="">All owners</option>${S.meta.owners.map(o => `<option ${f.owner === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>
    <select class="inp" id="fCamp"><option value="">All campaigns</option>${S.meta.campaigns.map(c => `<option value="${esc(c.campaign_id)}" ${f.campaign === c.campaign_id ? 'selected' : ''}>${esc(c.campaign_name)}</option>`).join('')}</select>
    <button class="btn primary" id="newTask">+ New task</button></div></div>
  <div class="grid g4" style="margin-bottom:14px">${[['Open tasks', tasks.filter(t => t.status !== 'done').length], ['Overdue', tasks.filter(overdue).length], ['High priority open', tasks.filter(t => t.status !== 'done' && t.priority === 'high').length], ['Created by AI (confirmed)', tasks.filter(t => /copilot/.test(t.created_by)).length]].map(([l, v]) => `<div class="card kpi"><div class="label">${l}</div><div class="value num">${v}</div></div>`).join('')}</div>
  <div class="kanban">${cols.map(([k, l]) => { const ts = tasks.filter(t => t.status === k); return `<div class="col"><h4>${l}<span>${ts.length}</span></h4>${ts.map(t => `<div class="task pri-${esc(t.priority)}">
    <div class="tt">${esc(t.title)}</div>${t.description ? `<div class="small muted" style="margin-top:3px">${esc(t.description.slice(0, 140))}${t.description.length > 140 ? '…' : ''}</div>` : ''}
    <div class="meta">${t.campaign_name ? `<span><span class="swatch" style="background:${colorOf(t.campaign_id)}"></span>${esc(t.campaign_name)}</span>` : '<span>Portfolio</span>'}<span>👤 ${esc(t.owner_name || 'unassigned')}</span><span>📅 ${esc(t.due_date || 'no date')}</span>${overdue(t) ? '<span class="status crit">▲ Overdue</span>' : ''}${/copilot/.test(t.created_by) ? '<span class="pill">AI-proposed</span>' : ''}</div>
    <div class="row2"><select class="inp" data-st="${t.id}">${cols.map(([s, sl]) => `<option value="${s}" ${t.status === s ? 'selected' : ''}>${sl}</option>`).join('')}</select><button class="btn sm" data-edit="${t.id}">Edit</button><button class="btn sm danger" data-del="${t.id}">Delete</button></div></div>`).join('')}</div>`; }).join('')}</div>`;
  $('#fOwner').onchange = e => { S.execFilter = { ...f, owner: e.target.value }; render(); }; $('#fCamp').onchange = e => { S.execFilter = { ...f, campaign: e.target.value }; render(); };
  $('#newTask').onclick = () => taskModal({});
  $$('[data-st]', m).forEach(s => s.onchange = async () => { try { await api('/api/tasks/' + s.dataset.st, { method: 'PATCH', body: { status: s.value } }); await refresh(); render(); } catch (e) { toast(e.message, true); } });
  $$('[data-edit]', m).forEach(b => b.onclick = () => taskModal(S.tasks.find(t => t.id === Number(b.dataset.edit))));
  $$('[data-del]', m).forEach(b => b.onclick = async () => { if (!confirm('Delete this task?')) return; await api('/api/tasks/' + b.dataset.del, { method: 'DELETE' }); await refresh(); render(); toast('Task deleted'); });
}

// ------------------------------------------------------------------------------------------ PLAN 2027
const LEVERS = [['colleges', 'Partner colleges signed', 10, 120, 1], ['leads_per_college', 'Identified leads per college', 5, 40, 1], ['k', 'Referral leads per registrant (k)', 0, 0.6, 0.01], ['noshow_reduction', 'No-show reduction (relative)', 0, 0.5, 0.01],
  ['open_recovery', 'Interested/waitlisted recovered', 0, 1, 0.05], ['amb_leads', 'Ambassador leads', 200, 1200, 10], ['paid_spend', 'Paid social spend (₹)', 0, 120000, 1000], ['creator_spend', 'Creator spend (₹)', 0, 80000, 1000],
  ['plus1_rate', 'Day-2 +1 guest-pass rate', 0, 0.3, 0.01], ['walkin_mult', 'Walk-ins vs 2025 (×)', 0.5, 3, 0.1], ['college_cpl', 'College cost per lead (₹)', 20, 150, 1], ['day_cap', 'Venue cap per day', 1500, 8000, 100]];
async function plan(m) {
  const res = await api(`/api/plan?scenario=${S.plan.scenario}&overrides=${encodeURIComponent(JSON.stringify(S.plan.overrides))}`);
  const T = res.totals, mc = res.monte_carlo;
  m.innerHTML = `<div class="view-head"><div><h1>Plan 2027 · CampusFest Bengaluru</h1><p>Funnel model calibrated on 2025 actuals (replay reproduces 2,050 visitors exactly). Every lever is an assumption you can move.</p></div><div class="spacer"></div>
    <div class="seg" id="scen">${[['base', 'Base'], ['stretch', 'Stretch'], ['replay_2025', '2025 replay']].map(([k, l]) => `<button data-s="${k}" class="${S.plan.scenario === k ? 'on' : ''}">${l}</button>`).join('')}</div><button class="btn" id="planReset">Reset levers</button></div>
  <div class="grid g4">${[['Unique verified visitors', num(T.att_capped), `${T.capacity_binding ? 'capped by venue' : 'demand-limited'} · cap ${num(T.unique_cap)}`], ['Marketing spend', inr(T.spend), 'budget ₹3,00,000'], ['Cost per visitor', inr(T.cac), '2025: ₹134'], ['Day-1 load', num(T.day1_load), `vs cap ${num(res.params.day_cap)}/day`]]
    .map(([l, v, g]) => `<div class="card kpi"><div class="label">${l}</div><div class="value num">${v}</div><div class="goal">${g}</div></div>`).join('')}</div>
  <div class="grid g-2-1 mt"><div class="card"><h3>Channel funnel (model output)</h3><div class="sub">leads → registered → confirmed → visitors · ${esc(res.scenario)} scenario</div><div class="table-wrap"><table class="t"><thead><tr><th>Channel</th><th class="n">Leads</th><th class="n">Registered</th><th class="n">Confirmed</th><th class="n">Show</th><th class="n">Visitors</th><th class="n">Spend</th><th class="n">₹/visitor</th></tr></thead><tbody>
    ${Object.entries(res.channels).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${num(v.leads)}</td><td class="n">${num(v.reg)}</td><td class="n">${num(v.conf)}</td><td class="n">${pct(v.show)}</td><td class="n"><b>${num(v.att)}</b></td><td class="n">${inr(v.spend)}</td><td class="n">${v.att ? inr(v.spend / v.att) : '–'}</td></tr>`).join('')}
    <tr><td>Fixed: Show-Up Engine + reserve</td><td></td><td></td><td></td><td></td><td></td><td class="n">${inr(res.params.fixed_costs)}</td><td></td></tr>
    <tr><td><b>Total</b></td><td class="n"><b>${num(T.leads)}</b></td><td class="n"><b>${num(T.reg)}</b></td><td class="n"><b>${num(T.conf)}</b></td><td></td><td class="n"><b>${num(T.att)}</b></td><td class="n"><b>${inr(T.spend)}</b></td><td class="n">${inr(T.cac)}</td></tr></tbody></table></div>
    <div class="grid g2 mt"><div><h3>Uncertainty (Monte Carlo, ${num(mc.n)} runs)</h3><table class="t"><tr><td>P10</td><td class="n">${num(mc.p10)}</td></tr><tr><td>P50</td><td class="n"><b>${num(mc.p50)}</b></td></tr><tr><td>P90</td><td class="n">${num(mc.p90)}</td></tr><tr><td>P(beat 2025's 2,050)</td><td class="n">${pct(mc.p_beat_2025)}</td></tr><tr><td>Spend P50 / P90</td><td class="n">${inr(mc.spend_p50)} / ${inr(mc.spend_p90)}</td></tr></table><p class="tiny muted">${esc(mc.note)}</p></div>
    <div><h3>Lever contributions</h3><div class="sub">visitors lost if this lever is switched off</div><div class="chart-box short"><canvas id="contrib"></canvas></div></div></div></div>
    <div class="card"><h3>Levers</h3><div class="sub">Move a lever to see the plan respond. Hover a label for its sourcing.</div><div id="levers" style="display:grid;gap:10px"></div><button class="btn mt" id="planAsk">Ask AI to stress-test this plan</button></div></div>`;
  $('#levers').innerHTML = LEVERS.map(([k, l, mn, mx, st]) => `<label class="field" title="${esc(res.notes[k] || '')}">${esc(l)}<div class="slider-row"><input type="range" min="${mn}" max="${mx}" step="${st}" value="${res.params[k]}" data-k="${k}"><span class="num right" id="v_${k}">${num(res.params[k], 2)}</span></div></label>`).join('');
  $$('#levers input').forEach(i => { i.oninput = () => { $('#v_' + i.dataset.k).textContent = num(i.value, 2); }; i.onchange = () => { S.plan.overrides[i.dataset.k] = Number(i.value); render(); }; });
  $$('#scen button').forEach(b => b.onclick = () => { S.plan = { scenario: b.dataset.s, overrides: {} }; render(); });
  $('#planReset').onclick = () => { S.plan.overrides = {}; render(); };
  $('#planAsk').onclick = () => askCopilot(`Stress-test the 2027 ${S.plan.scenario} plan${Object.keys(S.plan.overrides).length ? ' with overrides ' + JSON.stringify(S.plan.overrides) : ''}: which assumptions matter most, what is the P10-P90 range, and which leading indicators should we watch first?`);
  const c = res.contributions; mkChart('contrib', { type: 'bar', data: { labels: Object.keys(c).map(k => ({ 'Show-Up Engine (reminders + re-confirmation)': 'Show-Up Engine', 'College Club Alliance (vs 2025 scale)': 'College Alliance', 'Squad referral loop + Day-2 +1': 'Squad referral +1', 'Ambassador pay-per-visitor': 'Ambassador pay/visit', 'Paid reach cut (frees budget, loses volume)': 'Paid reach cut' }[k] || k)), datasets: [barDS('Visitors', Object.values(c).map(v => Math.round(v)), '#257de0')] },
    options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: gridOpts }, y: { grid: { display: false }, ticks: { font: { size: 11 } } } } } });
}

// ------------------------------------------------------------------------------------------ DATA
async function data(m) {
  const D = S.dataTable; const tables = ['daily_marketing', 'targets', 'campaigns', 'people', 'interactions', 'registrations', 'registration_history', 'checkins', 'event'];
  const res = await api(`/api/data/${D.table}?limit=100&offset=${D.offset}&campaign_id=${encodeURIComponent(D.campaign_id)}&search=${encodeURIComponent(D.search)}`);
  const cols = Object.keys(res.columns);
  m.innerHTML = `<div class="view-head"><div><h1>Data &amp; settings</h1><p>Edit the underlying records – every view, forecast and the AI analyst recompute from the database on the next request.</p></div></div>
  <div class="card"><div class="toolbar"><select class="inp" id="dTable">${tables.map(t => `<option ${D.table === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
    ${cols.includes('campaign_id') ? `<select class="inp" id="dCamp"><option value="">All campaigns</option>${S.meta.campaigns.map(c => `<option value="${esc(c.campaign_id)}" ${D.campaign_id === c.campaign_id ? 'selected' : ''}>${esc(c.campaign_id)} ${esc(c.campaign_name)}</option>`).join('')}</select>` : ''}
    <input class="inp" id="dSearch" placeholder="search text…" value="${esc(D.search)}"><button class="btn" id="dGo">Filter</button><div class="spacer"></div><span class="small muted">${num(res.total)} rows · showing ${D.offset + 1}–${Math.min(D.offset + 100, res.total)}</span>
    <button class="btn sm" id="dPrev" ${D.offset ? '' : 'disabled'}>‹</button><button class="btn sm" id="dNext" ${D.offset + 100 < res.total ? '' : 'disabled'}>›</button><button class="btn primary" id="dAdd">+ Add row</button></div>
    <div class="table-wrap mt" style="max-height:480px"><table class="t"><thead><tr><th></th>${cols.map(c => `<th>${esc(c)}</th>`).join('')}<th>origin</th></tr></thead><tbody>
    ${res.rows.map(r => `<tr><td class="nowrap"><button class="btn sm" data-er="${r._row}">Edit</button> <button class="btn sm danger" data-dr="${r._row}">✕</button></td>${cols.map(c => `<td class="small nowrap">${esc(r[c] == null ? '' : String(r[c]).replace('T', ' ').slice(0, 60))}</td>`).join('')}<td class="tiny">${esc(r._origin)}${r._edited_at ? ' · edited' : ''}</td></tr>`).join('')}</tbody></table></div>
    <p class="tiny muted">Rows sharing a stable ID (import retries) are de-duplicated in analytics – editing one copy makes the most recently edited copy win.</p></div>
  <div class="grid g2 mt"><div class="card"><h3>Dataset</h3><div class="sub">Test with changed data: download the original, edit it in Excel/Sheets, upload it back. Or reset.</div>
    <div class="toolbar"><a class="btn" href="/api/dataset/original">Download original .xlsx</a><input type="file" id="upFile" accept=".xlsx"><button class="btn" id="upBtn">Upload &amp; replace source data</button><button class="btn danger" id="resetBtn">Reset everything to original</button></div>
    <p class="small muted">Upload keeps tasks, decisions and settings; reset restores the original records and default tasks/settings.</p></div>
    <div class="card"><h3>Audit log</h3><div class="sub">Every change, including AI actions confirmed by a user</div><div class="table-wrap" style="max-height:260px" id="audit"></div></div></div>`;
  $('#dTable').onchange = e => { S.dataTable = { table: e.target.value, campaign_id: '', search: '', offset: 0 }; render(); };
  if ($('#dCamp')) $('#dCamp').onchange = e => { D.campaign_id = e.target.value; D.offset = 0; render(); };
  $('#dGo').onclick = () => { D.search = $('#dSearch').value; D.offset = 0; render(); };
  $('#dPrev').onclick = () => { D.offset = Math.max(0, D.offset - 100); render(); }; $('#dNext').onclick = () => { D.offset += 100; render(); };
  const rowForm = (r = {}) => `<div class="form-grid">${cols.map(c => { const t = res.columns[c]; const v = r[c] == null ? '' : String(r[c]).replace('T', ' ').slice(0, t === 'date' ? 10 : 19);
    return `<label class="field">${esc(c)} <span class="tiny muted">${t}</span><input data-c="${esc(c)}" type="${t === 'numeric' ? 'number' : t === 'date' ? 'date' : 'text'}" step="any" value="${esc(v)}" ${t === 'timestamp' ? 'placeholder="YYYY-MM-DD HH:MM:SS"' : ''}></label>`; }).join('')}</div>`;
  const saveRow = async (bg, rowId) => { const body = { _row: rowId || undefined }; $$('input[data-c]', bg).forEach(i => { body[i.dataset.c] = i.value; }); await api('/api/data/' + D.table, { method: 'POST', body }); S.meta = await api('/api/meta'); await refresh(); render(); toast('Saved – analytics updated'); };
  $('#dAdd').onclick = () => modal(`Add ${D.table} row`, rowForm(D.table === 'daily_marketing' ? { activity_date: S.asOf, campaign_id: D.campaign_id || 'C01', platform: 'manual entry', impressions: 0, clicks: 0, reported_reach: 0, landing_page_sessions: 0, registration_starts: 0, marketing_spend_inr: 0 } : {}), bg => saveRow(bg));
  $$('[data-er]', m).forEach(b => b.onclick = () => { const r = res.rows.find(x => x._row === Number(b.dataset.er)); modal(`Edit ${D.table} row ${r._row}`, rowForm(r), bg => saveRow(bg, r._row)); });
  $$('[data-dr]', m).forEach(b => b.onclick = async () => { if (!confirm('Delete this row from the source data?')) return; await api(`/api/data/${D.table}/${b.dataset.dr}`, { method: 'DELETE' }); await refresh(); render(); toast('Row deleted'); });
  $('#upBtn').onclick = async () => { const f = $('#upFile').files[0]; if (!f) return toast('Choose an .xlsx first', true); const fd = new FormData(); fd.append('file', f); try { const r = await api('/api/dataset/upload', { method: 'POST', body: fd }); S.meta = await api('/api/meta'); await refresh(); render(); toast('Uploaded: ' + Object.entries(r.rows).map(([k, v]) => `${k} ${v}`).join(', ')); } catch (e) { toast(e.message, true); } };
  $('#resetBtn').onclick = async () => { if (!confirm('Reload the original dataset and reset tasks, decisions and settings?')) return; await api('/api/dataset/reset', { method: 'POST' }); S.meta = await api('/api/meta'); await refresh(); render(); toast('Reset to original dataset'); };
  const au = await api('/api/audit'); $('#audit').innerHTML = `<table class="t"><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th></tr></thead><tbody>${au.map(a => `<tr><td class="tiny nowrap">${esc(new Date(a.created_at).toLocaleString())}</td><td class="small">${esc(a.actor)}</td><td class="small">${esc(a.action)}</td><td class="small">${esc(a.entity)} ${esc(a.entity_id || '')}</td></tr>`).join('') || '<tr><td colspan=4 class="muted">No changes yet.</td></tr>'}</tbody></table>`;
}

// ------------------------------------------------------------------------------------------ COPILOT
function md(src) {
  // minimal, safe markdown: escape first, then format
  const lines = esc(src || '').split('\n'); let html = '', inList = null, tbl = [];
  const inline = s => s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
  const flushT = () => { if (!tbl.length) return; const rows = tbl.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r)); html += '<table>' + rows.map((r, i) => '<tr>' + r.replace(/^\s*\||\|\s*$/g, '').split('|').map(c => i === 0 ? `<th>${inline(c.trim())}</th>` : `<td>${inline(c.trim())}</td>`).join('') + '</tr>').join('') + '</table>'; tbl = []; };
  const closeL = () => { if (inList) { html += `</${inList}>`; inList = null; } };
  for (const l of lines) {
    if (/^\s*\|.*\|\s*$/.test(l)) { closeL(); tbl.push(l); continue; } flushT();
    let mm;
    if ((mm = /^\s*[-*•]\s+(.*)/.exec(l))) { if (inList !== 'ul') { closeL(); html += '<ul>'; inList = 'ul'; } html += `<li>${inline(mm[1])}</li>`; }
    else if ((mm = /^\s*\d+[.)]\s+(.*)/.exec(l))) { if (inList !== 'ol') { closeL(); html += '<ol>'; inList = 'ol'; } html += `<li>${inline(mm[1])}</li>`; }
    else if ((mm = /^#{1,4}\s+(.*)/.exec(l))) { closeL(); html += `<h4>${inline(mm[1])}</h4>`; }
    else if (!l.trim()) { closeL(); }
    else { closeL(); html += `<p>${inline(l)}</p>`; }
  }
  flushT(); closeL(); return html;
}
const SUGGEST = ['Are we on track to hit the visitor goal? What is the gap?', 'Which campaign should we cut and where should the money go?', 'Why did Paid Social get worse in March?', 'Compare cost per verified visitor across campaigns', 'How many people were admitted only via manual check-in?', 'What share of attendees were women?'];
function updateCpCtx() { const el = $('#cpCtx'); if (el) el.textContent = `Context: data as of ${S.asOf}${S.thread ? ' · thread #' + S.thread : ''}`; }
async function initCopilot() {
  $('#cpSend').onclick = sendCp; $('#cpText').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCp(); } });
  $('#cpNew').onclick = () => { S.thread = null; $('#cpBody').innerHTML = ''; $('#cpSuggest').style.display = ''; cpWelcome(); loadThreads(); updateCpCtx(); };
  $('#cpThreads').onchange = e => { if (e.target.value) openThread(Number(e.target.value)); };
  $('#cpSuggest').innerHTML = SUGGEST.map(s => `<button>${esc(s)}</button>`).join(''); $$('#cpSuggest button').forEach(b => b.onclick = () => askCopilot(b.textContent));
  cpWelcome(); loadThreads();
}
function cpWelcome() { const st = S.meta.llm; addMsg('assistant', { text: st.configured ? `Hi – I'm the growth analyst for this campaign. I answer from the live database (as of the date selected above), show my evidence, say when the data can't answer, and can draft tasks or campaign changes for you to confirm.` : `**AI provider not configured.** Set \`GEMINI_API_KEY\` (free at aistudio.google.com) or \`ANTHROPIC_API_KEY\` / \`OPENAI_API_KEY\` on the server and restart. The rest of the Growth Center works without it.` }); }
async function loadThreads() { const th = await api('/api/copilot/threads'); $('#cpThreads').innerHTML = `<option value="">History…</option>` + th.map(t => `<option value="${t.id}" ${S.thread === t.id ? 'selected' : ''}>#${t.id} ${esc((t.title || '').slice(0, 28))}</option>`).join(''); }
async function openThread(id) {
  const t = await api('/api/copilot/threads/' + id); S.thread = id; $('#cpBody').innerHTML = '';
  const acts = Object.fromEntries(t.actions.map(a => [a.id, a]));
  for (const mm of t.messages) { if (mm.role === 'user') addMsg('user', mm.content); else if (mm.role === 'system_note') addMsg('note', mm.content); else addMsg('assistant', { ...mm.content, pending: (mm.content.pending || []).map(p => ({ ...p, status: (acts[p.id] || {}).status })) }); }
  updateCpCtx();
}
function addMsg(role, c) {
  const el = document.createElement('div'); el.className = 'msg ' + role;
  if (role === 'user') el.textContent = c.text; else if (role === 'note') el.textContent = '✓ ' + c.text.replace(/Result: .*/, '');
  else {
    el.innerHTML = md(c.text || '(no answer)');
    if (c.trace && c.trace.length) { const d = document.createElement('details'); d.className = 'evidence'; d.innerHTML = `<summary>Evidence: ${c.trace.length} tool call${c.trace.length > 1 ? 's' : ''} (${c.trace.map(t => esc(t.tool)).join(', ')})${c.as_of ? ' · as of ' + esc(c.as_of) : ''}</summary>` + c.trace.map(t => `<div class="tiny" style="margin-top:6px"><b>${esc(t.tool)}</b> ${esc(JSON.stringify(t.args || {}))}${t.error ? ' <span class="status crit">▲ error</span> ' + esc(t.error) : ''}</div><pre>${esc(JSON.stringify(t.result, null, 1)).slice(0, 4000)}</pre>`).join(''); el.appendChild(d); }
    for (const p of c.pending || []) el.appendChild(pendingCard(p));
  }
  $('#cpBody').appendChild(el); $('#cpBody').scrollTop = 1e9; return el;
}
function pendingCard(p) {
  const d = document.createElement('div'); const st = p.status || 'pending'; d.className = 'pending' + (st === 'executed' ? ' done' : st === 'rejected' ? ' rej' : '');
  const fields = Object.entries(p.payload || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `<div class="tiny"><b>${esc(k)}</b>: ${esc(v)}</div>`).join('');
  d.innerHTML = `<div class="k">Proposed action #${p.id}: ${esc(p.kind)}</div><div>${esc(p.summary)}</div>${fields}<div class="toolbar" style="margin-top:6px">${st === 'pending' ? '<button class="btn primary sm" data-c>Confirm</button><button class="btn sm" data-r>Reject</button>' : `<span class="status ${st === 'executed' ? 'good' : 'info'}">${st === 'executed' ? '✓ Confirmed & executed' : '✕ Rejected'}</span>`}</div>`;
  const act = async verb => { try { const r = await api(`/api/actions/${p.id}/${verb}`, { method: 'POST' }); p.status = r.status; d.replaceWith(pendingCard(p)); await refresh(); if (S.view !== 'plan' && S.view !== 'data') render(); toast(verb === 'confirm' ? 'Action executed' : 'Action rejected'); } catch (e) { toast(e.message, true); } };
  if ($('[data-c]', d)) { $('[data-c]', d).onclick = () => act('confirm'); $('[data-r]', d).onclick = () => act('reject'); }
  return d;
}
function askCopilot(text) { $('#copilot').classList.remove('hidden'); $('#cpText').value = text; sendCp(); }
async function sendCp() {
  const ta = $('#cpText'); const text = ta.value.trim(); if (!text) return; ta.value = ''; $('#cpSuggest').style.display = 'none';
  addMsg('user', { text }); const wait = document.createElement('div'); wait.className = 'typing'; wait.textContent = 'Analysing live data…'; $('#cpBody').appendChild(wait); $('#cpSend').disabled = true;
  try { const r = await api('/api/copilot/ask', { method: 'POST', body: { message: text, thread_id: S.thread, as_of: S.asOf } }); S.thread = r.thread_id; wait.remove(); addMsg('assistant', r); loadThreads(); updateCpCtx(); }
  catch (e) { wait.remove(); addMsg('assistant', { text: 'Request failed: ' + e.message }); } finally { $('#cpSend').disabled = false; }
}

boot().catch(e => { document.getElementById('main').innerHTML = `<div class="card"><h3>Could not load</h3><p>${esc(e.message)}</p></div>`; });
