// Snapshot analytics. Every query is evaluated "as of" the end of a selected IST day:
//   timestamp < (as_of::date + 1)  ->  nothing that happened later can leak into an earlier snapshot.
// Population rules (from the dataset's source guidance):
//   * people: only person_type = 'external' count toward attendee goals (internal/staff/test excluded)
//   * visitors: distinct external person_id with an admitted AND verified check-in (manual or scanner)
//   * registration status: latest full-state history version per registration_id at the cutoff
//   * exact repeated IDs (import retries) count once  -> v_* views
//   * spend: net posted ledger amount (credits are negative) by activity_date
const { q, qa, getSettings } = require('./db');

const r1 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r3 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const div = (a, b) => (b ? a / b : null);
const isoDate = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return isoDate(d); };
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);

async function getEvent() {
  const r = await q('SELECT * FROM event ORDER BY _row LIMIT 1');
  return r.rows[0];
}

async function getTarget(asOf) {
  const r = await q(`SELECT * FROM targets WHERE effective_at < $1::date + 1 ORDER BY effective_at DESC, _row DESC LIMIT 1`, [asOf]);
  return r.rows[0] || null;
}

async function campaignsList() {
  const r = await q(`SELECT campaign_id, campaign_name, channel, owner_name, owner_id, target_audience, objective, planned_start_at, planned_end_at,
                            plan_status, planned_budget_inr, plan_notes, _origin FROM v_campaigns ORDER BY campaign_id`);
  return r.rows;
}

