// Tools the AI Growth Analyst can call. All numbers come from the live database at call time.
const { q, pool, getSettings, audit } = require('../db');
const A = require('../analytics');
const R = require('../rules');
const P = require('../plan');
const ops = require('../ops');
const math = require('mathjs');

const limitedMath = math.create(math.all);
const limitedEvaluate = limitedMath.evaluate; // captured before disabling (mathjs security recipe)
const off = () => { throw new Error('disabled'); };
limitedMath.import({ import: off, createUnit: off, evaluate: off, parse: off, simplify: off, derivative: off, resolve: off, reviver: off }, { override: true });

const DATE = { type: 'string', description: 'Snapshot date YYYY-MM-DD (end of that IST day). Omit to use the date currently selected in the dashboard.' };

const TOOL_DEFS = [
  { name: 'get_overview', description: 'Targets vs actuals, full funnel totals, registration status mix, budget, projection/forecast and portfolio alerts for a snapshot date. Start here for most questions.',
    parameters: { type: 'object', properties: { as_of: DATE } } },
  { name: 'get_campaign_metrics', description: 'Per-campaign KPIs (identified people, registrations, confirmed, cancellations, verified visitors, spend, CPL, CPR, cost per visitor, CTR, conversion and show rates, planned budget). Optionally restrict to a trailing window of N days ending at as_of (flow metrics only).',
    parameters: { type: 'object', properties: { as_of: DATE, campaign_ids: { type: 'array', items: { type: 'string' }, description: 'e.g. ["C02","C04"]; omit for all' }, window_days: { type: 'integer', description: 'Optional trailing window length in days' } } } },
  { name: 'get_timeseries', description: 'Daily or weekly series of new identified people, registrations, spend, impressions, clicks, new verified visitors (plus cumulative and weekly CPR/CPL). For trends and "when did X change" questions.',
    parameters: { type: 'object', properties: { as_of: DATE, campaign_id: { type: 'string', description: 'Campaign id, omit for whole portfolio' }, grain: { type: 'string', enum: ['daily', 'weekly'] }, from: { type: 'string', description: 'Optional start date YYYY-MM-DD' } } } },
  { name: 'diagnose_performance', description: 'Rule-based diagnosis: SCALE/CHANGE/STOP/HOLD per campaign with evidence, bottleneck stage, conversion flags, spend-efficiency index and portfolio alerts. Thresholds come from settings.',
    parameters: { type: 'object', properties: { as_of: DATE } } },
  { name: 'propose_reallocation', description: 'Budget reallocation proposal from STOP/CHANGE campaigns to SCALE campaigns with expected registration impact (pre-event dates only).',
    parameters: { type: 'object', properties: { as_of: DATE } } },
  { name: 'query_database', description: 'Run ONE read-only SQL SELECT (PostgreSQL) for questions the other tools cannot answer (e.g. person-level counts, interaction types, names, check-in sources, specific dates). Max 200 rows. See the schema in the system prompt. Always filter person_type = \'external\' for attendee metrics and apply the as-of cutoff (timestamp < date + 1).',
    parameters: { type: 'object', properties: { sql: { type: 'string', description: 'A single SELECT/WITH statement' }, purpose: { type: 'string', description: 'What this query answers' } }, required: ['sql'] } },
  { name: 'calculate', description: 'Evaluate an arithmetic expression exactly (e.g. "(2200-2050)/2200", "93000/340"). Use for every derived number you state that no tool returned directly.',
    parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } },
  { name: 'list_tasks', description: 'List execution tasks (title, campaign, owner, due date, status, priority) and logged decisions. Overdue is judged against the as_of date.',
    parameters: { type: 'object', properties: { as_of: DATE, status: { type: 'string', enum: ['todo', 'in_progress', 'blocked', 'done', 'open'] }, owner_name: { type: 'string' }, campaign_id: { type: 'string' } } } },
  { name: 'propose_action', description: 'Propose a change to the management tool. It is NOT executed until the user clicks Confirm in the chat. kinds: create_task, update_task (task_id + fields), update_campaign (campaign_id + campaign_status/planned_budget_inr/notes), log_decision (campaign_id + decision + rationale).',
    parameters: { type: 'object', properties: {
      kind: { type: 'string', enum: ['create_task', 'update_task', 'update_campaign', 'log_decision'] },
      summary: { type: 'string', description: 'One line describing the change for the confirmation card' },
      title: { type: 'string' }, description: { type: 'string' }, campaign_id: { type: 'string' }, owner_name: { type: 'string' },
      due_date: { type: 'string', description: 'YYYY-MM-DD' }, priority: { type: 'string', enum: ['low', 'medium', 'high'] },
      task_id: { type: 'integer' }, status: { type: 'string', enum: ['todo', 'in_progress', 'blocked', 'done'] },
      campaign_status: { type: 'string', enum: ['active', 'paused', 'stopped', 'planned'] }, planned_budget_inr: { type: 'number' }, notes: { type: 'string' },
      decision: { type: 'string', enum: ['SCALE', 'CHANGE', 'STOP', 'HOLD'] }, rationale: { type: 'string' } }, required: ['kind', 'summary'] } },
  { name: 'run_plan_scenario', description: 'CampusFest 2027 Bengaluru planning model (base/stretch/replay_2025) with optional lever overrides, plus Monte Carlo range and lever contributions. Override keys: colleges, leads_per_college, k, noshow_reduction, open_recovery, paid_spend, creator_spend, amb_leads, plus1_rate, walkin_mult, college_cpl, ref_cpl, day_cap, beta.',
    parameters: { type: 'object', properties: { scenario: { type: 'string', enum: ['base', 'stretch', 'replay_2025'] },
      overrides_json: { type: 'string', description: 'JSON object of lever overrides, e.g. {"colleges":40,"k":0.15}' }, include_monte_carlo: { type: 'boolean' } } } },
  { name: 'get_data_dictionary', description: 'Metric definitions, population rules, attribution rule, assumption values, data caveats and the list of things the dataset does NOT contain. Use before answering questions about definitions or when unsure whether data exists.',
    parameters: { type: 'object', properties: {} } }
];

