// Server hooks for SvelteKit
// Note: GameRoom Durable Object is exported from worker.ts for Cloudflare Workers

import type { Handle } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET } from '$env/static/private';
import { tickSpaceBot } from '$lib/server/spacebot';
import { openSession, sealSession, SESSION_MS } from '$lib/server/access';
import { sessionSecret } from '$lib/server/secret';

interface SessionData {
  id: string;
  username: string;
  avatar: string | null;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Virtual session minted by /api/auth/dev-login — never touches Discord. */
  dev?: boolean;
  /** Dev sessions only: grants the super-admin gate. See $lib/server/admin. */
  superAdmin?: boolean;
}

interface RefreshResult {
  session: SessionData | null;
  /** true = refresh token is permanently invalid (revoked/expired), false = transient error */
  permanent: boolean;
}

async function refreshDiscordToken(refreshToken: string): Promise<RefreshResult> {
  try {
    const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: 'refresh_token',
        refresh_token: refreshToken
      })
    });

    if (!tokenResponse.ok) {
      // 400/401 = refresh token is invalid/revoked — permanent failure
      // 5xx or anything else = transient, keep session for retry
      return { session: null, permanent: tokenResponse.status < 500 };
    }

    const tokenData = await tokenResponse.json() as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };

    // Get updated user info
    const userResponse = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });

    if (!userResponse.ok) {
      return { session: null, permanent: false };
    }

    const userData = await userResponse.json() as {
      id: string;
      username: string;
      avatar: string | null;
    };

    return {
      session: {
        id: userData.id,
        username: userData.username,
        avatar: userData.avatar,
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        expiresAt: Date.now() + tokenData.expires_in * 1000
      },
      permanent: false
    };
  } catch {
    // Network error — transient, keep session for retry
    return { session: null, permanent: false };
  }
}

/** Pages carry the signed-in name, so no shared cache may keep them. */
export const handle: Handle = async (input) => {
  const response = await respond(input);
  if (response.headers.get('content-type')?.startsWith('text/html')) {
    response.headers.set('cache-control', 'private, no-cache');
  }
  return response;
};

const respond: Handle = async ({ event, resolve }) => {
  const sessionCookie = event.cookies.get('session');

  // A socket upgrade answers with the object's own response, whose headers cannot
  // change. Do not touch or refresh the cookie there; the next page request does.
  const isUpgrade = event.request.headers.get('Upgrade')?.toLowerCase() === 'websocket';

  if (sessionCookie) {
    try {
      const secret = sessionSecret(event.platform);
      // Signed by us, not expired, and no dev session outside dev — or nothing.
      const opened = await openSession<SessionData>(sessionCookie, secret, dev);
      if (!opened || !secret) {
        // Without a secret keep the cookie: the fault is ours, not the player's.
        if (secret && !isUpgrade) event.cookies.delete('session', { path: '/' });
        return resolve(event);
      }
      let session: SessionData = opened;

      if (session.dev) {
        // Virtual session from /api/auth/dev-login. There is no Discord behind
        // it, so skip the refresh path — a fake refresh token would 400 and
        // nuke the cookie.
        event.locals.devSuperAdmin = session.superAdmin === true;
      } else if (!isUpgrade && session.expiresAt < Date.now() + 5 * 60 * 1000) {
        // Refresh token if expired (with 5 min buffer)
        const result = await refreshDiscordToken(session.refreshToken);
        if (result.session) {
          session = result.session;
          event.cookies.set('session', await sealSession(session, secret), {
            path: '/',
            httpOnly: true,
            secure: event.url.protocol === 'https:',
            sameSite: 'lax',
            maxAge: SESSION_MS / 1000
          });
        } else if (result.permanent) {
          // Refresh token is permanently invalid — clear session
          event.cookies.delete('session', { path: '/' });
          return resolve(event);
        }
        // Transient failure: keep cookie intact, still set locals.user
        // so the user stays logged in. Token will be retried next request.
      }

      event.locals.user = {
        id: session.id,
        username: session.username,
        avatar: session.avatar
      };
    } catch {
      if (!isUpgrade) event.cookies.delete('session', { path: '/' });
    }
  }

  // SpaceBot integration: sync manifest (once) and heartbeat (every 2 min)
  const waitUntil = event.platform?.context?.waitUntil?.bind(event.platform.context);
  tickSpaceBot(event.platform, event.url.origin, waitUntil);

  return resolve(event);
};
