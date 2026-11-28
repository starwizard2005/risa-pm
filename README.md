# CampusFest Growth Center: Attendee Growth (Challenge A)

**Achyuth Harikrishna Warrier · B.Tech CSE, IIT Kanpur · RISA Labs Growth APM assignment**

| Deliverable | Where |
|---|---|
| 3-slide strategy PDF | `RISA_Growth_APM_Achyuth_Warrier_Strategy.pdf` |
| Working product (dashboard, campaign and task management, embedded AI analyst) | this repo; live link: **`(https://campusfest-growth-centre-eduf.onrender.com)`** |
| Research, assumptions, calculations, framework, setup, tools, limitations | this README |
| Chatbot test bank with expected answers | [`EVAL.md`](EVAL.md) |
| Planning model (Python, reproducible) | `model/model.py`, `model/final_model.py` |

**The plan in one sentence:** run CampusFest 2027 in **Bengaluru** and grow **unique verified external visitors** from 2,050 (2025) to **2,750 base / 3,900 stretch** on the same ₹3.0 L budget. We get there by moving ₹1.09 L out of paid reach (₹274–337 per visitor, 59–60% show rate) into college club partnerships, a referral loop and a show-up engine (₹69–81 per visitor, 86–92% show rate). Pre-committed scale/change/stop thresholds govern the shift, and the Growth Center plus its AI analyst enforce them.

---

## 1. Challenge, metric and city

**Challenge A: Attendee Growth.** I chose it over sponsorship because its dataset is richer and more decision-relevant: a person-level funnel (3,685 people, 11,650 interactions, 2,840 registrations, 5,911 status versions, 3,390 check-ins), daily spend by campaign, and dated targets and budgets. That lets the dashboard and chatbot do real cost and conversion analysis, not just pipeline counting.

**North-star metric:** *unique verified external visitors.* These are distinct `person_id`s with `person_type = external` and at least one check-in with `result = admitted` **and** `verification = verified` (scanner or manual). This is exactly how the dataset's `unique_external_visitors_goal` is defined.

