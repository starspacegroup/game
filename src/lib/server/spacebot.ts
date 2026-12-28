/**
 * SpaceBot integration client.
 *
 * Handles syncing the command manifest and sending periodic heartbeats
 * to SpaceBot so it knows *Space Game is online.
 *
 * On Cloudflare Pages (serverless) there is no persistent process, so
 * sync/heartbeat are piggybacked on incoming requests via module-level
 * state that persists for the lifetime of the Workers isolate.
 */

import { syncTop } from '$lib/server/discordRoles';

const DEFAULT_SPACEBOT_URL = 'https://spacebot.starspace.group';

export const INTEGRATION_SLUG = 'starspace-game';
export const INTEGRATION_VERSION = '0.1.0';

const HEARTBEAT_INTERVAL_MS = 2 * 60 * 1000; // 2 minutes

/** Timestamp of isolate start — used to compute uptime. */
const startedAt = Date.now();

/** When this isolate last spoke to SpaceBot. */
let lastTickAt = 0;

/** Whether we've synced the manifest in this isolate lifetime. */
let hasSynced = false;

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

/**
 * Build the integration manifest using the current request origin so
 * webhook URLs match the deployment (prod vs preview vs localhost).
 */
export function getManifest(origin: string) {
  return {
    name: '*Space Game',
    slug: INTEGRATION_SLUG,
    version: INTEGRATION_VERSION,
    description:
      'Explore a spherical world, battle asteroids, and solve puzzles in *Space Game',
    author: 'StarSpace Group',
    author_url: 'https://starspace.group',
    icon: '🚀',
    category: 'gaming',
    homepage: origin,
    health_endpoint: `${origin}/api/spacebot/health`,

    commands: [
      {
        name: 'game',
        description: 'Game commands for *Space',
        type: 1,
        options: [
          {
            name: 'stats',
            description: 'View player stats and high scores',
            type: 1,
            options: [
              {
                name: 'player',
                description: 'Player to look up (defaults to yourself)',
                type: 6,
                required: false
              }
            ]
          },
          {
            name: 'leaderboard',
            description: 'View the top players leaderboard',
            type: 1
          },
          {
            name: 'play',
            description: 'Get a link to play *Space Game',
            type: 1
          }
        ]
      }
    ],

    webhooks: {
      on_enable: `${origin}/api/spacebot/on-enable`,
      on_disable: `${origin}/api/spacebot/on-disable`,
      command_handler: `${origin}/api/spacebot/command`
    }
  };
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

/**
 * POST to SpaceBot's integration API. Throws unless SpaceBot accepted it.
 *
 * The token is a Pages secret and not a setting in KV: old Pages builds can
 * still write that KV, and a changed address there would receive the token.
 */
export async function spaceBot(platform: App.Platform | undefined, path: string, body: unknown): Promise<Response> {
  const env = platform?.env;
  if (!env?.SPACEBOT_TOKEN) throw new Error('SPACEBOT_TOKEN is not set');
  const res = await fetch(`${env.SPACEBOT_URL || DEFAULT_SPACEBOT_URL}/api/v1/integrations/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.SPACEBOT_TOKEN}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000)
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res;
}

/**
 * Sync the integration manifest with SpaceBot.
 * Only runs once per isolate lifetime (retries on failure).
 */
async function syncManifest(platform: App.Platform, origin: string): Promise<void> {
  if (hasSynced) return;
  hasSynced = true;
  try {
    const res = await spaceBot(platform, 'sync', getManifest(origin));
    const data = (await res.json()) as { guilds_synced?: number; };
    console.log(`[SpaceBot] Manifest synced — ${data.guilds_synced ?? 0} guild(s)`);
  } catch (err) {
    console.error('[SpaceBot] Manifest sync:', err);
    hasSynced = false; // retry on the next heartbeat
  }
}

// ---------------------------------------------------------------------------
// Hook integration
// ---------------------------------------------------------------------------

/**
 * Called from `hooks.server.ts` on every incoming request. Every 2 minutes per
 * isolate it sends the manifest (once), a heartbeat and the top 10, behind the
 * request. Does nothing without a token.
 */
export function tickSpaceBot(
  platform: App.Platform | undefined,
  url: URL,
  waitUntil?: (promise: Promise<unknown>) => void
): void {
  // A pages.dev address is one build, maybe an old one. Only the site speaks for the game.
  if (!platform?.env?.SPACEBOT_TOKEN || url.hostname.endsWith('.pages.dev')) return;
  const now = Date.now();
  if (now - lastTickAt < HEARTBEAT_INTERVAL_MS) return;
  lastTickAt = now;

  const work = (async () => {
    await syncManifest(platform, url.origin);
    const uptime = Math.floor((now - startedAt) / 1000);
    await spaceBot(platform, 'heartbeat', { version: INTEGRATION_VERSION, uptime }).catch((err) =>
      console.error('[SpaceBot] Heartbeat:', err)
    );
    await syncTop(platform);
  })();
  waitUntil?.(work);
}