// Core per-campaign metrics as of a date, optionally over a trailing window [from, asOf].
async function campaignMetrics(asOf, from = null) {
  const p = [asOf, from];
  const sql = `
  WITH ext AS NOT MATERIALIZED (
    SELECT person_id, first_campaign_id, first_seen_at, first_touch_source FROM v_people WHERE person_type = 'external'),
  idn AS (SELECT COALESCE(first_campaign_id,'WALKIN') cid, count(*) n FROM ext
          WHERE first_seen_at < $1::date + 1 AND ($2::date IS NULL OR first_seen_at >= $2::date) GROUP BY 1),
  regs AS (SELECT r.registration_id, r.person_id, COALESCE(r.campaign_id,'UNATTRIBUTED') cid, r.registered_at
           FROM v_registrations r JOIN ext USING (person_id) WHERE r.registered_at < $1::date + 1),
  regp AS (SELECT DISTINCT person_id FROM regs),
  regn AS (SELECT cid, count(DISTINCT person_id) n FROM regs WHERE ($2::date IS NULL OR registered_at >= $2::date) GROUP BY 1),
  st AS (SELECT DISTINCT ON (h.registration_id) h.registration_id, h.status FROM v_history h
         JOIN regs USING (registration_id) WHERE h.effective_at < $1::date + 1
         ORDER BY h.registration_id, h.effective_at DESC, h.history_id DESC),
  stc AS (SELECT regs.cid, count(*) FILTER (WHERE st.status='confirmed') confirmed, count(*) FILTER (WHERE st.status='cancelled') cancelled,
                 count(*) FILTER (WHERE st.status='waitlisted') waitlisted, count(*) FILTER (WHERE st.status='interested') interested
          FROM regs JOIN st USING (registration_id) GROUP BY 1),
  vis AS (SELECT DISTINCT c.person_id FROM v_checkins c JOIN people pp ON pp.person_id = c.person_id AND pp.person_type = 'external'
          WHERE c.result='admitted' AND c.verification='verified' AND c.occurred_at < $1::date + 1
            AND ($2::date IS NULL OR c.occurred_at >= $2::date)),
  visn AS (SELECT COALESCE(e.first_campaign_id,'WALKIN') cid, count(*) n,
                  count(regp.person_id) with_reg
           FROM vis JOIN ext e USING (person_id) LEFT JOIN regp USING (person_id) GROUP BY 1),
  confvis AS (SELECT regs.cid, count(DISTINCT regs.person_id) n FROM regs JOIN st USING (registration_id) JOIN vis USING (person_id)
              WHERE st.status='confirmed' GROUP BY 1),
  ints AS (SELECT COALESCE(i.campaign_id,'WALKIN') cid,
             count(DISTINCT i.person_id) FILTER (WHERE i.event_type='registration_start') reg_starters,
             count(DISTINCT i.person_id) FILTER (WHERE i.event_type='brochure_download') brochure,
             count(DISTINCT i.person_id) FILTER (WHERE i.event_type='opted_out') opted_out,
             count(DISTINCT i.person_id) FILTER (WHERE i.event_type='nurture_email_sent') nurtured
           FROM v_interactions i JOIN ext USING (person_id)
           WHERE i.occurred_at < $1::date + 1 AND ($2::date IS NULL OR i.occurred_at >= $2::date) GROUP BY 1),
  sp AS (SELECT campaign_id cid, sum(marketing_spend_inr) spend, sum(impressions) impressions, sum(clicks) clicks,
                sum(reported_reach) reach_sum, sum(landing_page_sessions) lp_sessions, sum(registration_starts) anon_reg_starts,
                count(*) FILTER (WHERE marketing_spend_inr <> 0) spend_days, max(activity_date) last_activity, min(activity_date) first_activity
         FROM v_daily WHERE activity_date <= $1::date AND ($2::date IS NULL OR activity_date >= $2::date) GROUP BY 1),
  mat AS (SELECT COALESCE(e.first_campaign_id,'WALKIN') cid, count(*) n,
                 count(regp.person_id) reg
          FROM ext e LEFT JOIN regp USING (person_id) WHERE e.first_touch_source = 'campaign' AND e.first_seen_at < $1::date + 1 - 14 GROUP BY 1),
  ids AS (SELECT cid FROM idn UNION SELECT cid FROM regn UNION SELECT cid FROM sp UNION SELECT cid FROM visn UNION SELECT campaign_id FROM v_campaigns)
  SELECT ids.cid AS campaign_id, COALESCE(idn.n,0) identified, COALESCE(regn.n,0) registered,
         COALESCE(stc.confirmed,0) confirmed, COALESCE(stc.cancelled,0) cancelled, COALESCE(stc.waitlisted,0) waitlisted, COALESCE(stc.interested,0) interested,
         COALESCE(visn.n,0) visitors, COALESCE(visn.with_reg,0) visitors_with_registration, COALESCE(confvis.n,0) confirmed_visitors,
         COALESCE(ints.reg_starters,0) identified_reg_starters, COALESCE(ints.brochure,0) brochure_downloaders, COALESCE(ints.opted_out,0) opted_out, COALESCE(ints.nurtured,0) nurtured,
         COALESCE(sp.spend,0) spend, COALESCE(sp.impressions,0) impressions, COALESCE(sp.clicks,0) clicks, COALESCE(sp.reach_sum,0) reported_reach_sum,
         COALESCE(sp.lp_sessions,0) lp_sessions, COALESCE(sp.anon_reg_starts,0) anon_reg_starts, sp.last_activity, sp.first_activity,
         COALESCE(mat.n,0) mature_identified, COALESCE(mat.reg,0) mature_registered
  FROM ids LEFT JOIN idn USING (cid) LEFT JOIN regn USING (cid) LEFT JOIN stc USING (cid) LEFT JOIN visn USING (cid)
       LEFT JOIN confvis USING (cid) LEFT JOIN ints USING (cid) LEFT JOIN sp USING (cid) LEFT JOIN mat USING (cid)
  ORDER BY 1`;
  const r = await qa(sql, p);
  return r.rows;
}