const SCHEMA_DOC = `Read-only views (deduplicated; use these in query_database):
v_people(person_id, person_name, person_type[external|internal|staff|test], first_seen_at, first_touch_source[campaign|walk_in|internal_registration|event_access], first_campaign_id, first_campaign_name, owner_name)
v_interactions(interaction_id, person_id, campaign_id, campaign_name, occurred_at, event_type[page_visit|brochure_download|registration_start|event_question_submitted|nurture_email_sent|nurture_email_opened|nurture_email_clicked|opted_out], detail)
v_registrations(registration_id, person_id, campaign_id, campaign_name, registered_at)
v_history(history_id, registration_id, person_id, campaign_id, effective_at, status[interested|confirmed|cancelled|waitlisted])  -- full-state versions: take latest effective_at <= cutoff per registration_id
v_checkins(event_id, person_id, registration_id, campaign_id, occurred_at, result[admitted|denied|pending], verification[verified|unverified], source[scanner|manual])
v_daily(activity_id, campaign_id, campaign_name, owner_name, activity_date, impressions, clicks, reported_reach, landing_page_sessions, registration_starts, marketing_spend_inr, platform) -- anonymous counts, not people
v_campaigns(campaign_id, campaign_name, channel, target_audience, objective, owner_name, planned_start_at, planned_end_at, plan_status, planned_budget_inr, plan_notes)
targets(effective_at, identified_external_people_goal, registration_goal, unique_external_visitors_goal, marketing_budget_inr, target_version)
event(event_name, history_start, history_end, event_starts_at, event_ends_at)
tasks(id, title, description, campaign_id, owner_name, due_date, status, priority, created_by, created_at)
decisions(id, campaign_id, decision, rationale, as_of_date, decided_by, created_at)
Timestamps are IST wall-clock (timestamp without time zone). As-of cutoff for date D: column < 'D'::date + 1.`;