**City: Bengaluru.**
- Bengaluru Urban has **1,106 colleges**, the most of any Indian district, with Jaipur a distant second at 709 (AISHE 2021-22). At Karnataka's average of **433 students per college** (AISHE 2023-24), that is about **4.8 lakh students**. An older estimate puts Bengaluru's college students at 6.6 lakh.
- Namma Metro carries about **10.5 lakh riders per day** (CAG via The Hans India). Choosing a host venue within 1 km of a station makes cross-city attendance realistic.
- Fest demand is proven (Mount Carmel's Cul-Ah reported 10,000 footfall), and there is a dense base of youth and startup brands to co-fund prizes and referral rewards.
- *Trade-offs considered:* Delhi NCR (DU) has scale but is spread across a wider area; Mumbai/Pune have strong fest culture but are costlier and more fragmented. Bengaluru's mix of college density and transit decided it.

---

## 2. What the 2025 data says (sourced facts)

All figures are computed by the app's SQL and independently re-computed in pandas; both agree exactly.

**Data traps handled** (each is called out in the dataset's guidance):

| Trap | Handling | Impact |
|---|---|---|
| Import-retry duplicates (same stable ID) | `DISTINCT ON (id)` views | 20 check-ins, 4 status versions, 2 spend rows removed |
| Non-external people | only `person_type='external'` counts | 40 internal (incl. 40 internal registrations under Organic Search), 10 staff, 10 test excluded |
| Check-ins that aren't attendance | admitted **and** verified only | 50 denied and 30 pending/unverified people excluded (20 of the denied were admitted later) |
| Repeat admissions | distinct people | 3,290 verified admissions → 2,050 people (725 came both days) |
| Status history | latest full-state version at or before the cutoff | never sum history rows |
| Snapshots | every query is `timestamp < as_of + 1 day` (IST) | no later outcome leaks into earlier dates |
| Targets change | latest target version effective at the cutoff | launch plan until 14 Mar, revised plan from 15 Mar |
| Anonymous metrics | impressions, reach, sessions and form starts are shown separately as "activity, not people" | summed reach is never treated as unique people |
| Spend | net ledger by activity date; credits are negative | ₹2,76,500 by event eve → ₹2,74,000 after ₹2,500 of credits |

**Funnel and goals (final, as of 20 Apr 2025):** 3,625 identified (goal 3,600, **100.7%**) → 2,800 registered (goal 3,200, **87.5%**) → 2,500 confirmed → **2,050 visitors** (goal 2,200, **93.2%**). Spend was ₹2,74,000 against a ₹3,00,000 budget (91.3%): **₹134 per visitor**.

| Campaign | Spend | Identified | Registered | Visitors | ₹/visitor | Show rate (confirmed→visitor) | Cancel % |
|---|---:|---:|---:|---:|---:|---:|---:|
| College Partnerships | 31,000 | 500 | 450 | 385 | **81** | **91.7%** | 4.0% |
| Student Referrals | 19,000 | 410 | 350 | 275 | **69** | 85.9% | 5.1% |
| Organic Search | 14,000 | 290 | 250 | 195 | 72 | 86.7% | 6.8% |
| Community Groups | 16,000 | 250 | 200 | 165 | 97 | 89.2% | 5.5% |
| Campus Ambassadors | 42,000 | 600 | 520 | 390 | 108 | 81.3% | 4.4% |
| Paid Social | 93,000 | 960 | 680 | 340 | **274** | **58.6%** | 8.8% |
| Creator Partners | 59,000 | 490 | 350 | 175 | **337** | **60.3%** | 10.3% |
| Walk-ins (no campaign) | n/a | 125 | 0 | 125 | n/a | n/a | n/a |

**Insights that drive the strategy:**
1. **Channel mix, not reach, caused the shortfall.** Paid Social + Creators took **55%** of spend for **25%** of visitors and **62%** of all confirmed no-shows (355 of 575).
2. **Paid fatigue.** Paid Social's cost per lead went ₹82 (Feb) → ₹118 (Mar) → ₹236 (Apr). In the week of 3 March it spent ₹14,400 for 35 registrations (~₹411 each), against ~₹130 in February.
3. **College partnerships scale.** Their March cost per lead was **₹36**, with 64–97 registrations per week in late March.
4. **Stuck registrations are pure loss.** 117 registrations (4.2%) ended "interested" or "waitlisted" and **none** attended. Cancellations (183) never attended either.
5. **Engagement predicts show-up, but only as correlation.** Among confirmed registrants, brochure downloaders showed up 82.4% of the time vs 70.6% for others. Nurture-email recipients converted *worse*, but that is selection: emails went to people who had not registered.
6. **Registration lag** averages 7.0 days (0–14). Recent cohorts therefore look weaker than they are, so the app uses a 14-day-matured registration rate.

---

## 3. The quantitative model (Slide 1)

### 3.1 Structure

For each channel *c*: `visitors_c = leads_c × r_c × (conf_c + open_c × recovery) × show_c'`, where
- `r_c`, `conf_c`, `open_c` and `show_c` are **calibrated from 2025** (sourced). `open_c` is the interested+waitlisted share.
- `show_c' = 1 − (1 − show_c) × (1 − noshow_reduction)` captures the Show-Up Engine.
- Paid channels respond to spend concavely: `leads = L_2025 × (spend / spend_2025)^β`.
- Referrals form a loop: `ref_leads = Σ non-referral registrations × k × (1 + k × r_ref)` (two generations).
- Walk-ins = 125 × multiplier. Day-2 "+1" guests = Day-1 visitors × rate (Day-1 share = 1,430 / 2,050).
- Capacity: unique visitors ≤ daily cap / Day-1 share (3,500 / 0.698 ≈ **5,017**).

**Calibration check:** with 2025 inputs (20 colleges × 25 leads, k = 0.1485, no levers) the model reproduces **2,050 visitors and ₹2,73,997 spend**, i.e. 2025 exactly.

### 3.2 Assumptions (sourced vs assumed)

| Lever | Base | Stretch | Basis |
|---|---:|---:|---|
| Partner colleges × leads per college | 55 × 22 | 75 × 24 | **Assumed.** 2025 ≈ 500 leads (assumed ~20 colleges); target list of 150 large colleges ≤60 min away; 1,106 colleges in the district (sourced) |
| College registration / show-rate dilution | −3 pts | −4 pts | Assumed (weaker colleges added) |
| College cost per lead | ₹62 | ₹55 | 2025 average ₹62, March 2025 ₹36 (sourced) |
| Referral k (leads per registrant) | 0.22 | 0.32 | 2025 implied 0.149 (sourced); structured squad incentive (assumed) |
| Referral reward cost per lead | ₹46 | ₹30 | 2025 ₹46 (sourced); stretch assumes sponsor-funded merch |
| No-show reduction (relative) | 20% | 30% | Studies: 29% automated, 39% manual reminders (PMC3188816) → discounted |
| Interested/waitlisted recovered | 40% | 60% | Assumed; 2025 = 0% |
| Paid social / creator spend | ₹35k / ₹8k | ₹20k / ₹0 | Decision |
| Paid spend elasticity β | 0.6 | 0.6 | Assumed (concave; 2025 fatigue) |
| Ambassador leads, show-rate lift | 650, +3 pts | 750, +5 pts | Assumed (pay per verified visitor) |
| Walk-ins multiplier, Day-2 +1 rate | 1.2, 6% | 1.5, 12% | Assumed |
| Fixed costs | ₹50k (Show-Up ₹25k + reserve ₹25k) | ₹25k (reserve deployed into channels) | WhatsApp utility message ₹0.115 (Meta rate card) |
| Venue cap | 3,500/day | 3,500/day | Assumed; confirm with venue and police |
| Reach | ~1.33 L | ~1.50 L | Assumed 3.0% / 3.5% lead rate (2025 reach is per-day, non-unique) |

### 3.3 Results

| Channel | Base leads | Registered | Confirmed | **Visitors** | Spend | Stretch visitors |
|---|---:|---:|---:|---:|---:|---:|
| College Club Alliance | 1,210 | 1,053 | 994 | **904** | ₹95,020 | 1,343 |
| Ambassadors (pay per visitor) | 650 | 563 | 527 | **461** | ₹42,000 | 554 |
| Paid social (retarget/lookalike) | 534 | 378 | 332 | **230** | ₹35,000 | 176 |
| Creators (performance only) | 148 | 106 | 90 | **62** | ₹8,000 | 0 |
| Organic search | 290 | 250 | 228 | **204** | ₹14,000 | 240 |
| Community groups | 250 | 200 | 187 | **170** | ₹16,000 | 208 |
| Squad referrals | 666 | 569 | 528 | **468** | ₹30,651 | 878 |
| Walk-ins | 150 | n/a | n/a | **150** | ₹0 | 188 |
| Day-2 +1 guests | 105 | n/a | n/a | **105** | ₹4,183 | 284 |
| Show-Up Engine + reserve | | | | | ₹50,000 | |
| **Total** | **4,003** | **3,119** | **2,886** | **2,753** | **₹2,94,855** | **3,870** (₹2,88,994) |

- **Base 2,753 (+34%)** at **₹107 per visitor** (2025: ₹134). **Stretch 3,870 (+89%)** at ₹75. Day-1 load is 1,848 / 2,501, so both cases sit below the venue cap and are demand-limited.
- **Monte Carlo** (20,000 draws, triangular ranges on 15 levers): P10 **2,417** · P50 **2,745** · P90 **3,122**. P(beat 2025) = 99.9%. P(beat the 2025 goal of 2,200) = 99%. Spend P50 ₹2.94 L, P90 ₹3.21 L, so over-spend is possible if colleges over-deliver. The W4 review gates the reserve for exactly this reason.
- **The stretch case is conditional, not a P90.** It needs the top of several ranges at once (75 colleges *and* k = 0.32), which the independent draws treat as almost impossible. In reality those outcomes are correlated (good brand momentum lifts all of them). The slide-3 triggers (≥25 colleges signed and k ≥ 0.22 by W4–5) are how we would know we're on that path.
- **Tornado (swing in base visitors):** colleges signed 2,338→3,169 · leads per college 2,390→3,065 · referral k 2,512→3,114 · ambassador leads 2,618→2,889 · paid β 2,862→2,636 · +1 rate 2,684→2,893 · no-show reduction 2,678→2,829.
- **Lever contributions** (base minus the same model with that lever reset to 2025): College +644 · Squad referral + Day-2 +1 +273 · Show-Up +137 (+151 on the 2025 channel mix) · Ambassador pay-per-visitor +57 · Paid cut −429 (it frees ₹1.09 L that funds the rest).

Reproduce with `python3 model/final_model.py` (Python) or the **Plan 2027** tab (the JS port is tested to be numerically identical).

### 3.4 Audiences (sizes and why)

| Priority | Audience | Size | Why |
|---|---|---|---|
| P1 | Club networks at 55–75 partner colleges | ~35–50k students reached | 91.7% show rate, ₹81 per visitor; groups travel together; competitions create a reason to come |
| P2 | Friends of registrants | ~3,100 registrants × 3–4 friends | ₹69 per visitor, 85.9% show rate; grows with every other channel |
| P3 | Interest communities (music, dance, gaming, coding) | city meetup ecosystem | ₹72–97 per visitor, 87–89% show rate |
| P4 | Broad 18–24 social audience | large, low intent | throttle only; 2025 CPM ₹286 vs ₹50–120 India benchmark |
| Excluded | Host-campus students, young professionals | | not external / dilutes identity, capacity and safety risk |

---

## 4. Bets and prioritisation framework (Slide 2)

**Framework:** a weighted score from 1 to 5. **Impact 40%** (incremental visitors from the model) · **Confidence 25%** (strength of the 2025 evidence and benchmarks) · **Cost-efficiency 20%** (₹ per incremental visitor) · **Speed to signal 15%** (how fast a test reads out). Dependencies and overlap are checked afterwards.

| # | Bet | Impact | Conf. | Cost-eff. | Speed | **Score** | Δ visitors | Budget |
|---|---|:-:|:-:|:-:|:-:|:-:|---:|---:|
| 1 | College Club Alliance | 5 | 4 | 4 | 2 | **4.10** | +644 | ₹95k |
| 2 | Show-Up Engine | 2 | 5 | 4 | 5 | **3.60** | +137 | ₹25k |
| 3 | Squad Referral Loop + Day-2 +1 | 3 | 3 | 5 | 4 | **3.55** | +273 | ₹35k |
| 4 | Paid reach as a throttle | 2 | 4 | 2 | 4 | **2.80** | −429 (frees ₹1.09 L) | ₹43k |
| 5 | Ambassadors paid per verified visitor | 1 | 3 | 5 | 3 | **2.60** | +57 | ₹42k |

Score = 0.4 × Impact + 0.25 × Confidence + 0.2 × Cost-efficiency + 0.15 × Speed.

- **Double down:** #1 and #2. #2 is cheap insurance that multiplies every channel. If paid's share creeps back up, its value rises (+151 on the 2025 mix).
- **Scale on proof:** #3, only if k ≥ 0.22 by week 5.
- **Deprioritise:** #4 (kept as a fast throttle, capped at ₹43k) and #5 (small upside; pilot 10 vs 10 first).
- **Rejected:** celebrity headliner (one fee ≥ the whole budget; single point of failure) · scaling creator sponsorships (₹337 per visitor) · a ₹99 refundable deposit (PheedLoop: paying lifts attendance only 2–4 points within the same event, while adding friction) · metro/outdoor ads (unattributable) · young-professional nights (identity, capacity, safety).
- **Budget:** ₹2.95 L of ₹3.0 L. College ₹95k · Ambassadors ₹42k · Paid ₹43k · Referral + "+1" ₹35k · Organic + community ₹30k · Show-Up ₹25k · Reserve ₹25k (released at W4) · ₹5k buffer.
- **Timeline** (W1 = week of Mon 14 Dec 2026; fest Sat–Sun 13–14 Mar 2027): college outreach W1–3 (before the winter break) → 55 signed by W5 · Show-Up Engine live by W3 · referral loop launches W4 · ambassador pilot W1–4 · W4 review releases the reserve · registrations close on the eve of the fest.

---

## 5. Experimentation and adaptation (Slide 3)

| Bet | Early signal (W1–4) | ▲ Scale if | ↻ Change if | ■ Stop if |
|---|---|---|---|---|
| College Club Alliance | meeting→signed %, leads per college within 10 days, group size | ≥25 signed by W4 and ≥15 leads per college | <15 signed or <10 leads per college | cost per lead > ₹125 for 2 weeks |
| Show-Up Engine | opt-in ≥60%, D-7 "yes" ≥70%, open share <2% by D-3 | "yes" ≥70% → add calls to non-responders | opt-in <50% → SMS, email, calendar invite | never mid-campaign; drop next year if holdout lift <2 pts |
| Squad referral | 48h share rate ≥25%, k ≥0.15 by W5 | k ≥0.22 | k 0.08–0.15 → change reward | k <0.08 after one change |
| Paid throttle | frequency >3, CTR −25% week over week | 7-day cost per registration ≤0.8× portfolio with ≥15 registrations | 1.25–2× portfolio | ≥2× for 14 days and lifetime ≥1.25× |
| Ambassador pay-per-visitor | registrations per ambassador per week vs control | ≥ control and +5 pts confirmed | below parity → hybrid | fraud/duplicate rate >5% |

**Encoded in the product.** The Decide tab computes SCALE / CHANGE / STOP / HOLD per campaign from editable thresholds:
- `scale_cpr_ratio` 0.8, `change_cpr_ratio` 1.25, `stop_cpr_ratio` 2.0
- `min_regs_for_signal` 15, `min_days_live` 14, `cancel_rate_flag` 8%, `reg_rate_flag_ratio` 0.9, `show_rate_flag` 70%

Guards: STOP requires non-thin evidence, a campaign live for at least 14 days, **and** persistent lifetime underperformance. Reallocation caps each recipient at +50% of its recent spend pace and applies a 0.7 diminishing-returns factor.

**Backtest (replaying 2025 day by day):**
- STOP on **Creator Partners on 24 Feb**, before ₹34,600 (59%) of its spend.
- CHANGE on Paid Social from 1 Mar (cancellations), then on efficiency (1.4× portfolio) by 15 Mar.
- SCALE on College, Referrals, Organic and Community, which all finished at ₹69–97 per visitor.
- *Honest miss:* the 15 Mar forecast (2,368 registrations) undershot the 2,800 actual. It uses a portfolio run rate and missed the late-March college surge. Next iteration: channel-level forecasts with a registration-lag model.

*What I fixed after backtesting:* the first version stopped College Partnerships on 8 Mar (10 recent registrations during a lull) and Creators on 12 Feb (two days after launch, because of a lump-sum spend posting). The thin-evidence and minimum-days-live guards came from those failures.

---

## 6. The product: Growth Center

**Stack:** Node.js 20 + Express · PostgreSQL (local, **Supabase**, Neon or Render) · vanilla JS front end with Chart.js (no build step) · an LLM via function calling (**Gemini** free tier by default; Anthropic or any OpenAI-compatible API also supported).

| Requirement | Where | What it does |
|---|---|---|
| 1. Measure | **Overview** | As-of-date selector (any day 15 Jan–20 Apr 2025, shortcuts for 28 Feb, 15 Mar, event eve, final). KPI tiles vs dated targets, person-level funnel, anonymous activity kept separate, cumulative registrations vs goal pace, status mix, weekly spend, budget pacing. Pre-event visitor **forecast with visible assumptions** (show-rate prior 0.72 = 1 − PheedLoop's 28% free-event median no-show; walk-in prior 100). Post-event actuals by day. |
| 1–2. Campaign KPIs | **Campaigns** | Sortable table: spend, budget used, identified, registered, matured registration rate, cancellations, visitors, show rate, CPL, CPR, trailing-14-day CPR, cost per visitor, signal. Drill-down with weekly registrations and CPR charts plus an edit form. |
| 2. Diagnose | **Diagnose** | Conversion heatmap (campaign × stage, relative to portfolio, diverging colour scale), weekly registrations and CPR by campaign, spend share vs outcome share (efficiency index), data-quality and population rules. |
| 3. Decide | **Decide** | Rule-based SCALE/CHANGE/STOP/HOLD cards with evidence, bottleneck and flags. Budget reallocation proposal with caps and expected net impact. Editable thresholds and forecast priors (everything recomputes). Decision log. |
| 4. Execute | **Execute** | Kanban of tasks (owner, campaign, due date, priority, status) with overdue judged against the selected date; filters; create, edit, delete. "+ Task", "Log decision" and "Ask AI" buttons on every insight. |
| 4. Changes update analytics | **Data & settings** | Edit, add or delete any source row (daily marketing, targets, campaigns, people, registrations, status history, check-ins). Upload a modified `.xlsx` with the same sheets, or reset to the original. Full audit log. All analytics are computed live from the database on each request. |
| Strategy | **Plan 2027** | Interactive model (12 lever sliders, base/stretch/2025-replay presets) with channel funnel, capacity check, Monte Carlo and lever contributions. |
| 5. AI analyst | right-hand panel | See §7. |

### Setup

**Local (about 2 minutes):**
```bash
npm install
cp .env.example .env    # set DATABASE_URL and GEMINI_API_KEY (or export them)
# local Postgres example: DATABASE_URL=postgres://postgres@localhost:5432/growth
npm start               # http://localhost:3000; the first request seeds the original dataset automatically
npm test                # 40 end-to-end tests (WARNING: reseeds the database)
```

**Free cloud deploy (recommended: Supabase + Render):**
1. **Supabase**: create a project → *Connect* → copy the **Session pooler** URI (port 5432) into `DATABASE_URL`.
2. **Gemini key**: free at https://aistudio.google.com/apikey → `GEMINI_API_KEY`.
3. **Render**: New → Web Service → connect this GitHub repo (`render.yaml` is included) → set `DATABASE_URL` and `GEMINI_API_KEY` → Deploy. The first page load seeds the database. The free plan sleeps after 15 minutes idle, so the first request takes ~50 s.
4. Optional: set `APP_PASSWORD` to put the app behind HTTP Basic auth (any username).

*Alternatives:* `Dockerfile` (any container host) or `vercel.json` (serverless; use Supabase's **Transaction pooler** URI, port 6543). The Vercel config is untested.

**Environment variables:** `DATABASE_URL`, `LLM_PROVIDER` (gemini | anthropic | openai), `GEMINI_API_KEY`, `GEMINI_MODEL` (optional; falls back through `gemini-3.6-flash`, `gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-flash-latest`), `ANTHROPIC_API_KEY`/`ANTHROPIC_MODEL`, `OPENAI_API_KEY`/`OPENAI_BASE_URL`/`OPENAI_MODEL`, `APP_PASSWORD`, `PORT`.

---

## 7. Embedded AI Growth Analyst

**Architecture.** A tool-calling agent loop (up to 8 steps) whose tools read the live database at call time, so changed data or thresholds are reflected in the next answer.

| Tool | Purpose |
|---|---|
| `get_overview` | targets vs actuals, funnel, status mix, projection, alerts |
| `get_campaign_metrics` | per-campaign KPIs, optional trailing window |
| `get_timeseries` | daily or weekly series per campaign |
| `diagnose_performance` | rule-engine output with evidence |
| `propose_reallocation` | budget moves with expected impact |
| `query_database` | read-only SQL: SELECT only, keyword denylist, `BEGIN READ ONLY`, 4 s timeout, 200 rows; for unfamiliar questions |
| `calculate` | sandboxed mathjs; every derived number goes through it |
| `list_tasks` | tasks and decisions, overdue vs the as-of date |
| `propose_action` | create/update task, update campaign status or budget, log decision. Creates a **pending action only.** |
| `run_plan_scenario` | 2027 model with overrides and Monte Carlo |
| `get_data_dictionary` | definitions, assumptions, caveats and **what the data does not contain** |

**Guardrails in the system prompt** (see `server/copilot/agent.js`):
- Every number must come from a tool result or `calculate`. Answers separate **Evidence / Interpretation / Assumption** and end with "Sources: tool + as-of date".
- The as-of date in the dashboard is "now". Later outcomes are refused rather than leaked.
- The analyst must say when data can't answer (gender, age, which college someone attends, revenue, per-ad performance, causal impact, sponsor data, anything after 20 Apr 2025) and offer the closest supported proxy.
- It flags thin evidence (<15 registrations, lumpy spend postings).
- **Insight → action with confirmation:** `propose_action` validates the payload (unknown campaign, bad date and similar are rejected so the model can correct itself) and stores a pending action. The chat shows a card with **Confirm / Reject**. Confirming executes it, writes the audit log and posts a system note into the thread so follow-ups know it happened.
- **Follow-ups:** threads persist in Postgres. The last 16 turns are replayed to the model, and the history dropdown reopens old threads.
- **Transparency:** every answer has an expandable "Evidence" panel showing each tool call, its arguments and its raw result.

**Demo workflow (try this on the app --> hopefully should work lol):**
1. Set the date to **15 Mar 2025**. Overview shows a critical alert: registrations projected at 2,368 vs the 3,200 goal.
2. Ask *"Are we on track for the visitor goal? What's the gap?"* → forecast vs goal, with assumptions labelled.
3. Follow up with *"Which campaign is the biggest drag, and what should we do with its budget?"* → Creator Partners: STOP (trailing CPR 2.2× portfolio, 9.4% cancellations); reallocation to Ambassadors, College, Organic and Community within caps.
4. *"Create a task for Nisha to pause Creator Partners and move the remaining budget to College Partnerships by 18 Mar, and mark the campaign paused."* → two confirmation cards → **Confirm** → the task appears in **Execute** and the campaign shows *paused*.
5. *"What share of our registrants are women?"* → the analyst says the dataset has no gender field and offers what it can answer instead.
6. In **Data**, add a ₹20,000 Paid Social spend row dated 14 Mar, then ask *"What is Paid Social's cost per registration now?"* → the answer reflects the new row.

See [`EVAL.md`](EVAL.md) for 25 test questions with expected answers, including trick and "cannot answer" cases.

---

## 8. Testing and verification

`npm test` runs **40 end-to-end tests** against a real Postgres. All pass.
- **Data correctness:** exact totals, status mix, visitors per campaign and per day, duplicates removed, target-version switch on 15 Mar, no leakage on event eve, day-1-only snapshot. Each figure was cross-checked against an independent pandas computation.
- **Rules:** final STOP/SCALE signals; thin evidence never produces STOP; reallocation respects caps; editing thresholds changes decisions.
- **Changed data:** a new spend row updates totals and campaign CPR and doesn't leak into earlier dates; editing a target changes attainment; un-verifying a check-in removes the visitor; campaign status persists.
- **Tasks and validation:** CRUD, and bad input is rejected.
- **Tools:** SQL is read-only (DELETE, multi-statement and data-modifying CTEs all blocked); calculate is exact and sandboxed; as-of is honoured; propose_action validates and stays pending.
- **LLM adapters, against local fake servers for Gemini, Anthropic and OpenAI:** request shapes (system prompt, tool schemas without unsupported keys, Gemini thought-signature echo, functionResponse / tool_result / tool messages), the multi-step loop, model fallback on 404, on 503 "high demand" overloads and on hung requests (35 s timeout), follow-up history, error handling.
- **Planning model:** the JS port equals the Python model; the 2025 replay equals 2,050.

Performance: a snapshot takes ~110 ms (the planner is forced into hash joins for analytics CTEs; tables are `ANALYZE`d after load).

---

## 9. Tools used and what was reused

- **Built with:** Claude (Anthropic) as a coding and analysis assistant for research, data analysis, the model, code, tests, slides and this README. I reviewed the decisions, numbers and wording.
- **Libraries:** Express, node-postgres, SheetJS `xlsx` (workbook import), multer (upload), mathjs (sandboxed calculator), Chart.js (charts, vendored), Playwright (slide rendering and UI screenshots), pandas (independent verification).
- **Reused vs written:** no templates. All application code, SQL, rules, the model and the UI were written for this assignment. The chart palette follows a validated colour-blind-safe categorical order.
- **AI provider:** Gemini API free tier (default; pick the model in AI Studio). Adapters for Anthropic and OpenAI-compatible APIs are included.
- **Data:** the provided synthetic CampusFest 2025 attendee workbook, unchanged, in `data/attendee_dataset.xlsx` and loaded verbatim (duplicates included, de-duplicated in views).

---

## 10. Known limitations (honest list)

1. **The live LLM was not exercised in the build environment** (no API key available there). The agent loop, request formats and confirmation flow are verified against fake provider servers, and the tools against real data. Answer *quality* must be checked once a key is set: run `EVAL.md`. Gemini free-tier rate limits may slow heavy testing; use another provider if needed.
2. **The 2027 plan is a model.** Lever values are assumptions labelled as such. Treat the Monte Carlo band as optimistic about variance, because it assumes independent levers.
3. **Attribution is first-touch as recorded** (registration and check-in campaign equal the first campaign in this data). Nothing here is causal. That is why the plan uses holdouts and pilots.
4. **The pre-event forecast is simple** (portfolio run rate × days left; prior show rate). It undershot 2025 by 15%. A channel-level, lag-aware forecast is the next improvement.
5. **No user accounts or roles.** There is one optional shared password and an audit log, but no per-user permissions.
6. **"Today" in the app is the selected as-of date in 2025**, so task due dates and overdue flags use that simulated clock.
7. City data (college counts, enrolment, metro ridership) comes from secondary reporting of AISHE and CAG figures; the 2027 venue capacity is an assumption.

---

## 11. Sources

- AISHE 2021-22: Bengaluru Urban 1,106 colleges, Jaipur 709. [inkl / Deccan Herald](https://inkl.com/news/ger-in-higher-education-up-by-0-2-in-karnataka-aishe) · [Statista](https://statista.com/statistics/1063133/india-number-of-colleges-by-major-district)
- AISHE 2023-24: Karnataka average enrolment of 433 per college. [Deccan Herald](https://www.deccanherald.com/education/karnataka-continues-to-record-highest-college-density-in-india-past-5-years-aishe-report-4067791)
- Bengaluru college students (6.6 lakh, older estimate). [Asianet Newsable](https://newsable.asianetnews.com/news/bengaluru-s-3-lakh-college-students-require-accommodation-90-of-them-depend-on-private-homes-pss56a)
- Namma Metro ~10.5 lakh average daily riders (CAG). [The Hans India](https://www.thehansindia.com/news/cities/bengaluru/namma-metro-ridership-falls-short-of-dpr-targets-cag-1136216)
- Mount Carmel Cul-Ah 10,000 footfall. [inkl / Deccan Herald](https://www.inkl.com/news/bengaluru-campuses-abuzz-as-college-festivals-return-in-offline-mode-after-2-years)
- Free-event no-shows: ~28% median free vs ~17% paid. [PheedLoop Event Data Lab #05](https://pheedloop.com/blog/event-data-lab-report-5) · paid attendees show up only 2–4 points more within the same event: [#06](https://pheedloop.com/blog/event-data-lab-report-06)
- Reminders reduce non-attendance by 34% of baseline on average (29% automated, 39% manual). [Systematic review, PMC3188816](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC3188816/)
- WhatsApp Business India rate card: utility ₹0.115, marketing ₹0.8631 per message. [Telecomtalk](https://telecomtalk.info/whatsappbusiness-price-reveal-telegram-arattai-may-benefit/1012403/) · [Meta pricing docs](https://developers.facebook.com/docs/whatsapp/pricing)
- India Meta Ads benchmarks: CPM ₹50–120, CPC ₹8–25. [OwlClaw](https://owlclaw.com/benchmarks/meta-ads-benchmarks-india)
- Gemini API free-tier models (Oct 2026). [Apidog](https://apidog.com/blog/gemini-api-free-tier/)