function enrich(m) {
  // Note: status counts are cumulative (status of every registration so far) even in windowed calls.
  const regAll = m.confirmed + m.cancelled + m.waitlisted + m.interested;
  return {
    ...m,
    ctr: r3(div(m.clicks, m.impressions)),
    lp_to_anon_start: r3(div(m.anon_reg_starts, m.lp_sessions)),
    reg_rate: r3(div(m.registered, m.identified)),            // identified person -> registered
    reg_rate_mature: r3(div(m.mature_registered, m.mature_identified)), // same, only people identified >=14 days ago (registration lag is 0-14 days)
    confirm_rate: r3(div(m.confirmed, regAll)),
    cancel_rate: r3(div(m.cancelled, regAll)),
    open_rate: r3(div(m.waitlisted + m.interested, regAll)),   // registrations stuck in interested/waitlisted
    show_rate: r3(div(m.confirmed_visitors, m.confirmed)),     // confirmed registrant -> verified visitor
    visit_per_reg: r3(div(m.visitors_with_registration, m.registered)),
    cpl: r1(div(m.spend, m.identified)),
    cpr: r1(div(m.spend, m.registered)),
    cost_per_visitor: r1(div(m.spend, m.visitors)),
    cpm: r1(div(m.spend * 1000, m.impressions)),
    cpc: r1(div(m.spend, m.clicks))
  };
}

function sumRows(rows) {
  const keys = ['identified', 'registered', 'confirmed', 'cancelled', 'waitlisted', 'interested', 'visitors', 'visitors_with_registration', 'confirmed_visitors',
    'identified_reg_starters', 'mature_identified', 'mature_registered', 'brochure_downloaders', 'opted_out', 'nurtured', 'spend', 'impressions', 'clicks', 'reported_reach_sum', 'lp_sessions', 'anon_reg_starts'];
  const t = { campaign_id: 'ALL' }; for (const k of keys) t[k] = rows.reduce((s, r) => s + Number(r[k] || 0), 0);
  return t;
}

async function dailySeries(asOf, campaignId = null) {
  const sql = `
  WITH days AS (SELECT generate_series((SELECT history_start FROM event LIMIT 1), $1::date, interval '1 day')::date d),
  ext AS (SELECT person_id, first_campaign_id, first_seen_at FROM v_people WHERE person_type='external'),
  idn AS (SELECT first_seen_at::date d, count(*) n FROM ext WHERE ($2::text IS NULL OR first_campaign_id=$2) GROUP BY 1),
  regn AS (SELECT r.registered_at::date d, count(DISTINCT r.person_id) n FROM v_registrations r JOIN ext USING(person_id)
           WHERE ($2::text IS NULL OR r.campaign_id=$2) GROUP BY 1),
  sp AS (SELECT activity_date d, sum(marketing_spend_inr) spend, sum(impressions) impressions, sum(clicks) clicks, sum(landing_page_sessions) lp
         FROM v_daily WHERE ($2::text IS NULL OR campaign_id=$2) GROUP BY 1),
  vis AS (SELECT first_day d, count(*) n FROM (SELECT c.person_id, min(c.occurred_at)::date first_day FROM v_checkins c JOIN ext e USING(person_id)
          WHERE c.result='admitted' AND c.verification='verified' AND ($2::text IS NULL OR e.first_campaign_id=$2) GROUP BY 1) x GROUP BY 1)
  SELECT to_char(days.d,'YYYY-MM-DD') date, COALESCE(idn.n,0) identified, COALESCE(regn.n,0) registered, COALESCE(sp.spend,0) spend,
         COALESCE(sp.impressions,0) impressions, COALESCE(sp.clicks,0) clicks, COALESCE(sp.lp,0) lp_sessions, COALESCE(vis.n,0) new_visitors
  FROM days LEFT JOIN idn ON idn.d=days.d LEFT JOIN regn ON regn.d=days.d LEFT JOIN sp ON sp.d=days.d LEFT JOIN vis ON vis.d=days.d ORDER BY days.d`;
  const r = await qa(sql, [asOf, campaignId]);
  let ci = 0, cr = 0, cs = 0, cv = 0;
  return r.rows.map(x => ({ ...x, cum_identified: (ci += x.identified), cum_registered: (cr += x.registered), cum_spend: (cs += x.spend), cum_visitors: (cv += x.new_visitors) }));
}

