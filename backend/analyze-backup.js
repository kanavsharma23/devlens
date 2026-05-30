import 'dotenv/config';
import OpenAI from 'openai';
import { execSync } from 'child_process';

const client = new OpenAI();

const POSTHOG_PROJECT_ID = process.env.POSTHOG_PROJECT_ID;
const SENTRY_PROJECT_ID = process.env.SENTRY_PROJECT_ID;

// ─── SCHEMA: hand-written, given to GPT in every prompt ───
// This is what stops it from hallucinating column names.
const SCHEMA_HINTS = `
You write SQL for Coral, which executes it across multiple APIs.

AVAILABLE TABLES AND THEIR REQUIRED FILTERS:

linear.issues (no required filter)
  columns: id, identifier, title, description, state_name, label_names, priority, created_at, completed_at
  notes:
    - state_name = 'Done' for shipped features
    - label_names = 'Feature' for feature work
    - description is a long text paragraph that often mentions PostHog event names in backticks like \`csv_export_completed\`
    - description also often mentions file paths like \`src/features/bulk-delete/\`

posthog.events (REQUIRES: WHERE environment_id = '${POSTHOG_PROJECT_ID}')
  columns: id, event, distinct_id, timestamp, environment_id, project_id, properties
  notes:
    - 'event' column contains short snake_case names like 'csv_export_completed', 'bulk_delete_executed'
    - to count usage per event: GROUP BY event, then SUM/COUNT

sentry.issues (REQUIRES: WHERE project = '${SENTRY_PROJECT_ID}')
  columns: id, short_id, title, status, level, count, user_count, first_seen, last_seen, project
  notes:
    - 'count' = total error events for this issue, 'user_count' = affected users
    - 'title' is the short error message like: 'TypeError: Cannot read property "id" of undefined'
    - 'title' does NOT contain Linear ticket IDs or feature names
    - file paths (like 'src/features/bulk-delete/handler.ts') appear inside the title's value OR in stack frames

CRITICAL JOIN PATTERNS — USE THESE EXACTLY:

To match Linear features to PostHog usage by event name in description:
  -- description CONTAINS the event name, so description goes LEFT of LIKE
  LEFT JOIN posthog_events_grouped pe ON linear.description LIKE '%' || pe.event || '%'

To match Linear features to Sentry errors by file path in description:
  -- The Linear description contains file paths like 'src/features/bulk-delete/'
  -- The Sentry title contains those file paths or the feature slug
  -- Match by extracting feature slug from description, e.g. 'bulk-delete'
  LEFT JOIN sentry.issues s ON linear.description LIKE '%' || REPLACE(LOWER(linear.title), ' ', '-') || '%' AND s.title LIKE '%' || REPLACE(LOWER(linear.title), ' ', '-') || '%'

  Simpler alternative — both sides match against a feature slug derived from the title:
  -- Use the Linear ticket's title, slugified, e.g. 'Bulk Delete' → 'bulk-delete'
  -- Then check if that slug appears in BOTH the description AND any sentry title's file path

SQL DIALECT NOTES (Coral uses DataFusion):
- Subqueries in SELECT are NOT supported. Use CTEs (WITH ... AS) + LEFT JOIN.
- Numeric IDs must be wrapped in single quotes.
- String concatenation: use ||
- LOWER(x) and REPLACE(x, ' ', '-') both work.
- To check substring match: column LIKE '%' || other_column || '%'
  REMEMBER: the column on the LEFT of LIKE is the LONGER text. The thing being SEARCHED FOR goes on the RIGHT inside the wildcards.
  EXAMPLE: linear_description LIKE '%' || posthog_event || '%'   ← correct (description is long, event is short)
  WRONG:   posthog_event LIKE '%' || linear_description || '%'   ← never matches (event is short)


HARD RULE FOR SENTRY MATCHING — DO NOT VIOLATE:

To match Linear features to Sentry errors, use EXACTLY this single-condition JOIN:

  LEFT JOIN errors e ON LOWER(e.title) LIKE '%' || LOWER(f.title) || '%'

Do NOT add additional conditions like 'f.description LIKE ...'. The match is based on the feature title appearing inside the error title, lowercase, with no other conditions. Errors that don't contain the feature title in their text will not match — that's correct behavior.

Example match: feature title "Bulk Delete" matches error title "NetworkError: bulk delete request timed out".
Example non-match: feature title "CSV Export v2" matches no error titles — error count will be 0.

WORKED EXAMPLE OF A CORRECT JOIN:

WITH features AS (
  SELECT id, identifier, title, description
  FROM linear.issues
  WHERE state_name = 'Done' AND label_names = 'Feature'
),
usage AS (
  SELECT event, COUNT(*) AS events, COUNT(DISTINCT distinct_id) AS users
  FROM posthog.events
  WHERE environment_id = '${POSTHOG_PROJECT_ID}'
  GROUP BY event
),
errors AS (
  SELECT title, count AS error_count, user_count AS affected_users
  FROM sentry.issues
  WHERE project = '${SENTRY_PROJECT_ID}'
)
SELECT
  f.identifier,
  f.title AS feature,
  COALESCE(u.events, 0) AS usage_events,
  COALESCE(u.users, 0) AS unique_users,
  COALESCE(SUM(e.error_count), 0) AS error_count,
  COALESCE(SUM(e.affected_users), 0) AS affected_users
FROM features f
LEFT JOIN usage u ON f.description LIKE '%' || u.event || '%'
LEFT JOIN errors e ON LOWER(e.title) LIKE '%' || LOWER(f.title) || '%'
GROUP BY f.identifier, f.title, u.events, u.users
ORDER BY f.identifier;`

