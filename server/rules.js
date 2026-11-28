// Diagnosis + decision support built on a snapshot. Thresholds live in the settings table (editable in the UI).
const r1 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r3 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
const div = (a, b) => (b ? a / b : null);
const SKIP = new Set(['WALKIN', 'UNATTRIBUTED']);

function diagnose(s) {
  const T = s.settings.thresholds; const tot = s.totals;
  const post = s.phase !== 'pre_event';
  const blendedCPR = div(tot.spend, tot.registered);
  const blendedCPV = div(tot.spend, tot.visitors);
  const port = { reg_rate: tot.reg_rate, reg_rate_mature: tot.reg_rate_mature, confirm_rate: tot.confirm_rate, cancel_rate: tot.cancel_rate, show_rate: tot.show_rate, ctr: tot.ctr, lp_to_anon_start: tot.lp_to_anon_start };
  const recs = []; const alerts = [];

  for (const c of s.campaigns) {
    if (SKIP.has(c.campaign_id)) continue;
    const ev = []; const signals = [];
    const tr = c.trailing;
    const trailCPR = tr.registered > 0 && tr.spend > 0 ? tr.spend / tr.registered : null;
    const effCPR = trailCPR ?? (c.registered ? c.spend / c.registered : null); // lumpy postings: fall back to lifetime CPR
    const ratio = div(effCPR, blendedCPR);
    const thin = tr.registered < T.min_regs_for_signal;
    ev.push(`Lifetime: ${c.registered} registrations for INR ${fmt(c.spend)} (CPR ${fmt(c.cpr)}) vs portfolio CPR ${fmt(r1(blendedCPR))}.`);
    ev.push(`Trailing ${tr.days}d (${tr.from}..${s.as_of}): ${tr.registered} registrations, INR ${fmt(tr.spend)} spend${trailCPR ? `, CPR ${fmt(r1(trailCPR))}` : ''}.`);

    let decision = 'HOLD', why = 'Efficiency within normal range.';
    if (c.plan_status === 'stopped') { decision = 'STOPPED'; why = 'Campaign is marked stopped in the plan.'; }
    else if (!post) {
      const lifeRatio = div(c.registered ? c.spend / c.registered : null, blendedCPR);
      if (c.registered < T.min_regs_for_signal) { decision = 'HOLD'; why = `Too little evidence (${c.registered} registrations) - keep testing before acting.`; signals.push('insufficient_evidence'); }
      else if (tr.spend > 0 && tr.registered === 0) {
        decision = lifeRatio >= 1 ? 'STOP' : 'CHANGE';
        why = `Spent INR ${fmt(tr.spend)} in the last ${tr.days} days with zero new registrations` + (decision === 'STOP' ? ' and lifetime CPR is above portfolio.' : '; lifetime CPR is still healthy, so investigate before cutting.');
      }
      else if (thin && ratio != null && ratio >= T.change_cpr_ratio) { decision = 'CHANGE'; why = `Recent CPR is ${r1(ratio)}x portfolio but on only ${tr.registered} registrations (< ${T.min_regs_for_signal}); lifetime ratio ${r1(lifeRatio)}x. Investigate (posting lag, paused activity) rather than cut.`; signals.push('thin_recent_volume'); }
      else if (ratio != null && ratio >= T.change_cpr_ratio && c.days_live < (T.min_days_live || 14)) { decision = 'CHANGE'; why = `CPR is ${r1(ratio)}x portfolio, but the campaign has only been live ${c.days_live} days (< ${T.min_days_live || 14}); launch costs post as lumps. Fix and re-check before cutting.`; signals.push('too_early'); }
      else if (ratio != null && ratio >= T.stop_cpr_ratio && lifeRatio >= T.change_cpr_ratio) { decision = 'STOP'; why = `Trailing CPR is ${r1(ratio)}x the portfolio average (stop threshold ${T.stop_cpr_ratio}x) and lifetime CPR is ${r1(lifeRatio)}x - persistent underperformance. Cut/pause and move budget.`; }
      else if (ratio != null && ratio >= T.change_cpr_ratio) { decision = 'CHANGE'; why = `Trailing CPR is ${r1(ratio)}x the portfolio average (change threshold ${T.change_cpr_ratio}x${ratio >= T.stop_cpr_ratio ? `; stop not triggered because lifetime ratio is only ${r1(lifeRatio)}x` : ''}). Fix targeting/creative before adding budget.`; }
      else if (ratio != null && ratio <= T.scale_cpr_ratio && !thin) { decision = 'SCALE'; why = `Trailing CPR is ${r1(ratio)}x the portfolio average (scale threshold ${T.scale_cpr_ratio}x) with ${tr.registered} recent registrations.`; }
      else if (thin) signals.push('thin_recent_volume');
    } else {
      const cpvRatio = div(c.cost_per_visitor, blendedCPV);
      ev.push(`Outcome: ${c.visitors} verified visitors, cost per visitor INR ${fmt(c.cost_per_visitor)} vs portfolio ${fmt(r1(blendedCPV))}; confirmed->visitor show rate ${pct(c.show_rate)} (portfolio ${pct(tot.show_rate)}).`);
      if (cpvRatio != null && cpvRatio >= T.stop_cpr_ratio) { decision = 'STOP'; why = `Next edition: cost per verified visitor is ${r1(cpvRatio)}x the portfolio - cut or rebuild.`; }
      else if ((cpvRatio != null && cpvRatio >= T.change_cpr_ratio) || (c.show_rate != null && c.show_rate < T.show_rate_flag)) { decision = 'CHANGE'; why = `Next edition: ${c.show_rate < T.show_rate_flag ? `low show rate (${pct(c.show_rate)} < ${pct(T.show_rate_flag)})` : `cost per visitor ${r1(cpvRatio)}x portfolio`} - fix before reinvesting.`; }
      else if (cpvRatio != null && cpvRatio <= T.scale_cpr_ratio) { decision = 'SCALE'; why = `Next edition: cost per verified visitor ${r1(cpvRatio)}x portfolio with show rate ${pct(c.show_rate)}.`; }
      else why = 'Next edition: performance close to portfolio average.';
    }
    // Conversion bottlenecks (apply in any phase)
    if (c.cancel_rate != null && c.cancel_rate >= T.cancel_rate_flag) signals.push('high_cancellations');
    const rr = c.reg_rate_mature ?? c.reg_rate, prr = port.reg_rate_mature ?? port.reg_rate;
    if (rr != null && prr && c.mature_identified >= 30 && rr < T.reg_rate_flag_ratio * prr) signals.push('weak_identified_to_registered');
    if (post && c.show_rate != null && c.show_rate < T.show_rate_flag) signals.push('weak_show_rate');
    if (signals.includes('high_cancellations') || signals.includes('weak_identified_to_registered')) {
      ev.push(`Conversion: identified->registered ${pct(c.reg_rate_mature ?? c.reg_rate)} for the 14-day-matured cohort (portfolio ${pct(port.reg_rate_mature ?? port.reg_rate)}), cancellations ${pct(c.cancel_rate)} (flag ${pct(T.cancel_rate_flag)}).`);
      if (decision === 'HOLD' || decision === 'SCALE') { decision = decision === 'SCALE' ? 'SCALE (fix conversion)' : 'CHANGE'; why += ' Conversion bottleneck detected.'; }
    }
    const bottleneck = worstStage(c, port, post);
    recs.push({ campaign_id: c.campaign_id, campaign_name: c.campaign_name, owner_name: c.owner_name, decision, why, evidence: ev, signals, bottleneck,
      metrics: { cpr_lifetime: c.cpr, cpr_trailing: r1(trailCPR), cpr_ratio: r3(ratio), cost_per_visitor: c.cost_per_visitor, reg_rate: c.reg_rate, cancel_rate: c.cancel_rate, show_rate: c.show_rate,
        spend: c.spend, planned_budget: c.planned_budget_inr, budget_used: r3(c.budget_used), registered: c.registered, visitors: c.visitors, trailing_regs: tr.registered, trailing_spend: tr.spend } });
  }

  // ---- portfolio-level alerts ----
  if (s.target) {
    const t = s.target;
    if (s.phase === 'pre_event' && s.projection) {
      const p = s.projection;
      const early = (s.daily || []).length < 28;
      if (p.registrations_at_close < t.registrations.goal) alerts.push({ level: early ? 'info' : 'high', kind: 'target_gap', text: `Registrations projected at ${fmt(p.registrations_at_close)} by close vs goal ${fmt(t.registrations.goal)} (${pct(div(p.registrations_at_close, t.registrations.goal))}). Need ${fmt(p.required_regs_per_day)}/day vs current ${fmt(p.assumptions.run_rate_per_day)}/day.${early ? ' Early in the campaign - low-confidence run rate.' : ''}` });
      if (p.visitors < t.visitors.goal) alerts.push({ level: early ? 'info' : 'high', kind: 'visitor_gap', text: `Visitor forecast ${fmt(p.visitors)} vs goal ${fmt(t.visitors.goal)} (assumes show-rate prior ${pct(p.assumptions.show_rate_prior)} and ${p.assumptions.expected_walkins} walk-ins).` });
      if (p.spend_at_campaign_end > t.budget.budget) alerts.push({ level: 'medium', kind: 'budget_overrun', text: `At the current burn (INR ${fmt(p.daily_burn)}/day) spend reaches INR ${fmt(p.spend_at_campaign_end)} vs budget INR ${fmt(t.budget.budget)}.` });
    } else {
      for (const [k, label] of [['visitors', 'Unique verified external visitors'], ['registrations', 'Registered external people'], ['identified', 'Identified external people']]) {
        const x = t[k]; alerts.push({ level: x.pct >= 1 ? 'good' : x.pct >= 0.9 ? 'medium' : 'high', kind: `final_${k}`, text: `${label}: ${fmt(x.actual)} vs goal ${fmt(x.goal)} (${pct(x.pct)}).` });
      }
    }
  }
  // Spend concentration vs registration share
  const eff = s.campaigns.filter(c => !SKIP.has(c.campaign_id) && c.spend > 0).map(c => ({ id: c.campaign_id, name: c.campaign_name, spend_share: div(c.spend, tot.spend), reg_share: div(c.registered, tot.registered), vis_share: div(c.visitors, tot.visitors) }))
    .map(x => ({ ...x, efficiency_index: r3(div(post ? x.vis_share : x.reg_share, x.spend_share)) }));
  const worst = [...eff].sort((a, b) => a.efficiency_index - b.efficiency_index)[0];
  if (worst && worst.efficiency_index < 0.7) alerts.push({ level: 'medium', kind: 'spend_concentration', text: `${worst.name} takes ${pct(worst.spend_share)} of spend but delivers ${pct(post ? worst.vis_share : worst.reg_share)} of ${post ? 'visitors' : 'registrations'} (efficiency index ${worst.efficiency_index}).` });
  // Week-over-week momentum
  const d = s.daily; if (d.length >= 14) {
    const last7 = d.slice(-7).reduce((a, x) => a + x.registered, 0), prev7 = d.slice(-14, -7).reduce((a, x) => a + x.registered, 0);
    if (s.phase === 'pre_event' && prev7 >= 20 && last7 < 0.8 * prev7) alerts.push({ level: 'medium', kind: 'momentum', text: `Registrations fell ${pct(1 - last7 / prev7)} week over week (${last7} vs ${prev7}).` });
  }
  const open = (s.status_mix.waitlisted || 0) + (s.status_mix.interested || 0);
  if (open > 0) alerts.push({ level: s.phase === 'pre_event' ? 'medium' : 'info', kind: 'open_registrations', text: `${open} registrations are stuck in interested/waitlisted status${s.phase !== 'pre_event' ? ' - none of these became verified visitors' : ''}; confirm or release them.` });

  return { as_of: s.as_of, phase: s.phase, basis: post ? 'cost per verified visitor + show rate (retrospective, for next edition)' : `trailing ${T.window_days}-day cost per registration vs portfolio average`,
    blended: { cpr: r1(blendedCPR), cost_per_visitor: r1(blendedCPV) }, thresholds: T, recommendations: recs, alerts, efficiency: eff, portfolio_rates: port };
}