function weekly(daily) {
  const out = {};
  for (const d of daily) {
    const dt = new Date(d.date + 'T00:00:00Z'); const dow = (dt.getUTCDay() + 6) % 7; dt.setUTCDate(dt.getUTCDate() - dow);
    const wk = isoDate(dt);
    out[wk] = out[wk] || { week_start: wk, identified: 0, registered: 0, spend: 0, impressions: 0, clicks: 0, new_visitors: 0 };
    for (const k of ['identified', 'registered', 'spend', 'impressions', 'clicks', 'new_visitors']) out[wk][k] += d[k];
  }
  return Object.values(out).map(w => ({ ...w, cpr: r1(div(w.spend, w.registered)), cpl: r1(div(w.spend, w.identified)) }));
}

// Weekly (Mon-Sun) registrations, identified and spend for every campaign in one pass.
async function weeklyByCampaign(asOf) {
  const r = await qa(`
  WITH ext AS (SELECT person_id, first_campaign_id, first_seen_at FROM v_people WHERE person_type='external'),
  weeks AS (SELECT generate_series(date_trunc('week',(SELECT history_start FROM event LIMIT 1))::date, $1::date, interval '7 day')::date wk),
  camps AS (SELECT campaign_id FROM v_campaigns),
  grid AS (SELECT wk, campaign_id FROM weeks CROSS JOIN camps),
  regs AS (SELECT date_trunc('week', r.registered_at)::date wk, r.campaign_id, count(DISTINCT r.person_id) n FROM v_registrations r JOIN ext USING(person_id)
           WHERE r.registered_at < $1::date + 1 GROUP BY 1,2),
  idn AS (SELECT date_trunc('week', first_seen_at)::date wk, first_campaign_id campaign_id, count(*) n FROM ext WHERE first_seen_at < $1::date + 1 GROUP BY 1,2),
  sp AS (SELECT date_trunc('week', activity_date)::date wk, campaign_id, sum(marketing_spend_inr) spend FROM v_daily WHERE activity_date <= $1::date GROUP BY 1,2)
  SELECT to_char(grid.wk,'YYYY-MM-DD') week_start, grid.campaign_id, COALESCE(regs.n,0) registered, COALESCE(idn.n,0) identified, COALESCE(sp.spend,0) spend
  FROM grid LEFT JOIN regs USING (wk, campaign_id) LEFT JOIN idn USING (wk, campaign_id) LEFT JOIN sp USING (wk, campaign_id) ORDER BY 1, 2`, [asOf]);
  const out = {};
  for (const x of r.rows) (out[x.campaign_id] = out[x.campaign_id] || []).push({ ...x, cpr: r1(div(x.spend, x.registered)), cpl: r1(div(x.spend, x.identified)) });
  return out;
}

async function statusMix(asOf) {
  const r = await qa(`
    WITH regs AS (SELECT r.registration_id FROM v_registrations r JOIN v_people p USING(person_id)
                  WHERE p.person_type='external' AND r.registered_at < $1::date + 1),
    st AS (SELECT DISTINCT ON (h.registration_id) h.registration_id, h.status FROM v_history h JOIN regs USING(registration_id)
           WHERE h.effective_at < $1::date + 1 ORDER BY h.registration_id, h.effective_at DESC, h.history_id DESC)
    SELECT status, count(*) n FROM st GROUP BY 1 ORDER BY 2 DESC`, [asOf]);
  return Object.fromEntries(r.rows.map(x => [x.status, x.n]));
}

