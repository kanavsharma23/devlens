import 'dotenv/config';
import OpenAI from 'openai';
import { execSync } from 'child_process';

const client = new OpenAI();
const POSTHOG_PROJECT_ID = process.env.POSTHOG_PROJECT_ID;
const SENTRY_PROJECT_ID = process.env.SENTRY_PROJECT_ID;

// ─── TOOL IMPLEMENTATIONS ───────────────────────────────────

function tool_inspect_schema({ schema, table }) {
  const sql = table
    ? `SELECT column_name, data_type FROM coral.columns WHERE schema_name = '${schema}' AND table_name = '${table}'`
    : `SELECT table_name FROM coral.tables WHERE schema_name = '${schema}' ORDER BY table_name LIMIT 50`;
  try {
    const out = execSync(`coral sql --format json "${sql}"`, {
      encoding: 'utf8', maxBuffer: 5 * 1024 * 1024
    });
    return { success: true, rows: JSON.parse(out) };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function tool_run_coral_sql({ sql }) {
  try {
    const escaped = sql.replace(/"/g, '\\"').replace(/\n/g, ' ').replace(/\s+/g, ' ');
    const start = Date.now();
    const out = execSync(`coral sql --format json "${escaped}"`, {
      encoding: 'utf8', maxBuffer: 10 * 1024 * 1024
    });
    const rows = JSON.parse(out);
    return {
      success: true,
      row_count: rows.length,
      execution_ms: Date.now() - start,
      rows: rows.slice(0, 50)  // cap context to first 50 rows
    };
  } catch (e) {
    // Surface Coral's actual error message so the agent can self-correct
    const stderr = e.stderr?.toString() || e.message;
    return { success: false, error: stderr.slice(0, 1000) };
  }
}

function tool_classify_features({ features }) {
  // We trust the agent's classification but validate the shape
  if (!Array.isArray(features)) {
    return { success: false, error: 'features must be an array' };
  }
  return { success: true, classified: features };
}

const TOOLS = {
  inspect_schema: tool_inspect_schema,
  run_coral_sql: tool_run_coral_sql,
  classify_features: tool_classify_features
};

// ─── TOOL DEFINITIONS (sent to GPT so it knows what's available) ───

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'inspect_schema',
      description: 'List tables in a schema, or list columns in a specific table. Use this BEFORE writing SQL when uncertain about column names or required filters.',
      parameters: {
        type: 'object',
        properties: {
          schema: { type: 'string', description: 'Schema name like "linear", "posthog", "sentry", "github"' },
          table: { type: 'string', description: 'Optional table name. If omitted, lists tables in the schema.' }
        },
        required: ['schema']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'run_coral_sql',
      description: 'Execute a SQL query through Coral. Returns row_count and rows (capped at 50). On error, returns the error message so you can self-correct.',
      parameters: {
        type: 'object',
        properties: {
          sql: { type: 'string', description: 'Complete SQL query. Use CTEs and LEFT JOIN. No subqueries in SELECT.' }
        },
        required: ['sql']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'classify_features',
      description: 'Submit your final classification of features into buckets. Call this ONLY after you have queried the data.',
      parameters: {
        type: 'object',
        properties: {
          features: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                identifier: { type: 'string' },
                name: { type: 'string' },
                bucket: { type: 'string', enum: ['healthy', 'zombie', 'silent_failure', 'hidden_gem', 'unverified'] },
                reasoning: { type: 'string', description: 'Cite specific numbers from the data.' },
                key_metric: { type: 'string' }
              },
              required: ['identifier', 'name', 'bucket', 'reasoning']
            }
          }
        },
        required: ['features']
      }
    }
  }
];

// ─── SYSTEM PROMPT ──────────────────────────────────────────

const SYSTEM_PROMPT = `You are DevLens, an AI agent that finds stale, broken, and unused product features by joining data across Linear, PostHog, and Sentry through Coral.

YOUR PROCESS — follow this exact flow:
1. Briefly inspect the schema of each source you'll need (inspect_schema tool). Don't skip this — it prevents hallucinated columns.
2. Write ONE SQL query that joins across all three sources (run_coral_sql tool).
3. If the SQL fails or returns suspicious data, inspect more and retry. Max 2 retries.
4. Classify each feature into a bucket (classify_features tool).

REQUIRED FILTERS:
- posthog.events: WHERE environment_id = '${POSTHOG_PROJECT_ID}'
- sentry.issues: WHERE project = '${SENTRY_PROJECT_ID}'
- Numeric IDs are stored as Utf8 — wrap in single quotes.

SQL DIALECT NOTES (Coral uses DataFusion):
- NO subqueries in SELECT. Use CTEs + LEFT JOIN.
- String concat: ||
- For substring match: long_column LIKE '%' || short_column || '%' (long text on the LEFT of LIKE).

CORRECT COLUMNS TO USE — DO NOT SUBSTITUTE:
- For PostHog unique users: COUNT(DISTINCT distinct_id) — NOT person_id (person_id is often NULL).
- For PostHog event name: event column.
- For Sentry error count: count column (total events for this issue type).
- For Sentry affected users: user_count column.
- For Linear features: filter by state_name = 'Done' AND label_names = 'Feature' (exact equality, not LIKE).

CORRECT JOIN PATTERNS (use these exactly):
- Linear ↔ PostHog: f.description LIKE '%' || u.event || '%'  (description contains event name in backticks)
- Linear ↔ Sentry: LOWER(e.title) LIKE '%' || LOWER(f.title) || '%'  (sentry title contains the feature name)

When the same feature has multiple matching Sentry issues, use SUM():
  LEFT JOIN sentry_aggregated s ON ...
  -- where sentry_aggregated already pre-aggregates with SUM(count), SUM(user_count) GROUP BY feature
OR aggregate in the outer SELECT with SUM(e.error_count), SUM(e.user_count) and GROUP BY feature columns.
BUCKET RULES (evaluate in order, first match wins):
1. silent_failure: error_count >= 20 AND error_count > usage_events
2. unverified: usage_events = 0 AND no PostHog event name in description
3. hidden_gem: usage_events >= 10 AND unique_users <= 10 AND (events/users) >= 3
4. zombie: usage_events < 5
5. healthy: everything else

Always cite specific numbers in reasoning (e.g. "40 errors / 38 affected users").`;