const NOT_IN_DATA = ['age, gender, college/university of each person, city/locality, year of study', 'ticket price or revenue (registration appears to be free)', 'per-ad / per-creative / per-creator / per-ambassador breakdowns', 'unique reach across days (reported_reach is per day and overlaps)',
  'causal / incremental impact of any campaign (attribution is a recorded first-touch source, not an experiment)', 'sponsor deals or sponsor cash (that is the separate sponsorship dataset, not loaded here)', 'satisfaction / NPS / feedback, dwell time, session attendance inside the festival',
  'weather, competitor events, exam calendars', 'anything after 2025-04-20 (history_end)', 'the 2027 plan numbers are model assumptions, not observed data'];

async function dataDictionary() {
  const s = await getSettings();
  return {
    north_star: 'Unique verified external visitors = distinct external person_id with at least one check-in where result=admitted AND verification=verified (scanner or manual) by the cutoff. Walk-ins without registration count.',
    definitions: {
      identified: 'External people with first_seen_at <= cutoff (includes walk-ins identified at the gate).',
      registered: 'Distinct external people with a registration (registered_at <= cutoff). Internal registrations are excluded.',
      status: 'Latest registration_history version per registration at the cutoff (confirmed/cancelled/waitlisted/interested). Do not sum history rows.',
      show_rate: 'Verified visitors among registrations whose latest status is confirmed / confirmed registrations.',
      reg_rate: 'Registered / identified. reg_rate_mature uses only people identified >= 14 days before the cutoff (registration lag is 0-14 days).',
      cpl: 'Spend / identified people', cpr: 'Spend / registered people', cost_per_visitor: 'Spend / verified visitors (attributed to the person\'s first campaign).',
      spend: 'Net posted ledger amount by activity_date (negative rows are vendor credits). Drafts excluded at source.',
      attribution: 'First-touch: people.first_campaign_id. In this dataset registration and check-in campaign ids equal it. Unregistered walk-ins have no campaign (not "free").',
      targets: 'Latest target version effective at or before the cutoff (launch plan 15 Jan 2025, revised plan 15 Mar 2025).'
    },
    population_rules: ['Only person_type=external counts toward attendee goals (internal 40, staff 10, test 10 excluded).', 'Exact duplicate IDs are import retries and count once (20 check-in, 4 history, 2 daily rows).',
      'denied or pending/unverified check-ins are not attendance.', 'Daily marketing counts (impressions, clicks, reach, sessions, registration_starts) are anonymous events, not people.'],
    assumptions_in_use: s.assumptions, thresholds_in_use: s.thresholds,
    observational_caveats: ['Nurture emails were sent mostly to people who had not registered, so lower conversion among nurtured people is selection, not evidence that emails hurt.',
      'Brochure downloaders show up more often, but this is correlation (more motivated people download).'],
    not_in_data: NOT_IN_DATA
  };
}

async function resolveAsOf(args, ctx) {
  const v = (args && args.as_of) || ctx.asOf;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) throw new Error(`as_of must be YYYY-MM-DD (got ${v})`);
  return v;
}