async function checkinQuality(asOf) {
  const r = await q(`
    SELECT p.person_type, c.result, c.verification, c.source, count(*) events, count(DISTINCT c.person_id) people
    FROM v_checkins c LEFT JOIN v_people p USING(person_id) WHERE c.occurred_at < $1::date + 1 GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`, [asOf]);
  const days = await q(`
    SELECT c.occurred_at::date::text AS day, count(DISTINCT c.person_id) visitors FROM v_checkins c JOIN v_people p USING(person_id)
    WHERE p.person_type='external' AND c.result='admitted' AND c.verification='verified' AND c.occurred_at < $1::date + 1 GROUP BY 1 ORDER BY 1`, [asOf]);
  const dup = await q(`SELECT (SELECT count(*) FROM checkins) - (SELECT count(*) FROM v_checkins) checkins_dupes,
                              (SELECT count(*) FROM registration_history) - (SELECT count(*) FROM v_history) history_dupes,
                              (SELECT count(*) FROM daily_marketing) - (SELECT count(*) FROM v_daily) daily_dupes`);
  const types = await q(`SELECT person_type, count(*) n FROM v_people WHERE first_seen_at < $1::date + 1 GROUP BY 1`, [asOf]);
  return { breakdown: r.rows, visitors_by_day: days.rows, duplicates_removed: dup.rows[0], people_by_type: Object.fromEntries(types.rows.map(x => [x.person_type, x.n])) };
}

