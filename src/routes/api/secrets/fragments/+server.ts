import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { TOTAL_FRAGMENTS } from '$lib/game/fragments';
import { loadFragments } from '$lib/server/fragmentStore';

/** GET /api/secrets/fragments — the pieces this player has found */
export const GET: RequestHandler = async ({ platform, locals }) => {
  if (!locals.user) {
    return json({ success: false, error: 'Authentication required' }, { status: 401 });
  }

  try {
    const collection = await loadFragments(platform?.env?.GAME_DATA, locals.user.id);
    return json({
      success: true,
      fragments: collection.fragments,
      metaSolved: collection.metaSolved,
      metaSolvedAt: collection.metaSolvedAt ?? null,
      totalNeeded: TOTAL_FRAGMENTS,
      fragmentCount: collection.fragments.length,
    });
  } catch {
    return json({ success: false, error: 'Could not load your fragments. Try again.' }, { status: 503 });
  }
};
