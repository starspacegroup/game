import type { RequestHandler } from './$types';
import { isSuperAdmin } from '$lib/server/admin';
import { withTicket } from '$lib/server/forward';
import { sessionSecret } from '$lib/server/secret';

export const GET: RequestHandler = async ({ request, platform, locals }) => {
  // Verify WebSocket upgrade
  if (request.headers.get('Upgrade') !== 'websocket') {
    return new Response('Expected WebSocket upgrade', { status: 426 });
  }

  // Auth: must be a superadmin
  if (!locals.user || !isSuperAdmin(locals)) {
    return new Response('Unauthorized', { status: 403 });
  }

  if (!platform?.env?.GAME_LOBBY) {
    return new Response('Lobby not available', { status: 503 });
  }

  // The lobby shows the admin view only for a signed admin ticket.
  const id = platform.env.GAME_LOBBY.idFromName('global');
  const lobby = platform.env.GAME_LOBBY.get(id);
  const { id: userId, username } = locals.user;

  return lobby.fetch(await withTicket(request, { id: userId, username, admin: true }, sessionSecret(platform)));
};
