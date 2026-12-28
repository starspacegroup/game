import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { awardFragment, TOTAL_FRAGMENTS } from '$lib/game/fragments';
import { syncPlayer } from '$lib/server/discordRoles';
import { loadFragments, saveFragments } from '$lib/server/fragmentStore';

/** POST /api/secrets/unlock — one piece of the puzzle for one finished game */
export const POST: RequestHandler = async ({ request, platform, locals }) => {
  if (!locals.user) {
    return json({ success: false, error: 'Authentication required' }, { status: 401 });
  }

  let sessionId: unknown;
  try {
    sessionId = ((await request.json()) as { sessionId?: unknown } | null)?.sessionId;
  } catch {
    return json({ success: false, error: 'Invalid JSON' }, { status: 400 });
  }
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 64) {
    return json({ success: false, error: 'sessionId required' }, { status: 400 });
  }

  const kv = platform?.env?.GAME_DATA;
  try {
    const before = await loadFragments(kv, locals.user.id);
    const { collection, fragment } = awardFragment(before, locals.user.id, sessionId, new Date());
    if (collection !== before) await saveFragments(kv, locals.user.id, collection);
    platform?.context?.waitUntil(syncPlayer(platform, locals.user.id, true));
    return json({
      success: true,
      alreadyComplete: !fragment,
      fragment,
      fragmentCount: Math.min(collection.fragments.length, TOTAL_FRAGMENTS),
      metaSolved: collection.metaSolved,
    });
  } catch {
    // The game asks again; the same game never earns a second piece.
    return json({ success: false, error: 'Storage unavailable' }, { status: 503 });
  }
};
