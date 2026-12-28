import type { RequestHandler } from './$types';
import { syncPlayer } from '$lib/server/discordRoles';

/** POST /api/game/played — a signed-in player started a game. Gives their Discord roles. */
export const POST: RequestHandler = async ({ platform, locals }) => {
	if (!locals.user) return new Response(null, { status: 401 });
	platform?.context?.waitUntil(syncPlayer(platform, locals.user.id));
	return new Response(null, { status: 202 });
};
