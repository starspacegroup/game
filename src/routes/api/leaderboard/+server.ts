import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { LEADERBOARD_KEY, syncTop } from '$lib/server/discordRoles';

export interface LeaderboardEntry {
  userId: string;
  username: string;
  score: number;
  wave: number;
  date: string;
}

const MAX_ENTRIES = 100;
/** The browser makes these with crypto.randomUUID(); nothing longer is stored. */
const GUEST_ID = /^[0-9a-zA-Z-]{1,64}$/;

// In-memory fallback for local dev when KV is not available
let devLeaderboard: LeaderboardEntry[] = [];

// The same list for everyone, so a browser may reuse it for a short while. The
// death screen asks with `cache: 'no-store'` to see the score it just sent.
const CACHE = { 'cache-control': 'public, max-age=30, stale-while-revalidate=300' };

/** GET /api/leaderboard — public, no auth required */
export const GET: RequestHandler = async ({ platform, url }) => {
  const limitParam = url.searchParams.get('limit');
  const limit = limitParam ? Math.min(parseInt(limitParam, 10) || MAX_ENTRIES, MAX_ENTRIES) : MAX_ENTRIES;

  if (!platform?.env?.GAME_DATA) {
    // Dev fallback: use in-memory store
    return json({ entries: devLeaderboard.slice(0, limit) });
  }

  try {
    const raw = await platform.env.GAME_DATA.get(LEADERBOARD_KEY);
    const entries: LeaderboardEntry[] = raw ? JSON.parse(raw) : [];
    return json({ entries: entries.slice(0, limit) }, { headers: CACHE });
  } catch {
    return json({ entries: [] });
  }
};

/** Shared leaderboard upsert logic — works on any LeaderboardEntry[] */
function upsertEntry(entries: LeaderboardEntry[], userId: string, username: string, score: number, wave: number): { entries: LeaderboardEntry[]; rank: number; newHighScore: boolean; } {
  const newEntry: LeaderboardEntry = {
    userId,
    username,
    score: Math.round(score),
    wave: Math.max(1, Math.round(wave)),
    date: new Date().toISOString()
  };

  const existingIdx = entries.findIndex(e => e.userId === userId);
  if (existingIdx !== -1) {
    if (entries[existingIdx].score >= score) {
      return { entries, rank: existingIdx + 1, newHighScore: false };
    }
    entries.splice(existingIdx, 1);
  }

  let insertIdx = entries.findIndex(e => e.score < score);
  if (insertIdx === -1) insertIdx = entries.length;
  entries.splice(insertIdx, 0, newEntry);

  if (entries.length > MAX_ENTRIES) {
    entries.length = MAX_ENTRIES;
  }

  // Reaching here means the score is genuinely a personal best: a lower one
  // already returned above. (Was `existingIdx === -1 || true`, which reads like
  // a bug — the `|| true` makes the first operand dead — but evaluated to the
  // same thing.)
  return { entries, rank: insertIdx + 1, newHighScore: true };
}

/** POST /api/leaderboard — submit a solo high score (auth optional; guests use provided ID) */
export const POST: RequestHandler = async ({ request, platform, locals }) => {
  let body: { score?: number; wave?: number; guestId?: string; };
  try {
    body = await request.json();
  } catch {
    return json({ success: false, error: 'Invalid JSON' }, { status: 400 });
  }

  const score = body.score;
  const wave = body.wave ?? 1;

  if (typeof score !== 'number' || score <= 0 || !Number.isFinite(score)) {
    return json({ success: false, error: 'Invalid score' }, { status: 400 });
  }

  // Determine user identity: prefer authenticated user, fall back to guest
  let userId: string;
  let username: string;
  if (locals.user) {
    userId = locals.user.id;
    username = locals.user.username;
  } else if (typeof body.guestId === 'string' && GUEST_ID.test(body.guestId)) {
    userId = `guest_${body.guestId}`;
    // Guests are all "Guest": a name of their choosing could pose as a player.
    username = 'Guest';
  } else {
    return json({ success: false, error: 'Authentication or guest ID required' }, { status: 401 });
  }

  // Cap score to prevent absurd values
  if (score > 10_000_000) {
    return json({ success: false, error: 'Score too high' }, { status: 400 });
  }

  // Dev fallback: use in-memory store when KV is not available
  if (!platform?.env?.GAME_DATA) {
    const result = upsertEntry(devLeaderboard, userId, username, score, wave);
    devLeaderboard = result.entries;
    return json({ success: true, newHighScore: result.newHighScore, rank: result.rank });
  }

  try {
    const raw = await platform.env.GAME_DATA.get(LEADERBOARD_KEY);
    const entries: LeaderboardEntry[] = raw ? JSON.parse(raw) : [];

    const result = upsertEntry(entries, userId, username, score, wave);

    await platform.env.GAME_DATA.put(LEADERBOARD_KEY, JSON.stringify(result.entries));
    platform.context?.waitUntil(syncTop(platform, result.entries));

    return json({
      success: true,
      newHighScore: result.newHighScore,
      rank: result.rank
    });
  } catch (err) {
    console.error('Leaderboard write error:', err);
    return json({ success: false, error: 'Internal error' }, { status: 500 });
  }
};