// ─── THE AGENT LOOP ─────────────────────────────────────────

const MAX_TOOL_CALLS = 8;

async function runAgent(task) {
  console.log(`\n🧠 Task: ${task}\n`);
  console.log(`${'─'.repeat(60)}`);

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: task }
  ];

  let toolCallsUsed = 0;
  let finalResult = null;

  while (toolCallsUsed < MAX_TOOL_CALLS) {
    const response = await client.chat.completions.create({
      model: 'gpt-4o',
      messages,
      tools: TOOL_DEFS,
      tool_choice: 'auto',
      max_tokens: 2000
    });

    const msg = response.choices[0].message;
    messages.push(msg);

    if (!msg.tool_calls || msg.tool_calls.length === 0) {
      // Agent decided to respond without calling a tool — usually done
      console.log(`\n💬 Agent: ${msg.content || '(no content)'}`);
      break;
    }

    for (const call of msg.tool_calls) {
      toolCallsUsed++;
      const name = call.function.name;
      const args = JSON.parse(call.function.arguments);

      console.log(`\n[${toolCallsUsed}/${MAX_TOOL_CALLS}] 🔧 ${name}(${formatArgs(args)})`);
      if (name === 'run_coral_sql') {
  console.log('    --- SQL ---');
  console.log(args.sql.split('\n').map(l => '    ' + l).join('\n'));
  console.log('    -----------');
}

      const impl = TOOLS[name];
      const result = impl ? impl(args) : { success: false, error: `Unknown tool ${name}` };

      logToolResult(name, result);

      // If the agent submitted final classification, we're done
      if (name === 'classify_features' && result.success) {
        finalResult = result.classified;
      }

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result)
      });
    }

    if (finalResult) break;
  }

  if (toolCallsUsed >= MAX_TOOL_CALLS && !finalResult) {
    console.log(`\n⚠️  Hit tool call limit (${MAX_TOOL_CALLS}) without classification.`);
  }

  return finalResult;
}

// ─── PRESENTATION HELPERS ───────────────────────────────────

function formatArgs(args) {
  return Object.entries(args)
    .map(([k, v]) => {
      const str = typeof v === 'string' ? v : JSON.stringify(v);
      return `${k}: ${str.length > 60 ? str.slice(0, 60) + '…' : str}`;
    })
    .join(', ');
}

function logToolResult(name, result) {
  if (!result.success) {
    console.log(`    ❌ ${result.error?.slice(0, 200)}`);
    return;
  }
  if (name === 'inspect_schema') {
    console.log(`    ✓ ${result.rows.length} ${result.rows[0]?.table_name ? 'tables' : 'columns'}`);
  } else if (name === 'run_coral_sql') {
    console.log(`    ✓ ${result.row_count} rows in ${result.execution_ms}ms`);
  } else if (name === 'classify_features') {
    console.log(`    ✓ Classified ${result.classified.length} features`);
  }
}

function printFinalResults(features) {
  if (!features) {
    console.log(`\n⚠️  No final classification returned.`);
    return;
  }
  console.log(`\n${'─'.repeat(60)}\n📊 FINAL CLASSIFICATION\n`);
  const emoji = {
    healthy: '🟢', zombie: '🟡', silent_failure: '🔴',
    hidden_gem: '🟣', unverified: '⚫'
  };
  for (const f of features) {
    console.log(`${emoji[f.bucket] || '❓'} [${f.identifier}] ${f.name} → ${f.bucket}`);
    console.log(`   ${f.reasoning}\n`);
  }
}

// ─── ENTRY POINT ────────────────────────────────────────────

const TASK = 'Identify every shipped feature in Linear (state_name=Done, label_names=Feature) and classify each one into a bucket based on its usage in PostHog and errors in Sentry. Inspect schemas first if uncertain, write one cross-source SQL query, then classify all features.';

const result = await runAgent(TASK);
printFinalResults(result);