const compactCampaign = c => ({ campaign_id: c.campaign_id, campaign_name: c.campaign_name, channel: c.channel, owner: c.owner_name, plan_status: c.plan_status,
  identified: c.identified, registered: c.registered, confirmed: c.confirmed, cancelled: c.cancelled, waitlisted: c.waitlisted, interested: c.interested, visitors: c.visitors,
  spend: c.spend, planned_budget: c.planned_budget_inr, cpl: c.cpl, cpr: c.cpr, cost_per_visitor: c.cost_per_visitor, reg_rate: c.reg_rate, reg_rate_mature: c.reg_rate_mature,
  confirm_rate: c.confirm_rate, cancel_rate: c.cancel_rate, show_rate: c.show_rate, ctr: c.ctr, impressions: c.impressions, clicks: c.clicks, lp_sessions: c.lp_sessions,
  anon_reg_starts: c.anon_reg_starts, brochure_downloaders: c.brochure_downloaders, opted_out: c.opted_out, share_of_spend: c.share_of_spend,
  trailing: c.trailing ? { days: c.trailing.days, registered: c.trailing.registered, spend: c.trailing.spend, cpr: c.trailing.cpr } : undefined });

const handlers = {
  async get_overview(args, ctx) {
    const asOf = await resolveAsOf(args, ctx); const s = await A.snapshot(asOf); const dx = R.diagnose(s);
    const t = s.totals;
    return { as_of: asOf, phase: s.phase, event: s.event, targets_vs_actual: s.target, funnel: s.funnel, status_mix: s.status_mix,
      totals: { identified: t.identified, registered: t.registered, confirmed: t.confirmed, cancelled: t.cancelled, waitlisted: t.waitlisted, interested: t.interested, visitors: t.visitors,
        visitors_with_registration: t.visitors_with_registration, spend: t.spend, cpl: t.cpl, cpr: t.cpr, cost_per_visitor: t.cost_per_visitor, reg_rate: t.reg_rate, show_rate: t.show_rate, trailing: t.trailing },
      projection: s.projection, alerts: dx.alerts, visitors_by_day: s.data_quality.visitors_by_day, anonymous_activity: s.anonymous_activity };
  },
  async get_campaign_metrics(args, ctx) {
    const asOf = await resolveAsOf(args, ctx); const ids = args.campaign_ids && args.campaign_ids.length ? new Set(args.campaign_ids.map(x => String(x).toUpperCase())) : null;
    if (args.window_days) {
      const from = A.addDays(asOf, -(Number(args.window_days) - 1));
      const rows = (await A.campaignMetrics(asOf, from)).map(A.enrich).filter(r => !ids || ids.has(r.campaign_id));
      return { as_of: asOf, window: { from, to: asOf, days: Number(args.window_days) }, note: 'Flow metrics (identified, registered, visitors, spend) are within the window; status counts are cumulative.', campaigns: rows.map(compactCampaign) };
    }
    const s = await A.snapshot(asOf);
    return { as_of: asOf, phase: s.phase, campaigns: s.campaigns.filter(c => !ids || ids.has(c.campaign_id)).map(compactCampaign), portfolio: compactCampaign({ ...s.totals, campaign_id: 'ALL', campaign_name: 'Portfolio' }) };
  },
  async get_timeseries(args, ctx) {
    const asOf = await resolveAsOf(args, ctx); let d = await A.dailySeries(asOf, args.campaign_id || null);
    if (args.from) d = d.filter(x => x.date >= args.from);
    if ((args.grain || 'weekly') === 'weekly') return { as_of: asOf, campaign_id: args.campaign_id || 'ALL', grain: 'weekly (Mon-Sun)', series: A.weekly(d) };
    return { as_of: asOf, campaign_id: args.campaign_id || 'ALL', grain: 'daily', series: d.map(({ date, identified, registered, spend, new_visitors, cum_registered, cum_spend }) => ({ date, identified, registered, spend, new_visitors, cum_registered, cum_spend })) };
  },
  async diagnose_performance(args, ctx) { const asOf = await resolveAsOf(args, ctx); const s = await A.snapshot(asOf); return R.diagnose(s); },
  async propose_reallocation(args, ctx) { const asOf = await resolveAsOf(args, ctx); const s = await A.snapshot(asOf); return R.reallocation(s, R.diagnose(s)); },
  async query_database(args) {
    const sql = String(args.sql || '').trim().replace(/;\s*$/, '');
    if (!/^(select|with)\b/i.test(sql) || /;/.test(sql)) throw new Error('Only a single SELECT/WITH statement is allowed.');
    if (/\b(insert|update|delete|drop|alter|create|grant|revoke|truncate|copy|vacuum|call|do|set|reset|pg_sleep|pg_read|lo_|dblink)\b/i.test(sql)) throw new Error('Statement contains a forbidden keyword.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN READ ONLY'); await client.query("SET LOCAL statement_timeout = '4000ms'");
      const r = await client.query(`SELECT * FROM (${sql}) _q LIMIT 200`);
      await client.query('ROLLBACK');
      return { purpose: args.purpose || null, row_count: r.rowCount, truncated: r.rowCount === 200, rows: r.rows };
    } catch (e) { try { await client.query('ROLLBACK'); } catch (_) {} throw new Error('SQL error: ' + e.message); } finally { client.release(); }
  },
  async calculate(args) {
    const expr = String(args.expression || '');
    if (expr.length > 300 || /[a-zA-Z_]{2,}\s*=|import|parse|evaluate/i.test(expr)) throw new Error('Expression not allowed.');
    const v = limitedEvaluate(expr); const n = typeof v === 'number' ? v : Number(v.toString());
    return { expression: expr, result: Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : String(v) };
  },
  async list_tasks(args, ctx) {
    const asOf = await resolveAsOf(args, ctx);
    const tasks = await ops.listTasks({ status: args.status, owner_name: args.owner_name, campaign_id: args.campaign_id });
    const decisions = (await q('SELECT id, campaign_id, decision, rationale, as_of_date, decided_by, created_at FROM decisions ORDER BY id DESC LIMIT 20')).rows;
    return { as_of: asOf, tasks: tasks.map(t => ({ ...t, overdue: t.status !== 'done' && t.due_date && t.due_date < asOf })), recent_decisions: decisions };
  },
  async propose_action(args, ctx) {
    const kind = args.kind; const payload = { ...args }; delete payload.kind; delete payload.summary;
    const v = await ops.validateAction(kind, payload); // throws on invalid input, so the model can correct itself
    const r = await q('INSERT INTO pending_actions(thread_id, kind, payload, summary) VALUES ($1,$2,$3,$4) RETURNING id', [ctx.threadId || null, kind, JSON.stringify(v), args.summary || kind]);
    ctx.pending.push({ id: r.rows[0].id, kind, payload: v, summary: args.summary || kind });
    return { status: 'awaiting_user_confirmation', pending_action_id: r.rows[0].id, kind, payload: v, instruction: 'Tell the user what will change and that they must click Confirm. Do not say it is done.' };
  },
  async run_plan_scenario(args) {
    let ov = {}; if (args.overrides_json) { try { ov = JSON.parse(args.overrides_json); } catch (e) { throw new Error('overrides_json is not valid JSON'); } }
    const res = P.scenario(args.scenario || 'base', ov);
    const round = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 1000) / 1000 : v]));
    const out = { scenario: res.scenario, ignored_overrides: res.ignored_overrides, totals: round(res.totals), channels: Object.fromEntries(Object.entries(res.channels).map(([k, v]) => [k, round(v)])),
      params: res.params, label: 'MODEL OUTPUT (assumption-driven forecast for CampusFest 2027 Bengaluru) - not observed data', assumption_notes: P.ASSUMPTION_NOTES };
    if (args.include_monte_carlo) out.monte_carlo = P.monteCarlo(res.params, 3000);
    out.lever_contributions_vs_base_params = P.contributions(res.params);
    return out;
  },
  async get_data_dictionary() { return dataDictionary(); }
};

async function execute(name, args, ctx) {
  const h = handlers[name]; if (!h) throw new Error(`Unknown tool ${name}`);
  return h(args || {}, ctx);
}

module.exports = { TOOL_DEFS, execute, SCHEMA_DOC, NOT_IN_DATA, dataDictionary };
