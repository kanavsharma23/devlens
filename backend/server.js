import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import OpenAI from 'openai';
import { execSync } from 'child_process';

const app = express();
app.use(cors());
app.use(express.json());

const client = new OpenAI();
// Per-request state to enable deterministic classification
const sessionState = new Map();
const POSTHOG_PROJECT_ID = process.env.POSTHOG_PROJECT_ID;
const SENTRY_PROJECT_ID = process.env.SENTRY_PROJECT_ID;

// ─── TOOL IMPLEMENTATIONS (same as agent.js) ────────────────
// ─── DETERMINISTIC BUCKET ASSIGNMENT ────────────────────────
// The LLM is flaky on threshold rules. We do this in code.

function assignBucket({ usage_events, unique_users, error_count, has_event_name }) {
  const events = Number(usage_events) || 0;
  const users = Number(unique_users) || 0;
  const errors = Number(error_count) || 0;

  // Rule 1: silent_failure
  if (errors >= 20 && errors > events) return 'silent_failure';

  // Rule 2: unverified
  if (events === 0 && !has_event_name) return 'unverified';

  // Rule 3: hidden_gem
  if (events >= 10 && users <= 10 && users > 0 && (events / users) >= 3) return 'hidden_gem';

  // Rule 4: zombie
  if (events < 5) return 'zombie';

  // Rule 5: healthy
  return 'healthy';
}