// ------------------------------------------------------------------------------------------------
async function snapshot(asOf) {
  const settings = await getSettings();
  const ev = await getEvent();
  const histEnd = ev.history_end, eventStart = ev.event_starts_at.slice(0, 10), eventEnd = ev.event_ends_at.slice(0, 10);
  const target = await getTarget(asOf);
  const camps = await campaignsList();
  const win = settings.thresholds.window_days;
  const from = addDays(asOf, -(win - 1));
  const [lifetime, trailing, daily, mix, quality] = await Promise.all([
    campaignMetrics(asOf), campaignMetrics(asOf, from), dailySeries(asOf), statusMix(asOf), checkinQuality(asOf)]);
  const meta = Object.fromEntries(camps.map(c => [c.campaign_id, c]));
  const name = id => (meta[id] ? meta[id].campaign_name : id === 'WALKIN' ? 'Walk-ins (no campaign)' : id);
  const trailBy = Object.fromEntries(trailing.map(t => [t.campaign_id, t]));
  const rows = lifetime.map(m => {
    const e = enrich(m); const t = trailBy[m.campaign_id] || {};
    if (m.campaign_id === 'WALKIN') { e.cpl = e.cpr = e.cost_per_visitor = null; } // no campaign, no attributable cost (not "free")
    const c = meta[m.campaign_id] || {};
    return {
      ...e, campaign_name: name(m.campaign_id), channel: c.channel || (m.campaign_id === 'WALKIN' ? 'walk_in' : null), owner_name: c.owner_name || null,
      plan_status: c.plan_status || null, planned_budget_inr: c.planned_budget_inr == null ? null : Number(c.planned_budget_inr),
      budget_used: div(e.spend, c.planned_budget_inr), planned_start_at: c.planned_start_at || null, planned_end_at: c.planned_end_at || null,
      days_live: m.first_activity ? daysBetween(String(m.first_activity).slice(0, 10), asOf) + 1 : 0,
      trailing: { days: win, from, identified: t.identified || 0, registered: t.registered || 0, spend: t.spend || 0, visitors: t.visitors || 0,
        cpr: r1(div(t.spend, t.registered)), cpl: r1(div(t.spend, t.identified)) }
    };
  }).filter(r => r.identified || r.registered || r.spend || r.visitors || meta[r.campaign_id]);
  const totals = enrich(sumRows(rows));
  const tTrail = sumRows(trailing);
  totals.trailing = { days: win, from, identified: tTrail.identified, registered: tTrail.registered, spend: tTrail.spend, cpr: r1(div(tTrail.spend, tTrail.registered)) };
  for (const r of rows) r.share_of_spend = r3(div(r.spend, totals.spend));

  // ---- targets vs actuals ----
  const phase = asOf < eventStart ? 'pre_event' : asOf <= eventEnd ? 'during_event' : 'post_event';
  const vsTarget = target ? {
    version: target.target_version, effective_at: target.effective_at,
    identified: { actual: totals.identified, goal: target.identified_external_people_goal, pct: r3(div(totals.identified, target.identified_external_people_goal)) },
    registrations: { actual: totals.registered, goal: target.registration_goal, pct: r3(div(totals.registered, target.registration_goal)) },
    visitors: { actual: totals.visitors, goal: target.unique_external_visitors_goal, pct: r3(div(totals.visitors, target.unique_external_visitors_goal)) },
    budget: { spent: totals.spend, budget: target.marketing_budget_inr, pct: r3(div(totals.spend, target.marketing_budget_inr)), remaining: target.marketing_budget_inr - totals.spend }
  } : null;

  // ---- projection (explicit assumptions; never uses post-cutoff outcomes) ----
  const A = settings.assumptions;
  const regClose = A.registration_close || addDays(eventStart, -1);
  const daysLeftReg = Math.max(0, daysBetween(asOf, regClose));
  const runRate = tTrail.registered / win; // registrations/day over trailing window
  const projRegs = totals.registered + runRate * daysLeftReg;
  const confirmShare = div(totals.confirmed, totals.confirmed + totals.cancelled + totals.waitlisted + totals.interested) ?? 0.89;
  let projection;
  if (phase === 'pre_event') {
    const projVisitors = (totals.confirmed + runRate * daysLeftReg * confirmShare) * A.show_rate_prior + A.expected_walkins;
    const campEnd = camps.reduce((m, c) => (c.planned_end_at && c.planned_end_at.slice(0, 10) > m ? c.planned_end_at.slice(0, 10) : m), eventEnd);
    const burn = tTrail.spend / win; const daysLeftCamp = Math.max(0, daysBetween(asOf, campEnd));
    projection = {
      method: `Registrations: current + trailing ${win}-day run rate x days until registration close (${regClose}). Visitors: (confirmed now + projected new registrations x current confirm share) x show-rate prior + walk-in prior.`,
      assumptions: { show_rate_prior: A.show_rate_prior, expected_walkins: A.expected_walkins, registration_close: regClose, run_rate_per_day: r1(runRate), confirm_share: r3(confirmShare) },
      registrations_at_close: Math.round(projRegs), visitors: Math.round(projVisitors),
      spend_at_campaign_end: Math.round(totals.spend + burn * daysLeftCamp), daily_burn: r1(burn), days_left: daysLeftReg,
      required_regs_per_day: target && daysLeftReg > 0 ? r1(Math.max(0, target.registration_goal - totals.registered) / daysLeftReg) : null,
      label: 'forecast (assumption-based)'
    };
  } else {
    projection = { method: 'Event has started; visitor numbers are actuals from verified check-ins (no forecast needed).', visitors: totals.visitors, label: phase === 'post_event' ? 'actual' : 'partial actual (event in progress)' };
  }

  const external = quality.people_by_type.external || 0;
  return {
    as_of: asOf, phase, event: { name: ev.event_name, starts_at: ev.event_starts_at, ends_at: ev.event_ends_at, history_start: ev.history_start, history_end: histEnd, currency: ev.currency },
    target: vsTarget, totals, campaigns: rows, status_mix: mix, projection,
    funnel: [
      { stage: 'Identified external people', n: totals.identified, note: 'people.person_type=external, first_seen_at <= as-of' },
      { stage: 'Started registration (identified)', n: totals.identified_reg_starters, note: 'distinct people with a registration_start interaction' },
      { stage: 'Registered', n: totals.registered, note: 'distinct external people with a registration' },
      { stage: 'Confirmed (latest status)', n: totals.confirmed, note: 'latest registration_history status = confirmed' },
      { stage: 'Verified unique visitors', n: totals.visitors, note: 'admitted + verified check-in; includes unregistered walk-ins' }
    ],
    anonymous_activity: { impressions: totals.impressions, clicks: totals.clicks, reported_reach_sum: totals.reported_reach_sum, lp_sessions: totals.lp_sessions, anon_reg_starts: totals.anon_reg_starts,
      caveat: 'Anonymous platform events, not people. Summed daily reach double-counts the same people across days.' },
    data_quality: { ...quality, external_people: external },
    daily, weekly: weekly(daily), settings
  };
}

module.exports = { snapshot, weeklyByCampaign, campaignMetrics, dailySeries, weekly, enrich, getTarget, getEvent, campaignsList, addDays, daysBetween };
