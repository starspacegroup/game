import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncPlayer, syncTop, topMembers, TOP } from './discordRoles';
import { tickSpaceBot } from './spacebot';

const id = (n: number) => `20000000000000000${n}`;

/** KV and SpaceBot, both in memory. */
function world(token: string | undefined = 'token') {
	const data = new Map<string, string>();
	const holders: Record<string, Set<string>> = { player: new Set(), winner: new Set(), top: new Set() };
	const w = { data, holders, down: false, calls: [] as string[], inServer: (_: string) => true, ttl: 0 };
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		w.calls.push(new URL(url).pathname.split('/').pop()!);
		if (w.down) return new Response('no', { status: 502 });
		const { role, add, members } = JSON.parse(init.body as string);
		const users: string[] = add ?? members ?? [];
		const present = users.filter((u) => w.inServer(u));
		if (role) {
			if (members) holders[role.key].clear();
			present.forEach((u) => holders[role.key].add(u));
		}
		return Response.json({ not_members: users.filter((u) => !w.inServer(u)) });
	});
	const kv = {
		get: async (key: string) => data.get(key) ?? null,
		put: async (key: string, value: string, options?: { expirationTtl: number }) => {
			data.set(key, value);
			w.ttl = options?.expirationTtl ?? 0;
		}
	};
	return { ...w, w, platform: { env: { GAME_DATA: kv, SPACEBOT_TOKEN: token } } as unknown as App.Platform };
}
afterEach(() => vi.unstubAllGlobals());

const entry = (userId: string) => ({ userId, username: 'x', score: 1, wave: 1, date: '' });
const anyone = fc.oneof(fc.nat(9).map(id), fc.uuid().map((u) => `guest_${u}`), fc.constant('dev-user'));
const boards = fc.uniqueArray(anyone, { maxLength: 30 }).map((ids) => ids.map(entry));

describe('Discord roles', () => {
	it('gives the top 10 role to exactly the members in the first ten places', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await fc.assert(
			fc.asyncProperty(fc.array(fc.tuple(boards, fc.boolean()), { minLength: 1, maxLength: 8 }), async (steps) => {
				const { w, platform, holders } = world();
				for (const [board, down] of steps) {
					w.down = down;
					await syncTop(platform, board, 1);
					if (down) continue;
					const want = board.slice(0, TOP).map((e) => e.userId).filter((u) => /^\d+$/.test(u));
					expect(holders.top).toEqual(new Set(want));
					for (const u of want) expect(holders.player).toContain(u);
				}
			})
		);
	});

	it('never names a guest or a test sign-in', () => {
		fc.assert(fc.property(boards, (board) => topMembers(board).every((u) => /^\d{17,20}$/.test(u))));
	});

	it('asks SpaceBot only when the top 10 changed, or a day has passed', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { w, platform } = world();
		const board = [entry(id(1)), entry(id(2))];
		await syncTop(platform, board, 0);
		const first = w.calls.length;
		await syncTop(platform, [...board].reverse(), 1000);
		expect(w.calls.length).toBe(first);
		await syncTop(platform, board, 25 * 3_600_000);
		expect(w.calls.length).toBe(first * 2);
	});

	it('gives the player role for playing and the winner role only for a finished game', async () => {
		const { w, platform, holders, data } = world();
		await syncPlayer(platform, id(1));
		expect([holders.player.size, holders.winner.size]).toEqual([1, 0]);
		await syncPlayer(platform, id(1), true);
		expect(holders.winner).toEqual(new Set([id(1)]));

		// Winners from before: the new set, or all six solo waves.
		const pieces = (n: number) => JSON.stringify({ fragments: Array(n).fill({}), metaSolved: false });
		data.set(`user:${id(2)}:fragments`, pieces(1));
		data.set(`user:${id(3)}:fragments:solo`, pieces(6));
		data.set(`user:${id(4)}:fragments:solo`, pieces(5));
		for (const n of [2, 3, 4]) await syncPlayer(platform, id(n));
		expect(holders.winner).toEqual(new Set([id(1), id(2), id(3)]));

		const calls = w.calls.length;
		await syncPlayer(platform, id(1));
		expect(w.calls.length).toBe(calls);
	});

	it('asks again after a failure, and soon for someone who is not in the server yet', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { w, platform, holders } = world();
		w.down = true;
		await syncPlayer(platform, id(1), true);
		w.down = false;
		await syncPlayer(platform, id(1), true);
		expect(holders.winner).toContain(id(1));
		expect(w.ttl).toBe(7 * 86_400);
		w.inServer = () => false;
		await syncPlayer(platform, id(2));
		expect(w.ttl).toBe(3600);
	});

	it('sends nothing without a token, for guests, or from a build address', async () => {
		const off = world('');
		await syncPlayer(off.platform, id(1), true);
		await syncTop(off.platform, [entry(id(1))]);
		expect(off.w.calls).toEqual([]);
		const on = world();
		await syncPlayer(on.platform, 'guest_1', true);
		tickSpaceBot(on.platform, new URL('https://abc.game-1.pages.dev/'));
		expect(on.w.calls).toEqual([]);
	});

	it('sends manifest, heartbeat and top 10 from the site, once per two minutes', async () => {
		const { w, platform, data } = world();
		data.set('leaderboard:solo:top', JSON.stringify([entry(id(1))]));
		let work: Promise<unknown> = Promise.resolve();
		for (let i = 0; i < 3; i++) tickSpaceBot(platform, new URL('https://game.starspace.group/'), (p) => (work = p));
		await work;
		expect(w.calls).toEqual(['sync', 'heartbeat', 'roles', 'roles']);
	});
});