function tool_inspect_schema({ schema, table }) {
  const sql = table
    ? `SELECT column_name, data_type FROM coral.columns WHERE schema_name = '${schema}' AND table_name = '${table}'`
    : `SELECT table_name FROM coral.tables WHERE schema_name = '${schema}' ORDER BY table_name LIMIT 50`;
  try {
    const out = execSync(`coral sql --format json "${sql}"`, { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024 });
    return { success: true, rows: JSON.parse(out) };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function tool_run_coral_sql({ sql }, sessionId) {
  try {
    const escaped = sql.replace(/"/g, '\\"').replace(/\n/g, ' ').replace(/\s+/g, ' ');
    const start = Date.now();
    const out = execSync(`coral sql --format json "${escaped}"`, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    const rows = JSON.parse(out);
    // Store rows for later deterministic classification
    if (sessionId) sessionState.set(sessionId, { lastRows: rows, lastSql: sql });
    return { success: true, row_count: rows.length, execution_ms: Date.now() - start, rows: rows.slice(0, 50) };
  } catch (e) {
    return { success: false, error: (e.stderr?.toString() || e.message).slice(0, 1000) };
  }
}

function tool_classify_features({ features }, sessionId) {
  if (!Array.isArray(features)) return { success: false, error: 'features must be an array' };

  const session = sessionState.get(sessionId);
  if (!session || !session.lastRows) {
    return { success: false, error: 'No SQL results found — run a query first.' };
  }

  // Build a lookup from the actual SQL row data (this is authoritative)
  const rowsByIdentifier = new Map();
  for (const row of session.lastRows) {
    rowsByIdentifier.set(row.identifier, row);
  }

  // For each feature the LLM submitted, override the bucket using code logic
  const verified = features.map(f => {
    const row = rowsByIdentifier.get(f.identifier);
    if (!row) {
      return { ...f, bucket_source: 'llm', _warning: 'no matching SQL row' };
    }

    // Detect whether the description mentioned a PostHog event name
    // (Heuristic: usage_events > 0 means an event matched, so name was in description)
    const has_event_name = (Number(row.usage_events) || 0) > 0;

    const computed = assignBucket({
      usage_events: row.usage_events,
      unique_users: row.unique_users,
      error_count: row.error_count ?? row.total_error_count,
      has_event_name
    });

    return {
      ...f,
      bucket: computed,                   // override with deterministic bucket
      bucket_source: 'rule_engine',
      llm_suggested_bucket: f.bucket,     // keep what LLM thought, for transparency
      metrics: {
        usage_events: row.usage_events,
        unique_users: row.unique_users,
        error_count: row.error_count ?? row.total_error_count
      }
    };
  });

  return { success: true, classified: verified };
}

const TOOLS = { inspect_schema: tool_inspect_schema, run_coral_sql: tool_run_coral_sql, classify_features: tool_classify_features };

// ─── TOOL DEFS (same as agent.js) ───────────────────────────

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'inspect_schema',
      description: 'List tables in a schema, or list columns in a specific table. Use this BEFORE writing SQL when uncertain about column names or required filters.',
      parameters: {
        type: 'object',
        properties: {
          schema: { type: 'string', description: 'Schema name like linear, posthog, sentry, github' },
          table: { type: 'string', description: 'Optional table name. If omitted, lists tables.' }
        },
        required: ['schema']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'run_coral_sql',
      description: 'Execute a SQL query through Coral. Returns row_count and rows (capped at 50). On error, returns error message so you can self-correct.',
      parameters: {
        type: 'object',
        properties: { sql: { type: 'string', description: 'Complete SQL query.' } },
        required: ['sql']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'classify_features',
      description: 'Submit your final classification of features into buckets. Call this ONLY after querying the data.',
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
                reasoning: { type: 'string' },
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

const SYSTEM_PROMPT = `You are DevLens, an AI agent that finds stale, broken, and unused product features by joining data across Linear, PostHog, and Sentry through Coral.

YOUR PROCESS:
1. Briefly inspect the schema of each source you'll need (inspect_schema tool).
2. Write ONE SQL query that joins across all three sources (run_coral_sql tool).
3. If the SQL fails or returns suspicious data, inspect more and retry. Max 2 retries.
4. Classify each feature into a bucket (classify_features tool).

REQUIRED FILTERS:
- posthog.events: WHERE environment_id = '${POSTHOG_PROJECT_ID}'
- sentry.issues: WHERE project = '${SENTRY_PROJECT_ID}'

CORRECT COLUMNS — DO NOT SUBSTITUTE:
- PostHog unique users: COUNT(DISTINCT distinct_id) — NOT person_id.
- PostHog event name: event column.
- Sentry error count: count column. Sentry affected users: user_count column.
- Linear filters: state_name = 'Done' AND label_names = 'Feature' (exact equality).

CORRECT JOIN PATTERNS:
- Linear ↔ PostHog: f.description LIKE '%' || u.event || '%'
- Linear ↔ Sentry: LOWER(e.title) LIKE '%' || LOWER(f.title) || '%'
- For Sentry aggregation: pre-aggregate in a CTE with JOIN to features, then SUM(count), SUM(user_count) GROUP BY feature.

SQL DIALECT (Coral/DataFusion):
- No subqueries in SELECT. Use CTEs + LEFT JOIN.
- String concat with ||. Numeric IDs as quoted strings.

BUCKET RULES — these are HARD THRESHOLDS, not suggestions. Evaluate in order, first match wins. Apply mechanically without second-guessing.

1. silent_failure: IF (error_count >= 20 AND error_count > usage_events) THEN silent_failure. PERIOD. Do not consider "whether errors seem excessive" — the threshold IS the definition. A feature with 15 usage events and 40 errors is silent_failure. Always.

2. unverified: IF (usage_events = 0 AND no PostHog event name in the Linear description) THEN unverified.

3. hidden_gem: IF (usage_events >= 10 AND unique_users <= 10 AND (usage_events / unique_users) >= 3) THEN hidden_gem. Compute the ratio explicitly.

4. zombie: IF (usage_events < 5) THEN zombie.

5. healthy: everything else.

DO NOT add qualitative judgments like "not excessive" or "seems acceptable" — the buckets are defined by the numbers alone. Your job is mechanical pattern matching against the thresholds. Reasoning text should cite the threshold ("40 errors > 15 usage events, and 40 >= 20 threshold → silent_failure").

Always cite specific numbers in reasoning.`;

// ─── SSE HELPER ─────────────────────────────────────────────

function sseSend(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

// ─── AGENT LOOP — emits SSE events instead of console.log ───

async function runAgentStreaming(task, res) {
  const sessionId = Math.random().toString(36).slice(2);
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: task }
  ];

  sseSend(res, 'task_started', { task });

  const MAX_TOOL_CALLS = 8;
  let toolCallsUsed = 0;
  let finalResult = null;

  while (toolCallsUsed < MAX_TOOL_CALLS) {
    sseSend(res, 'thinking', { step: toolCallsUsed + 1 });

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
      sseSend(res, 'agent_message', { content: msg.content });
      break;
    }

    for (const call of msg.tool_calls) {
      toolCallsUsed++;
      const name = call.function.name;
      const args = JSON.parse(call.function.arguments);

      sseSend(res, 'tool_call', {
        step: toolCallsUsed,
        name,
        args,
        sql: name === 'run_coral_sql' ? args.sql : undefined
      });

      const result = (name === 'run_coral_sql' || name === 'classify_features')
  ? TOOLS[name](args, sessionId)
  : TOOLS[name](args);

      sseSend(res, 'tool_result', {
        step: toolCallsUsed,
        name,
        success: result.success,
        summary: summarizeResult(name, result),
        // Don't send full rows over SSE — keep payloads small
      });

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

  sseSend(res, 'done', {
    classification: finalResult,
    tool_calls_used: toolCallsUsed,
    hit_limit: toolCallsUsed >= MAX_TOOL_CALLS && !finalResult
  });
sessionState.delete(sessionId);
}

function summarizeResult(name, result) {
  if (!result.success) return `error: ${result.error?.slice(0, 150)}`;
  if (name === 'inspect_schema') return `${result.rows.length} ${result.rows[0]?.table_name ? 'tables' : 'columns'}`;
  if (name === 'run_coral_sql') return `${result.row_count} rows in ${result.execution_ms}ms`;
  if (name === 'classify_features') return `${result.classified.length} features classified`;
  return 'ok';
}

// ─── ROUTES ──────────────────────────────────────────────────

app.get('/analyze', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const task = req.query.task || 'Identify every shipped feature in Linear (state_name=Done, label_names=Feature) and classify each one into a bucket based on its usage in PostHog and errors in Sentry. Inspect schemas first if uncertain, write one cross-source SQL query, then classify all features.';

  try {
    await runAgentStreaming(task, res);
  } catch (err) {
    sseSend(res, 'error', { message: err.message });
  } finally {
    res.end();
  }
});

app.get('/health', (req, res) => res.json({ ok: true }));

const PORT = 3000;
app.listen(PORT, () => {
  console.log(`🚀 DevLens server listening on http://localhost:${PORT}`);
  console.log(`   Try: curl -N http://localhost:${PORT}/analyze`);
});