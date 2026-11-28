// CampusFest 2027 (Bengaluru) planning model - JS port of model/model.py (kept numerically identical; see test).
// SOURCED: 2025 channel calibration below is computed from the provided dataset (external people, deduplicated).
// ASSUMED: every 2027 lever value (colleges signed, referral coefficient k, no-show reduction...). Labelled in ASSUMPTION_NOTES.
const C25 = {
  ambassadors: { leads: 600, reg: 520, conf: 480, open: 17, att: 390, spend: 42000 },
  paid_social: { leads: 960, reg: 680, conf: 580, open: 40, att: 340, spend: 93000 },
  creators:    { leads: 490, reg: 350, conf: 290, open: 24, att: 175, spend: 59000 },
  college:     { leads: 500, reg: 450, conf: 420, open: 12, att: 385, spend: 31000 },
  referrals:   { leads: 410, reg: 350, conf: 320, open: 12, att: 275, spend: 19000 },
  organic:     { leads: 290, reg: 250, conf: 225, open: 8,  att: 195, spend: 14000 },
  community:   { leads: 250, reg: 200, conf: 185, open: 4,  att: 165, spend: 16000 }
};
for (const v of Object.values(C25)) { v.r = v.reg / v.leads; v.c = v.conf / v.reg; v.u = v.open / v.reg; v.s = v.att / v.conf; }
const WALKINS25 = 125;
const DAY1_SHARE = 1430 / 2050;

const BASE = {
  fixed_costs: 50000, open_recovery: 0.40, noshow_reduction: 0.20, beta: 0.6,
  colleges: 55, leads_per_college: 22, college_dr: -0.03, college_ds: -0.03, college_cpl: 62, college_fixed: 20000,
  amb_leads: 650, amb_ds: 0.03, amb_spend: 42000, paid_spend: 35000, paid_ds: 0.03, creator_spend: 8000,
  organic_mult: 1.0, community_mult: 1.0, k: 0.22, ref_cpl: 46, walkin_mult: 1.2, plus1_rate: 0.06, plus1_cost: 40, day_cap: 3500
};
const STRETCH = { ...BASE, colleges: 75, leads_per_college: 24, college_dr: -0.04, college_ds: -0.04, college_cpl: 55, college_fixed: 25000, amb_leads: 750, amb_ds: 0.05,
  k: 0.32, ref_cpl: 30, open_recovery: 0.6, noshow_reduction: 0.30, walkin_mult: 1.5, plus1_rate: 0.12, paid_spend: 20000, creator_spend: 1e-9,
  fixed_costs: 25000, community_mult: 1.2, organic_mult: 1.15 };
const REPLAY_2025 = { fixed_costs: 0, open_recovery: 0, noshow_reduction: 0, beta: 1, colleges: 20, leads_per_college: 25, college_dr: 0, college_ds: 0, college_cpl: 62, college_fixed: 0,
  amb_leads: 600, amb_ds: 0, amb_spend: 42000, paid_spend: 93000, paid_ds: 0, creator_spend: 59000, organic_mult: 1, community_mult: 1, k: 0.14850, ref_cpl: 46.34,
  walkin_mult: 1, plus1_rate: 0, plus1_cost: 0, day_cap: 3500 };
const RANGES = { colleges: [35, 55, 75], leads_per_college: [15, 22, 28], college_dr: [-0.08, -0.03, 0], college_ds: [-0.08, -0.03, 0], amb_leads: [500, 650, 800],
  amb_ds: [0, 0.03, 0.06], beta: [0.4, 0.6, 0.9], paid_ds: [0, 0.03, 0.06], k: [0.12, 0.22, 0.35], open_recovery: [0.2, 0.4, 0.7], noshow_reduction: [0.05, 0.2, 0.35],
  walkin_mult: [0.8, 1.2, 1.6], plus1_rate: [0.02, 0.06, 0.14], organic_mult: [0.8, 1, 1.2], community_mult: [0.8, 1, 1.2] };

const ASSUMPTION_NOTES = {
  fixed_costs: 'Show-Up Engine INR 25k (WhatsApp utility reminders, QR passes, calls) + INR 25k reserve released at week-4 review',
  open_recovery: 'Share of interested/waitlisted registrations converted to confirmed by re-confirmation flows (2025: 0% of these attended)',
  noshow_reduction: 'Relative cut in confirmed no-shows from reminders; meta-analysis benchmark ~29% (automated) to 39% (manual calls) - haircut to 20% base',
  beta: 'Spend elasticity of paid leads (concave; 2025 Paid Social CPL rose 82 -> 118 -> 236 INR Feb->Apr as creatives fatigued)',
  colleges: 'Partner colleges signed (Bengaluru Urban has 1,106 colleges; target list of ~150 large colleges within 60 min of venue)',
  leads_per_college: 'Identified people per partner college (2025 college channel: 500 leads; ~20 colleges assumed)',
  college_dr: 'Change in identified->registered rate vs 2025 college channel (dilution as we add weaker colleges)',
  college_ds: 'Change in confirmed->visitor show rate vs 2025 college channel (dilution)',
  college_cpl: 'Cost per identified college lead (2025 average INR 62; March 2025 marginal INR 36)',
  k: 'Referral leads generated per registrant from other channels (2025 implied 0.149 without a structured squad incentive)',
  plus1_rate: 'Share of Day-1 visitors who bring a NEW friend on Day 2 with a +1 guest pass',
  walkin_mult: 'Walk-ins vs 2025 (125) with gate QR capture',
  paid_spend: 'Paid social cut from INR 93k to retargeting/lookalike only',
  amb_leads: 'Ambassador leads under pay-per-verified-visitor commission (2025: 600)',
  day_cap: 'Venue safe capacity per day (assumption to confirm with venue/police)'
};

