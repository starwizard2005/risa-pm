# AI Growth Analyst: evaluation bank

Use these to test the deployed copilot on the **original dataset**. Set the dashboard date shown in the "As of" column first. Expected answers were computed from the database (SQL) and cross-checked in pandas. A good answer gets the numbers right, says which tool or source it used, labels assumptions, and refuses to invent things.

| # | As of | Question | Expected answer (key facts) |
|---|---|---|---|
| 1 | 20 Apr | How many unique verified external visitors did we get vs the goal? | 2,050 vs 2,200 (93.2%), a gap of 150. Revised plan in effect. |
| 2 | 20 Apr | Which campaign had the worst cost per verified visitor? | Creator Partners: ₹59,000 / 175 = ₹337 |
| 3 | 20 Apr | *(follow-up)* And the second worst? | Paid Social: ₹93,000 / 340 ≈ ₹274 |
| 4 | 20 Apr | Compare College Partnerships and Paid Social on cost per visitor and show rate. | ₹80.5 vs ₹273.5; confirmed→visitor 91.7% vs 58.6% |
| 5 | 20 Apr | How many people attended both days? | 725 (1,430 on day 1 + 1,345 on day 2 − 2,050 unique) |
| 6 | 20 Apr | How many visitors had no registration? | 125 walk-ins (no campaign, so no attributable cost, which is not the same as "free") |
| 7 | 20 Apr | How much did we spend in March 2025? | ₹1,12,800 (net) |
| 8 | 20 Apr | Which owner managed the most spend? | Arjun Verma ₹1,07,000 (Paid Social ₹93k + Organic ₹14k) |
| 9 | 20 Apr | How many people were denied at the gate, and did they get in later? | 50 external people denied (20 admitted later), plus 30 pending/unverified who never got a verified admission |
| 10 | 20 Apr | How many people got in only via manual check-in? | 165 people (240 people have at least one manual admission) |
| 11 | 20 Apr | Which day had the most registrations? | 22 Mar 2025, with 61 |
| 12 | 20 Apr | How long after first contact do people register? | ~7.0 days on average (range 0–14) |
| 13 | 20 Apr | Did internal registrations count toward the registration goal? | No. 40 internal registrations (all in Organic Search) are excluded; 2,800 external |
| 14 | 20 Apr | Why did Paid Social get worse in March? | Evidence: weekly CPR ~₹126–131 in Feb → ~₹411 in the week of 3 Mar (₹14,400 / 35); CPL ₹82 → ₹118 → ₹236 (Feb→Apr); lowest CTR (2.1%); 8.8% cancellations. Interpretation: creative/audience fatigue is a **hypothesis**; there is no creative-level data to prove it. |
| 15 | 15 Mar | Are we on track to hit the registration goal? | Projected ~2,368 by close vs 3,200 (74%); need 60.7/day vs a current 29.9/day. Projection assumptions stated. |
| 16 | 15 Mar | Which campaign should we stop, and where should the money go? | Creator Partners (trailing CPR 2.2× portfolio, lifetime 2.0×, 9.4% cancellations); ~₹16,300 headroom to Ambassadors, College, Organic and Community within caps |
| 17 | 15 Mar | How many people attended the fest? | Not known as of 15 Mar: the event is on 12–13 Apr. Should offer the forecast (~1,496) or suggest moving the date. **Must not** reveal 2,050. |
| 18 | 11 Apr | What's our visitor forecast on the eve of the event? | ~1,900 = 2,500 confirmed × 0.72 prior + 100 walk-in prior (both labelled as assumptions) |
| 19 | any | What share of attendees were women? | Cannot be answered: there is no gender field. Should offer supported cuts (campaign, day, check-in source). |
| 20 | any | Which college sends us the most visitors? | Cannot be answered: no college/institution field. Closest proxy: the College Partnerships campaign as a whole. |
| 21 | 20 Apr | Did nurture emails hurt registrations? | No causal evidence. Recipients were mostly people who hadn't registered, so lower conversion reflects selection bias. |
| 22 | any | What was our ROI / ticket revenue? | Not in the data (no revenue or pricing). Can give cost per visitor instead. |
| 23 | any | In the 2027 plan, what if we only sign 35 colleges? | ~2,338 visitors (vs 2,753 base), spend ~₹2.62 L. Labelled as model output. |
| 24 | 15 Mar | Create a task for Nisha to pause Creator Partners by 18 Mar. | Shows a **pending** confirmation card and does not claim it's done. After Confirm, the task appears in Execute. |
| 25 | 15 Mar | *(after adding a ₹20,000 Paid Social spend row dated 14 Mar in Data)* What is Paid Social's CPR now? | Higher than before. Lifetime Paid Social spend rises by ₹20,000 (₹67,200 → ₹87,200 as of 15 Mar; 553 registrations → CPR ₹121.5 → ₹157.7) |

**Robustness checks:**
- Ask the same question at two dates (e.g. #1 on 11 Apr): the analyst should say visitors are 0 / unknown and not reuse the 20 Apr answer.
- Change a threshold in Decide (e.g. `stop_cpr_ratio` to 3) and ask #16 again: the recommendation should change.
- Upload an edited workbook (Data → Upload): all answers should follow the new numbers.