function worstStage(c, port, post) {
  const stages = [['ctr', 'Impression -> click (CTR)'], ['lp_to_anon_start', 'Landing session -> form start'], ['reg_rate_mature', 'Identified -> registered (matured cohort)'], ['confirm_rate', 'Registered -> confirmed']];
  if (post) stages.push(['show_rate', 'Confirmed -> verified visitor']);
  let worst = null;
  for (const [k, label] of stages) {
    if (c[k] == null || !port[k]) continue; const rel = c[k] / port[k];
    if (!worst || rel < worst.relative) worst = { stage: label, metric: k, value: c[k], portfolio: port[k], relative: r3(rel) };
  }
  return worst && worst.relative < 0.95 ? worst : null;
}

// Budget reallocation proposal: move remaining budget away from STOP/CHANGE toward SCALE campaigns.
function reallocation(s, dx, { diminishing = 0.7, max_increase = 0.5 } = {}) {
  const remaining = s.target ? Math.max(0, s.target.budget.remaining) : 0;
  const recs = dx.recommendations.filter(r => r.decision !== 'STOPPED');
  const donors = recs.filter(r => r.decision === 'STOP' || r.decision === 'CHANGE');
  const takers = recs.filter(r => r.decision.startsWith('SCALE'));
  const daysLeft = s.projection && s.projection.days_left != null ? s.projection.days_left : 0;
  const moves = []; let freed = 0, lost = 0;
  const cprOf = r => r.metrics.cpr_trailing || r.metrics.cpr_lifetime;
  if (s.phase !== 'pre_event' || daysLeft <= 0) return { remaining_budget: remaining, freed_inr: 0, moves: [], gains: [], net_regs: 0, net_visitors_est: 0, note: 'Registration window has closed - reallocation only applies before the event. Use the SCALE/STOP list as the plan for the next edition.' };
  // Each recipient can absorb at most +max_increase of its own recent spend pace over the remaining days.
  const caps = takers.map(t => Math.round(Math.max(2000, (t.metrics.trailing_spend / (s.settings.thresholds.window_days || 14)) * daysLeft * max_increase)));
  let capLeft = caps.reduce((a, b) => a + b, 0);
  // STOP donors always release their headroom (to recipients or reserve); CHANGE donors release up to 25%, and only what recipients can absorb.
  for (const d of [...donors].sort((a, b) => (a.decision === 'STOP' ? -1 : 1))) {
    const head = Math.max(0, (d.metrics.planned_budget || 0) - d.metrics.spend);
    let amt = Math.round(head * (d.decision === 'STOP' ? 1 : 0.25));
    if (d.decision === 'CHANGE') amt = Math.min(amt, Math.max(0, capLeft));
    if (amt <= 0) continue; freed += amt; capLeft -= amt; lost += amt / (cprOf(d) || Infinity);
    moves.push({ from: d.campaign_name, amount_inr: amt, reason: d.decision, expected_regs_lost: r1(amt / (cprOf(d) || Infinity)) });
  }
  const w = takers.map(t => 1 / (cprOf(t) || Infinity));
  let left = freed; const gains = takers.map((t, i) => ({ t, i, amt: 0 }));
  for (let pass = 0; pass < 3 && left > 1; pass++) {
    const open = gains.filter(g => g.amt < caps[g.i]); const ws = open.reduce((a, g) => a + w[g.i], 0); if (!ws) break;
    const pot = left; for (const g of open) { const add = Math.min(caps[g.i] - g.amt, Math.round(pot * w[g.i] / ws)); g.amt += add; left -= add; }
  }
  const out = gains.filter(g => g.amt > 0).map(g => ({ to: g.t.campaign_name, amount_inr: g.amt, cap_inr: caps[g.i], expected_regs_gained: r1(g.amt / cprOf(g.t) * diminishing) }));
  const gained = out.reduce((a, g) => a + (g.expected_regs_gained || 0), 0);
  const prior = s.settings.assumptions.show_rate_prior;
  return { remaining_budget: remaining, freed_inr: freed, unallocated_reserve_inr: Math.max(0, Math.round(left)), moves, gains: out, net_regs: r1(gained - lost), net_visitors_est: r1((gained - lost) * prior * (s.totals.confirm_rate || 0.89)),
    assumptions: `Headroom = planned budget - spend to date. STOP moves 100%, CHANGE moves 25%. Recipients weighted by 1/CPR, each capped at +${max_increase * 100}% of its trailing spend pace for the ${daysLeft} days left, with a ${diminishing} diminishing-returns factor. Visitors use the show-rate prior ${prior}.`,
    note: (takers.length ? '' : 'No campaign meets the SCALE rule, so freed budget stays in reserve. ') + (freed ? '' : 'No headroom to move.') };
}

function fmt(x) { return x == null ? 'n/a' : Number(x).toLocaleString('en-IN', { maximumFractionDigits: 1 }); }
function pct(x) { return x == null ? 'n/a' : (x * 100).toFixed(1) + '%'; }

module.exports = { diagnose, reallocation };
