import { readFileSync } from 'fs';
import { randomUUID } from 'crypto';

const envFile = readFileSync('../backend/.env', 'utf8');
envFile.split('\n').forEach(line => {
  const match = line.match(/^([A-Z_]+)=(.+)$/);
  if (match) process.env[match[1]] = match[2];
});

const SENTRY_DSN = process.env.SENTRY_DSN;
if (!SENTRY_DSN || !SENTRY_DSN.startsWith('https://')) {
  console.error('ERROR: SENTRY_DSN missing or wrong format.');
  process.exit(1);
}

function parseDsn(dsn) {
  const url = new URL(dsn);
  return {
    publicKey: url.username,
    projectId: url.pathname.slice(1),
    host: url.host
  };
}

const { publicKey, projectId, host } = parseDsn(SENTRY_DSN);
const ingestUrl = `https://${host}/api/${projectId}/store/`;

console.log(`Sentry ingest: ${ingestUrl.replace(publicKey, '***')}`);

async function sendError(errorSpec, attempt = 1) {
  const body = {
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: new Date(Date.now() - Math.random() * 3600 * 1000).toISOString(),
    level: 'error',
    platform: 'javascript',
    message: { formatted: errorSpec.message },
    exception: {
      values: [{
        type: errorSpec.type,
        value: errorSpec.message,
        stacktrace: {
          frames: [{
            filename: errorSpec.file,
            lineno: errorSpec.line,
            function: errorSpec.fn,
            in_app: true
          }]
        }
      }]
    },
    user: { id: `user_${Math.floor(Math.random() * 400)}` },
    tags: { feature: errorSpec.tag }
  };

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const response = await fetch(ingestUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${publicKey}, sentry_client=devlens-seed/1.0`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (response.ok || response.status === 200) return true;
    if (attempt < 3 && response.status >= 500) {
      await new Promise(r => setTimeout(r, 1000 * attempt));
      return sendError(errorSpec, attempt + 1);
    }
    return false;
  } catch (err) {
    if (attempt < 3) {
      await new Promise(r => setTimeout(r, 1000 * attempt));
      return sendError(errorSpec, attempt + 1);
    }
    return false;
  }
}

// THE STORY:
// Bulk Delete: many errors → Silent Failure bucket
// Slack + Webhooks: a few minor errors each → still Healthy
// CSV Export: zero errors → Healthy
const errorBatches = [
  // BULK DELETE — the silent failure
  {
    tag: 'bulk-delete',
    type: 'TypeError',
    message: 'Cannot read property "id" of undefined',
    file: 'src/features/bulk-delete/handler.ts',
    line: 47,
    fn: 'handleBulkDelete',
    count: 100
  },
  {
    tag: 'bulk-delete',
    type: 'NetworkError',
    message: 'bulk delete request timed out after 30s',
    file: 'src/features/bulk-delete/api.ts',
    line: 23,
    fn: 'sendBulkDeleteRequest',
    count: 40
  },
  // SLACK — minor, healthy with low errors
  {
    tag: 'slack',
    type: 'ValidationError',
    message: 'invalid Slack webhook URL format',
    file: 'src/features/slack/sender.ts',
    line: 12,
    fn: 'validateWebhook',
    count: 5
  },
  // WEBHOOKS — minor
  {
    tag: 'webhooks',
    type: 'TimeoutError',
    message: 'webhook delivery delayed beyond retry window',
    file: 'src/features/webhooks/dispatcher.ts',
    line: 88,
    fn: 'dispatchWithRetry',
    count: 8
  }
];

async function seed() {
  let totalSent = 0;
  let totalFailed = 0;

  for (const batch of errorBatches) {
    console.log(`\n[${batch.tag}] ${batch.type}: sending ${batch.count} errors...`);
    let sent = 0, failed = 0;

    for (let i = 0; i < batch.count; i++) {
      const ok = await sendError(batch);
      if (ok) sent++; else failed++;
      if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${batch.count}...`);
      await new Promise(r => setTimeout(r, 120));
    }

    console.log(`  ✓ ${sent} sent, ${failed} failed`);
    totalSent += sent;
    totalFailed += failed;
  }

  console.log(`\n--- DONE ---`);
  console.log(`Sent: ${totalSent}, Failed: ${totalFailed}`);
  console.log(`Wait 30-60 seconds before querying Sentry.`);
}

seed();