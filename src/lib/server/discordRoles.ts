import { hasFinishedAGame } from '$lib/server/fragmentStore';
import { spaceBot } from '$lib/server/spacebot';
import type { LeaderboardEntry } from '../../routes/api/leaderboard/+server';

// Roles in the Discord server, given through SpaceBot. SpaceBot makes them on
// first use and finds them by key, so admins may rename or recolour them.
export const ROLES = {
	player: { key: 'player', name: '*Space Game Player', color: 0x4488ff },
	winner: { key: 'winner', name: '*Space Game Winner', color: 0x00ff88 },
	top: { key: 'top', name: '*Space Game Top 10', color: 0xffd700 }
};
export const TOP = 10;
export const LEADERBOARD_KEY = 'leaderboard:solo:top';

const HOUR = 3600;
const DAY = 24 * HOUR;
const SENT_TOP = 'discord-roles:top';
const sentKey = (userId: string) => `discord-roles:user:${userId}`;

type Platform = App.Platform | undefined;
type Role = (typeof ROLES)[keyof typeof ROLES];

/** Discord members in the first ten places. Guests and test sign-ins hold a place but have no role. */
export function topMembers(entries: Pick<LeaderboardEntry, 'userId'>[]): string[] {
	return entries.slice(0, TOP).map((e) => e.userId).filter(isMember);
}
const isMember = (userId: string) => /^\d{17,20}$/.test(userId);

/** Asks SpaceBot for the change. True when every one of these people is in the server and has the role. */
async function send(platform: Platform, role: Role, people: { add: string[] } | { members: string[] }): Promise<boolean> {
	const reply = await spaceBot(platform, 'roles', { role, ...people });
	return ((await reply.json()) as { not_members: string[] }).not_members.length === 0;
}

/**
 * Give a player the roles they have earned. It is remembered for a week, so a
 * week later a role that somebody lost comes back. A failure is not remembered:
 * the next game asks again. Someone outside the server is tried again in an hour.
 */
export async function syncPlayer(platform: Platform, userId: string, won = false): Promise<void> {
	const kv = platform?.env?.GAME_DATA;
	if (!kv || !platform?.env.SPACEBOT_TOKEN || !isMember(userId)) return;
	try {
		const earned: Role[] = [ROLES.player];
		if (won || (await hasFinishedAGame(kv, userId))) earned.push(ROLES.winner);
		const sent = JSON.parse((await kv.get(sentKey(userId))) ?? '[]') as string[];
		if (earned.every((role) => sent.includes(role.key))) return;

		let inServer = true;
		for (const role of earned) inServer = (await send(platform, role, { add: [userId] })) && inServer;
		await kv.put(sentKey(userId), JSON.stringify(earned.map((role) => role.key)), {
			expirationTtl: inServer ? 7 * DAY : HOUR
		});
	} catch (err) {
		console.error('[SpaceBot] Player roles:', err);
	}
}

/**
 * Make the top 10 role match the board: when the names change, and once a day.
 * Everyone on it has played, so they get the player role as well.
 */
export async function syncTop(platform: Platform, entries?: LeaderboardEntry[], now = Date.now()): Promise<void> {
	const kv = platform?.env?.GAME_DATA;
	if (!kv || !platform?.env.SPACEBOT_TOKEN) return;
	try {
		const board = entries ?? (JSON.parse((await kv.get(LEADERBOARD_KEY)) ?? '[]') as LeaderboardEntry[]);
		const members = topMembers(board);
		const names = [...members].sort().join();
		const sent = JSON.parse((await kv.get(SENT_TOP)) ?? 'null') as { names: string; at: number } | null;
		if (sent?.names === names && now - sent.at < DAY * 1000) return;

		await send(platform, ROLES.top, { members });
		if (members.length) await send(platform, ROLES.player, { add: members });
		await kv.put(SENT_TOP, JSON.stringify({ names, at: now }));
	} catch (err) {
		console.error('[SpaceBot] Top 10 role:', err);
	}
}
