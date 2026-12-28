import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { loadFragments } from '$lib/server/fragmentStore';

/** GET /api/secrets/fragment/[id] — get a specific fragment by ID */
export const GET: RequestHandler = async ({ params, platform, locals }) => {
  if (!locals.user) {
    return json({ success: false, error: 'Authentication required' }, { status: 401 });
  }

  try {
    const collection = await loadFragments(platform?.env?.GAME_DATA, locals.user.id);
    const fragment = collection.fragments.find((f) => f.id === params.id);
    if (fragment) return json({ success: true, fragment, metaSolved: collection.metaSolved });
  } catch {
    return json({ success: false, error: 'Could not load this fragment. Try again.' }, { status: 503 });
  }

  return json(
    { success: false, error: 'This secret belongs to another explorer' },
    { status: 403 },
  );
};