// ─── PROMPT 1: write SQL given a task ───
async function writeSql(task) {
  const resp = await client.chat.completions.create({
    model: 'gpt-4o',
    max_tokens: 800,
    messages: [
      {
        role: 'system',
        content: `${SCHEMA_HINTS}

Your job: given a task description, output ONE SQL query that retrieves the data needed to complete it.

Output ONLY the SQL. No markdown fences, no commentary, no explanation. Just SQL.`
      },
      { role: 'user', content: task }
    ]
  });
  return resp.choices[0].message.content
    .trim()
    .replace(/^```sql\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
}

// ─── EXEC SQL via Coral ───
function runCoralSql(sql) {
  const escaped = sql.replace(/"/g, '\\"').replace(/\n/g, ' ').replace(/\s+/g, ' ');
  const output = execSync(`coral sql --format json "${escaped}"`, {
    encoding: 'utf8',
    env: { ...process.env },
    maxBuffer: 10 * 1024 * 1024
  });
  return JSON.parse(output);
}

// ─── PROMPT 2: classify rows into buckets ───
async function classify(task, sql, rows) {
  const resp = await client.chat.completions.create({
    model: 'gpt-4o',
    max_tokens: 2000,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: `You classify shipped product features into one of five buckets based on data.

BUCKETS — evaluate in this exact order, pick the FIRST match:

1. "silent_failure" — error_count >= 20 AND error_count > usage_events. Errors clearly outweigh usage. The feature is being used but failing more than it succeeds.

2. "unverified" — usage_events = 0 AND the feature's description does not contain a clear PostHog event name. Honest acknowledgment that the data is missing, not that the feature is unused.

3. "hidden_gem" — usage_events >= 10 AND unique_users <= 10 AND (usage_events / unique_users) >= 3. Power-user pattern: a small group uses it repeatedly. Compute the ratio explicitly.

4. "zombie" — usage_events < 5 over 30 days. Almost no one uses it.

5. "healthy" — everything else. Has usage, errors are minor or zero, not a hidden gem.

OUTPUT FORMAT (strict JSON):
{
  "features": [
    {
      "identifier": "WEM-X",
      "name": "Feature Name",
      "bucket": "silent_failure|unverified|hidden_gem|zombie|healthy",
      "reasoning": "1-2 sentences citing SPECIFIC NUMBERS from the data. Format: 'X events from Y users (X/Y = Z events per user), W errors affecting V users.'",
      "key_metric": "the single most important number, e.g. '140 errors / 89 affected users'"
    }
  ]
}

RULES:
- Cite EXACT numbers in reasoning. Never round, never invent.
- For hidden_gem: you MUST compute events/users ratio and state it in reasoning. If ratio < 3, it's not a hidden gem even if user count is low.
- Check buckets in order 1→5. First match wins. Don't second-guess.
- Silent failure has high impact in the demo — be vigilant about catching it.`
      },
      {
        role: 'user',
        content: `Task: ${task}

SQL that was executed:
${sql}

Results from Coral (${rows.length} rows):
${JSON.stringify(rows, null, 2)}

Classify each feature into a bucket with reasoning.`
      }
    ]
  });

  return JSON.parse(resp.choices[0].message.content);
}

// ─── MAIN ───
async function analyze(question) {
  console.log(`\n🧠 Question: ${question}\n`);

  console.log('📝 Step 1: GPT writes SQL...');
  const sql = await writeSql(question);
  console.log('\n--- SQL ---');
  console.log(sql);

  console.log('\n⚡ Step 2: Coral executes SQL...');
  const start = Date.now();
  const rows = runCoralSql(sql);
  const elapsed = Date.now() - start;
  console.log(`✓ Returned ${rows.length} rows in ${elapsed}ms`);

  console.log('\n🪣 Step 3: GPT classifies features into buckets...');
  const classification = await classify(question, sql, rows);

  console.log('\n--- RESULTS ---');
  for (const f of classification.features) {
    const emoji = {
      healthy: '🟢',
      zombie: '🟡',
      silent_failure: '🔴',
      hidden_gem: '🟣',
      unverified: '⚫'
    }[f.bucket] || '❓';
    console.log(`${emoji} [${f.identifier}] ${f.name} → ${f.bucket}`);
    console.log(`   ${f.reasoning}\n`);
  }

  return { sql, rows, classification, elapsed };
}

// Run with a hardcoded task for now
await analyze(
  'For every feature shipped (linear issues with label_names=Feature and state_name=Done), ' +
  'gather THREE signals: ' +
  '(1) usage events from PostHog: total count AND unique users, matching event names found in the linear ticket description. ' +
  '(2) error data from Sentry: error count and affected users, matching by file path or feature name in the sentry issue title. ' +
  '(3) the ticket itself (identifier, title, description). ' +
  'Return one row per feature with all three signals as columns. Use LEFT JOINs so features missing data still appear.'
);