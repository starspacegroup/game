/**
 * Game Worker — hosts the GameRoom Durable Object class.
 * Deployed as a standalone Worker so Cloudflare Pages can bind to it via script_name.
 *
 * In local dev, the Vite proxy forwards WebSocket upgrades here so the
 * browser can reach the Durable Objects without going through SvelteKit
 * (which can't relay WS upgrades in dev mode).
 */

// Re-export the Durable Object classes (wrangler bundles transitively)
export { GameRoom } from '../../src/lib/server/GameRoom';
export { GameLobby } from '../../src/lib/server/GameLobby';

interface Env {
  GAME_ROOM: DurableObjectNamespace;
  GAME_LOBBY: DurableObjectNamespace;
  /** Shared secret for /admin-ws. Unset = admin refused. */
  ADMIN_WS_TOKEN?: string;
}

export const ADMIN_WS_HEADER = 'X-Admin-WS-Token';

/** Constant-time string compare (hash both sides so length does not leak). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b))
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function isAdminAuthorized(request: Request, env: Env): Promise<boolean> {
  const expected = env.ADMIN_WS_TOKEN;
  if (!expected) return false;
  const got = request.headers.get(ADMIN_WS_HEADER);
  if (!got) return false;
  return safeEqual(got, expected);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    // Never let a caller self-assign admin via the query string; only the
    // authenticated /admin-ws branch below may set it.
    if (url.searchParams.has('admin')) {
      url.searchParams.delete('admin');
      request = new Request(url.toString(), request);
    }

    // Route /lobby WebSocket upgrades to the single GameLobby DO
    if (url.pathname === '/lobby') {
      const id = env.GAME_LOBBY.idFromName('global');
      const lobby = env.GAME_LOBBY.get(id);
      return lobby.fetch(request);
    }

    // Route /admin-ws to GameLobby with admin flag. Prod admin traffic goes
    // SvelteKit -> DO binding directly (superadmin check there); this path is
    // reached only via the dev Vite proxy, which injects the shared secret.
    if (url.pathname === '/admin-ws') {
      if (!(await isAdminAuthorized(request, env))) {
        return new Response('Unauthorized', { status: 403 });
      }
      const id = env.GAME_LOBBY.idFromName('global');
      const lobby = env.GAME_LOBBY.get(id);
      url.searchParams.set('admin', '1');
      return lobby.fetch(new Request(url.toString(), request));
    }

    // Route /ws WebSocket upgrades to the appropriate GameRoom DO
    if (url.pathname === '/ws') {
      const roomId = url.searchParams.get('room') || 'default';
      const id = env.GAME_ROOM.idFromName(roomId);
      const room = env.GAME_ROOM.get(id);
      return room.fetch(request);
    }

    // Route /status to the appropriate GameRoom DO
    if (url.pathname === '/status') {
      const roomId = url.searchParams.get('room') || 'default';
      const id = env.GAME_ROOM.idFromName(roomId);
      const room = env.GAME_ROOM.get(id);
      return room.fetch(new Request(new URL('/status', url.origin).toString()));
    }

    return new Response('game-worker is running. Use DO bindings to interact.', { status: 200 });
  }
};
