import { readFileSync } from 'fs';

const envPath = '../backend/.env';
const envFile = readFileSync(envPath, 'utf8');
envFile.split('\n').forEach(line => {
  const match = line.match(/^([A-Z_]+)=(.+)$/);
  if (match) process.env[match[1]] = match[2];
});

const POSTHOG_HOST = 'https://us.i.posthog.com';
const PROJECT_API_KEY = process.env.POSTHOG_PROJECT_API_KEY;

if (!PROJECT_API_KEY || !PROJECT_API_KEY.startsWith('phc_')) {
  console.error('ERROR: POSTHOG_PROJECT_API_KEY missing.');
  process.exit(1);
}

console.log(`Using PostHog host: ${POSTHOG_HOST}`);

// Lower volumes but same story shape
const features = [
  { event: 'csv_export_completed',    totalEvents: 80, uniqueUsers: 40 },  // Healthy
  { event: 'slack_notification_sent', totalEvents: 60, uniqueUsers: 30 },  // Healthy
  { event: 'webhook_fired',           totalEvents: 50, uniqueUsers: 25 },  // Healthy
  { event: 'bulk_delete_executed',    totalEvents: 45, uniqueUsers: 30 },  // Silent Failure (many errors from Sentry)
  { event: 'keyboard_shortcut_used',  totalEvents: 40, uniqueUsers: 4, powerUsers: true }, // Hidden Gem
  { event: 'advanced_filter_applied', totalEvents: 3,  uniqueUsers: 2 },   // Zombie
  { event: 'dark_mode_toggled',       totalEvents: 2,  uniqueUsers: 1 },   // Zombie
];

function randomTimestamp(daysAgo = 30) {
  // Spread across the last 2 hours, all "fresh" to PostHog's live-events window
  return new Date(Date.now() - Math.random() * 2 * 3600 * 1000).toISOString();
}

// Send ONE event at a time. Slow, but reliable.
async function sendOne(event) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      const response = await fetch(`${POSTHOG_HOST}/capture/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: PROJECT_API_KEY,
          event: event.event,
          distinct_id: event.distinct_id,
          timestamp: event.timestamp,
          properties: { $lib: 'devlens-seed' }
        }),
        signal: controller.signal
      });
      clearTimeout(timeout);
      if (response.ok) return true;
      if (response.status === 429 || response.status >= 500) {
        await new Promise(r => setTimeout(r, 2000 * attempt));
        continue;
      }
      return false;
    } catch (err) {
      await new Promise(r => setTimeout(r, 2000 * attempt));
    }
  }
  return false;
}

async function seed() {
  let totalSent = 0;
  let totalFailed = 0;

  for (const f of features) {
    console.log(`\n${f.event}: sending ${f.totalEvents} events...`);
    let sent = 0, failed = 0;

    for (let i = 0; i < f.totalEvents; i++) {
      const userId = f.powerUsers
        ? `power_user_${i % f.uniqueUsers}`
        : `user_${Math.floor(Math.random() * 1000)}`;

      const ok = await sendOne({
        event: f.event,
        distinct_id: userId,
        timestamp: randomTimestamp(30)
      });

      if (ok) sent++; else failed++;
      
      // Progress every 20 events for big features
      if ((i + 1) % 20 === 0) console.log(`  ${i + 1}/${f.totalEvents}...`);
      
      // 150ms between requests = ~7 req/sec, well below PostHog's limit
      await new Promise(r => setTimeout(r, 150));
    }

    console.log(`  ✓ ${sent} sent, ${failed} failed`);
    totalSent += sent;
    totalFailed += failed;
  }

  console.log(`\n--- DONE ---`);
  console.log(`Sent: ${totalSent}, Failed: ${totalFailed}`);
  console.log(`Wait 60 seconds before querying PostHog.`);
}

seed();