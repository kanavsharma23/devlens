# DevLens

AI-powered feature health analysis. Joins data across **Linear**, **PostHog**, and **Sentry** through [Coral](https://docs.trycoral.dev) to classify every shipped feature into a health bucket.

```
┌─────────────────────────────────────────────────────────┐
│                      DevLens                            │
│                                                         │
│  React + Vite frontend  ──SSE──►  Express backend       │
│  (port 5173)                       (port 3000)          │
│                                         │               │
│                              OpenAI GPT-4o agent        │
│                                         │               │
│                               coral CLI (SQL layer)     │
│                              /     |     \              │
│                          Linear PostHog Sentry          │
└─────────────────────────────────────────────────────────┘
```

## How it works

1. The backend runs a GPT-4o agent that writes SQL against your data sources via the `coral` CLI.
2. The agent inspects schemas, executes a cross-source SQL query, then calls `classify_features`.
3. A deterministic rule engine overrides the LLM's bucket assignment using hard thresholds.
4. Every step streams to the frontend over Server-Sent Events (SSE).

### Buckets

| Bucket | Rule |
|---|---|
| `healthy` | ≥5 usage events, doesn't match any other rule |
| `zombie` | <5 usage events |
| `silent_failure` | errors ≥20 AND errors > usage events |
| `hidden_gem` | ≥10 events, ≤10 users, events/users ≥3 |
| `unverified` | 0 events and no PostHog event name in description |

## Prerequisites

1. **Coral CLI** installed and authenticated with Linear, PostHog, Sentry added as sources.
2. **Node.js ≥18**
3. An **OpenAI API key** with GPT-4o access.

## Setup

```bash
# 1. Clone and enter the repo
git clone https://github.com/kanavsharma23/devlens.git
cd devlens

# 2. Install backend deps
cd backend && npm install

# 3. Create your .env (copy the example, fill in real values)
cp .env.example .env
# Edit .env with your keys

# 4. Install frontend deps
cd ../frontend && npm install
```

## Running locally

```bash
# Terminal 1 — backend
cd backend
node server.js
# → Listening on http://localhost:3000

# Terminal 2 — frontend
cd frontend
npm run dev
# → Open http://localhost:5173
```

Click **Run Analysis** to start. The left panel streams every SQL query and tool call live. Results appear on the right once classification is complete.

## Limitations / what needs live setup

- **The full agent pipeline cannot be verified without real credentials.** You need a running Coral instance with Linear, PostHog, and Sentry sources, plus a valid `OPENAI_API_KEY`.
- `POSTHOG_PROJECT_ID` and `SENTRY_PROJECT_ID` in `.env` must match the IDs in your actual data sources — the SQL filters use them verbatim.
- The `coral` binary must be on your `PATH`.

## Project structure

```
devlens/
├── backend/
│   ├── server.js          # Express + SSE server, agent loop, rule engine
│   ├── agent.js           # Standalone CLI agent (same logic, no SSE)
│   ├── analyze.js         # Earlier CLI version
│   ├── .env.example       # Template — copy to .env and fill in values
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── App.tsx
│   │   ├── types.ts       # SSE event + Feature types
│   │   └── components/
│   │       ├── RunButton.tsx
│   │       ├── LiveQueryPanel.tsx   # Streams every SSE event, SQL highlighted
│   │       ├── FeatureCard.tsx
│   │       └── BucketSection.tsx
│   └── vite.config.ts     # Proxies /analyze → localhost:3000
└── README.md
```
