import type { RequestHandler } from './$types';
import { withTicket } from '$lib/server/forward';
import { sessionSecret } from '$lib/server/secret';

export const GET: RequestHandler = async ({ request, platform, url, locals }) => {
  // Check if this is a WebSocket upgrade request
  const upgradeHeader = request.headers.get('Upgrade');
  if (upgradeHeader !== 'websocket') {
    return new Response('Expected WebSocket upgrade', { status: 426 });
  }

  // Multiplayer needs a sign-in. The room takes the player's identity from this.
  if (!locals.user) {
    return new Response('Sign in to play multiplayer', { status: 401 });
  }

  if (!platform?.env?.GAME_ROOM) {
    return new Response('Server not configured for multiplayer', { status: 503 });
  }

  const roomId = url.searchParams.get('room') || 'default';
  const id = platform.env.GAME_ROOM.idFromName(roomId);
  const room = platform.env.GAME_ROOM.get(id);

  const { id: userId, username, avatar } = locals.user;
  const avatarUrl = !avatar ? undefined
    : avatar.startsWith('/') ? avatar
    : `https://cdn.discordapp.com/avatars/${userId}/${avatar}.png`;

  return room.fetch(await withTicket(request, { id: userId, username, avatarUrl, admin: false }, sessionSecret(platform)));
};
