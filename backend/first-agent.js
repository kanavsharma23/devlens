import 'dotenv/config';
import OpenAI from 'openai';
import { execSync } from 'child_process';

const client = new OpenAI();

function runCoralSQL(sql) {
  const escaped = sql.replace(/"/g, '\\"').replace(/\n/g, ' ');
  const output = execSync(`coral sql --format json "${escaped}"`, {
    encoding: 'utf8',
    env: { ...process.env }
  });
  return JSON.parse(output);
}

async function askAgent(question) {
  // Step 1: GPT writes SQL
  const sqlResp = await client.chat.completions.create({
    model: 'gpt-4o',
    max_tokens: 500,
    messages: [
      {
        role: 'system',
        content: `You write SQL for Coral, a SQL-over-APIs platform.

Available GitHub table functions (use these for searches):
- github.search_repositories(q => '<query>', sort => '<stars|forks|updated>', order => '<asc|desc>')
  Returns: id, full_name, html_url, description, language, stargazers_count, forks_count, updated_at, score
  Query syntax examples: 'react stars:>10000', 'language:typescript pushed:>2026-01-01'

- github.search_issues(q => '<query>', sort => '<created|updated|comments>', order => '<asc|desc>')
  Returns: title, html_url, score, state, number, user_login, repository_url

Available tables (use these when you already know the repo):
- github.issues — REQUIRES WHERE owner = '<x>' AND repo = '<y>'
  Columns: number, title, state, created_at, body, user_login

Rules:
- Return ONLY the SQL, no markdown code fences, no commentary, no explanation.
- For table functions, use the named-argument syntax: function_name(arg => 'value')
- Quote string values with single quotes.`
      },
      { role: 'user', content: question }
    ]
  });
  const sql = sqlResp.choices[0].message.content.trim().replace(/^```sql\s*/i, '').replace(/```\s*$/, '');

  console.log('\n--- SQL GPT wrote ---');
  console.log(sql);

  // Step 2: Coral runs it
  const rows = runCoralSQL(sql);
  console.log('\n--- Coral returned ---');
  console.log(`${rows.length} rows`);

  // Step 3: GPT interprets
  const interpretResp = await client.chat.completions.create({
    model: 'gpt-4o',
    max_tokens: 500,
    messages: [{
      role: 'user',
      content: `Question: ${question}\n\nResults from the database:\n${JSON.stringify(rows, null, 2)}\n\nGive a one-paragraph answer based on this data.`
    }]
  });

  console.log('\n--- GPT\'s answer ---');
  console.log(interpretResp.choices[0].message.content);
}

await askAgent('What are the 5 most-starred React repositories on GitHub?');