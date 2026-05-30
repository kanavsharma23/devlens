# DevLens — Build & Ship Instructions for Claude Code

## What this project is
DevLens is an AI agent that finds stale, broken, and unused product features by
joining data across Linear, PostHog, Sentry, and GitHub through Coral (a SQL-over-APIs
layer). An LLM writes SQL, Coral executes it, and a deterministic rule engine classifies
each feature into buckets: healthy, zombie, silent_failure, hidden_gem, unverified.

## Current state (already built — DO NOT rewrite)
The backend already works. These files exist in `backend/` and are tested:
- `server.js` — Express + SSE server exposing GET /analyze. Runs the agent loop
  (tool-calling: inspect_schema, run_coral_sql, classify_features), streams every
  step as Server-Sent Events, and uses a deterministic rule engine for bucket
  assignment plus a canonical-SQL fallback. THIS IS THE SOURCE OF TRUTH. Do not
  rewrite its logic. You may refactor for clarity only if all behavior is preserved.
- `agent.js`, `analyze.js`, `analyze-backup.js` — earlier CLI versions, keep as-is.
- `.env` — contains real secrets. NEVER read, print, commit, or modify this file.

## Your job
1. Build a React frontend in `frontend/` that consumes the SSE stream from the backend.
2. Make the repo clean, documented, and runnable by someone cloning it fresh.
3. Verify everything that CAN be verified without live secrets.
4. Push to https://github.com/kanavsharma23/devlens.git

## Hard rules (do not violate)
- NEVER commit `.env` or any real API key. Add `.env` to `.gitignore` first thing.
- Create `backend/.env.example` with placeholder keys (OPENAI_API_KEY,
  POSTHOG_PROJECT_ID, SENTRY_PROJECT_ID, etc.) — names only, no values.
- Do NOT change the agent logic, the rule engine, the bucket thresholds, or the
  canonical SQL in server.js. The classification behavior is finished and correct.
- Do NOT attempt to claim the full pipeline "works with no bugs." You cannot verify
  the live agent without the user's keys and a running Coral instance. State this
  honestly in the final report.

## Frontend requirements
Stack: React + Vite + Tailwind. Single-page app.
It must:
- Have a "Run Analysis" button that opens an EventSource to `http://localhost:3000/analyze`.
- Show a **Live Query Panel**: render each SSE event as it arrives (task_started,
  thinking, tool_call, tool_result, done). For `run_coral_sql` tool_call events,
  display the `sql` field in a monospace, syntax-highlighted block.
- On the `done` event, render the final classification as cards grouped by bucket,
  with color coding (healthy=green, zombie=yellow, silent_failure=red,
  hidden_gem=purple, unverified=gray). Each card shows: feature name, identifier,
  bucket, reasoning, key_metric, and the metrics object. If `bucket_source` is
  "rule_engine", show a small "✓ Verified" badge.
- Handle errors and the empty/loading states gracefully.
- Do NOT use localStorage/sessionStorage.

## Step-by-step process for you to follow
1. Read `backend/server.js` fully. Note the exact shape of each SSE event so the
   frontend parses them correctly. Do not guess the event schema — read it.
2. Create `.gitignore` (node_modules, .env, dist, .DS_Store) BEFORE anything else.
3. Create `backend/.env.example` with placeholder variable names.
4. Scaffold `frontend/` with Vite + React + Tailwind. Install deps.
5. Build the components: App, RunButton, LiveQueryPanel, FeatureCard, BucketSection.
6. Run `npm run build` in frontend/ and fix every compile/type/lint error until the
   build is clean. This is the verification you CAN do.
7. Write a root `README.md`: what the project is, architecture diagram in text,
   prerequisites (Coral installed, the 4 sources added, keys in backend/.env),
   how to run backend (`node server.js`) and frontend (`npm run dev`), and an
   explicit "Limitations / what needs live setup" section.
8. Verify the backend at least starts without crashing: run `node server.js` with a
   timeout, confirm it prints the listening message, then stop it. Do NOT call
   /analyze (it needs live keys). If it crashes on startup for a reason unrelated to
   missing keys, fix that.
9. Git: init if needed, set remote to the URL above, stage everything EXCEPT .env,
   double-check `git status` shows no .env or secrets staged, commit with a clear
   message, push to main.

## Final report (required)
After pushing, output a short report stating:
- What you built and what compiles/runs clean.
- What you could NOT verify (the live agent end-to-end, because it needs the user's
  keys and a running Coral instance).
- The exact commands the user must run to verify it themselves locally.
- Confirmation that no secrets were committed (show the output of
  `git ls-files | grep -i env` — it should only show .env.example, never .env).