function run(sc) {
  const out = {};
  const chan = (name, leads, base, d_r = 0, d_s = 0, spend = 0) => {
    const b = C25[base]; const r = Math.min(0.97, b.r + d_r); const s = Math.min(0.97, b.s + d_s);
    const reg = leads * r; const conf = reg * (b.c + b.u * sc.open_recovery);
    const show = 1 - (1 - s) * (1 - sc.noshow_reduction);
    out[name] = { leads, reg, conf, show, att: conf * show, spend };
  };
  const beta = sc.beta;
  chan('College Club Alliance', sc.colleges * sc.leads_per_college, 'college', sc.college_dr, sc.college_ds, sc.colleges * sc.leads_per_college * sc.college_cpl + sc.college_fixed);
  chan('Ambassadors (pay-per-visitor)', sc.amb_leads, 'ambassadors', 0, sc.amb_ds, sc.amb_spend);
  chan('Paid social (retarget/lookalike)', C25.paid_social.leads * Math.pow(sc.paid_spend / 93000, beta), 'paid_social', 0, sc.paid_ds, sc.paid_spend);
  chan('Creators (performance-only)', C25.creators.leads * Math.pow(sc.creator_spend / 59000, beta), 'creators', 0, 0, sc.creator_spend);
  chan('Organic search', 290 * sc.organic_mult, 'organic', 0, 0, 14000);
  chan('Community groups', 250 * sc.community_mult, 'community', 0, 0, 16000);
  const nonrefReg = Object.values(out).reduce((a, v) => a + v.reg, 0);
  const rr = C25.referrals.r; const refLeads = nonrefReg * sc.k * (1 + sc.k * rr);
  chan('Squad referrals', refLeads, 'referrals', 0, 0, refLeads * sc.ref_cpl);
  const pre = Object.values(out).reduce((a, v) => a + v.att, 0);
  const walk = WALKINS25 * sc.walkin_mult; const plus1 = pre * DAY1_SHARE * sc.plus1_rate;
  out['Walk-ins (gate QR capture)'] = { leads: walk, reg: 0, conf: 0, show: 1, att: walk, spend: 0 };
  out['Day-2 +1 guest pass'] = { leads: plus1, reg: 0, conf: 0, show: 1, att: plus1, spend: plus1 * sc.plus1_cost };
  const T = {}; for (const k of ['leads', 'reg', 'conf', 'att', 'spend']) T[k] = Object.values(out).reduce((a, v) => a + v[k], 0);
  T.spend += sc.fixed_costs; T.unique_cap = sc.day_cap / DAY1_SHARE; T.att_capped = Math.min(T.att, T.unique_cap);
  T.cac = T.spend / T.att_capped; T.day1_load = (T.att - plus1) * DAY1_SHARE; T.capacity_binding = T.att > T.unique_cap;
  return { channels: out, totals: T };
}

function tri(a, c, b, u) { const f = (c - a) / (b - a); return u < f ? a + Math.sqrt(u * (b - a) * (c - a)) : b - Math.sqrt((1 - u) * (b - a) * (b - c)); }
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function monteCarlo(base = BASE, n = 5000, seed = 7) {
  const rnd = mulberry32(seed); const att = []; const spend = [];
  for (let i = 0; i < n; i++) {
    const sc = { ...base }; for (const [k, [a, c, b]] of Object.entries(RANGES)) sc[k] = tri(a, c, b, rnd());
    sc.colleges = Math.round(sc.colleges); const { totals } = run(sc); att.push(totals.att_capped); spend.push(totals.spend);
  }
  att.sort((a, b) => a - b); spend.sort((a, b) => a - b); const qq = (arr, p) => arr[Math.floor(p * arr.length)];
  return { n, p10: qq(att, 0.1), p50: qq(att, 0.5), p90: qq(att, 0.9), mean: att.reduce((a, b) => a + b, 0) / n, p_beat_2025: att.filter(a => a > 2050).length / n,
    spend_p50: qq(spend, 0.5), spend_p90: qq(spend, 0.9), note: 'Independent triangular draws on 15 uncertain levers (RANGES); correlation between levers ignored, so tails are understated.' };
}

function contributions(sc = BASE) {
  const b = run(sc).totals.att; const w = o => run({ ...sc, ...o }).totals.att;
  return {
    'Show-Up Engine (reminders + re-confirmation)': b - w({ noshow_reduction: 0, open_recovery: 0 }),
    'College Club Alliance (vs 2025 scale)': b - w({ colleges: 20, leads_per_college: 25, college_dr: 0, college_ds: 0 }),
    'Squad referral loop + Day-2 +1': b - w({ k: 0.1485, plus1_rate: 0 }),
    'Ambassador pay-per-visitor': b - w({ amb_leads: 600, amb_ds: 0 }),
    'Paid reach cut (frees budget, loses volume)': b - w({ paid_spend: 93000, creator_spend: 59000, paid_ds: 0 })
  };
}

function scenario(name = 'base', overrides = {}) {
  const preset = name === 'stretch' ? STRETCH : name === 'replay_2025' ? REPLAY_2025 : BASE;
  const unknown = Object.keys(overrides).filter(k => !(k in preset));
  const sc = { ...preset }; for (const [k, v] of Object.entries(overrides)) if (k in preset && Number.isFinite(Number(v))) sc[k] = Number(v);
  return { scenario: name, params: sc, ignored_overrides: unknown, ...run(sc) };
}

module.exports = { run, scenario, monteCarlo, contributions, BASE, STRETCH, REPLAY_2025, RANGES, C25, ASSUMPTION_NOTES, DAY1_SHARE };
