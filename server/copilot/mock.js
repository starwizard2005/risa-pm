// Deterministic scripted "LLM" used only by automated tests (LLM_PROVIDER=mock) to exercise the
// tool-calling loop, persistence and confirmation flow without network access. Not used in production.
function lastUser(messages) { for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i].text.toLowerCase(); return ''; }
async function chat({ messages }) {
  const last = messages[messages.length - 1];
  const u = lastUser(messages);
  if (last.role === 'user') {
    let calls;
    if (/create .*task|add .*task/.test(u)) calls = [{ name: 'propose_action', args: { kind: 'create_task', summary: 'Create follow-up task', title: 'Cut Creator Partners spend and move budget to College Partnerships', campaign_id: 'C03', owner_name: 'Nisha Rao', due_date: '2025-03-20', priority: 'high' } }];
    else if (/sql|how many .*manual/.test(u)) calls = [{ name: 'query_database', args: { sql: "SELECT source, count(DISTINCT person_id) people FROM v_checkins c JOIN v_people p USING(person_id) WHERE p.person_type='external' AND result='admitted' AND verification='verified' GROUP BY 1" } }];
    else if (/gender|age/.test(u)) calls = [{ name: 'get_data_dictionary', args: {} }];
    else calls = [{ name: 'get_overview', args: {} }, { name: 'diagnose_performance', args: {} }];
    const toolCalls = calls.map((c, i) => ({ id: 'mock_' + i, ...c }));
    return { text: '', toolCalls, model: 'mock', assistantMessage: { role: 'assistant', text: '', toolCalls } };
  }
  // summarise tool results
  const res = last.results || []; const parts = [];
  for (const r of res) {
    const c = r.content || {};
    if (r.name === 'get_overview' && c.totals) parts.push(`As of ${c.as_of}: ${c.totals.registered} registered, ${c.totals.visitors} verified visitors, spend INR ${c.totals.spend}.`);
    else if (r.name === 'diagnose_performance' && c.recommendations) parts.push('Decisions: ' + c.recommendations.map(x => `${x.campaign_id} ${x.decision}`).join(', ') + '.');
    else if (r.name === 'propose_action') parts.push(`Proposed action #${c.pending_action_id} - please click Confirm.`);
    else if (r.name === 'query_database') parts.push(`Query returned ${c.row_count} rows: ${JSON.stringify(c.rows)}`);
    else if (r.name === 'get_data_dictionary') parts.push('The dataset does not contain that: ' + (c.not_in_data || [])[0]);
    else if (c.error) parts.push(`Tool error: ${c.error}`);
  }
  const text = '[mock provider] ' + parts.join(' ');
  return { text, toolCalls: [], model: 'mock', assistantMessage: { role: 'assistant', text } };
}
module.exports = { chat };
