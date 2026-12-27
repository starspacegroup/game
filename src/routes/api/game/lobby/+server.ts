import type { RequestHandler } from './$types';
import { withTicket } from '$lib/server/forward';

export const GET: RequestHandler = async ({ request, platform }) => {
  // Check if this is a WebSocket upgrade request
  const upgradeHeader = request.headers.get('Upgrade');
  if (upgradeHeader !== 'websocket') {
    return new Response('Expected WebSocket upgrade', { status: 426 });
  }

  if (!platform?.env?.GAME_LOBBY) {
    console.warn('GAME_LOBBY binding unavailable — is game-worker running? (cd game-worker && npx wrangler dev)');
    return new Response('Lobby not available — game-worker not running', { status: 503 });
  }

  // All lobby clients connect to the single GameLobby DO instance
  const id = platform.env.GAME_LOBBY.idFromName('global');
  const lobby = platform.env.GAME_LOBBY.get(id);

  // Forward the WebSocket upgrade to the Durable Object
  // No ticket: the public list only, whatever the query says.
  return lobby.fetch(await withTicket(request, null, undefined));
};
