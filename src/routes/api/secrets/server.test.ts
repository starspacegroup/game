import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generateFragment, generateMetaRevelation, TOTAL_FRAGMENTS, type FragmentCollection } from '$lib/game/fragments';
import { POST } from './unlock/+server';
import { GET } from './fragments/+server';

const store = (initial: Record<string, FragmentCollection> = {}) => {
	const data = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
	const kv = {
		down: false,
		data,
		get: async (key: string) => {
			if (kv.down) throw new Error('KV is down');
			return data.get(key) ?? null;
		},
		put: async (key: string, value: string) => void data.set(key, value)
	};
	return kv;
};
type Store = ReturnType<typeof store>;
type Reply = { fragment: { id: string; index: number } | null; fragmentCount: number; metaSolved: boolean };

const event = (kv: Store, user: string | null, body?: unknown) =>
	({
		request: new Request('http://x/', { method: 'POST', body: JSON.stringify(body) }),
		platform: { env: { GAME_DATA: kv } },
		locals: { user: user && { id: user } }
	}) as never;
const finish = async (kv: Store, user: string, sessionId: string) =>
	(await (await POST(event(kv, user, { sessionId }))).json()) as Reply;
const owned = async (kv: Store, user: string) =>
	(await (await GET({ platform: { env: { GAME_DATA: kv } }, locals: { user: { id: user } } } as never)).json()) as {
		fragments: { index: number }[];
		metaSolved: boolean;
	};
const set = (indexes: number[], tag: string): FragmentCollection => ({
	fragments: indexes.map((i) => generateFragment(tag, i, `${tag}-${i}`, '2026-01-01T00:00:00.000Z')),
	metaSolved: indexes.length === TOTAL_FRAGMENTS
});
const indexes = fc.uniqueArray(fc.nat(TOTAL_FRAGMENTS - 1));

describe('one piece for one finished game', () => {
	it('gives one new piece per game, however often a game is claimed', async () => {
		await fc.assert(
			fc.asyncProperty(fc.array(fc.nat(20), { maxLength: 50 }), async (games) => {
				const kv = store();
				const given = new Map<number, string | undefined>();
				for (const game of games) {
					const { fragment, fragmentCount, metaSolved } = await finish(kv, 'a', `game-${game}`);
					if (given.has(game)) expect(fragment?.id).toBe(given.get(game));
					else given.set(game, fragment?.id);
					const expected = Math.min(given.size, TOTAL_FRAGMENTS);
					expect(fragmentCount).toBe(expected);
					expect(metaSolved).toBe(expected === TOTAL_FRAGMENTS);
				}
				const pieces = (await owned(kv, 'a')).fragments.map((f) => f.index);
				expect(new Set(pieces).size).toBe(pieces.length);
				expect((await owned(kv, 'b')).fragments).toEqual([]);
			}),
			{ numRuns: 60 }
		);
	});

	it('keeps every piece from the old solo and multiplayer sets, and leaves those sets alone', async () => {
		await fc.assert(
			fc.asyncProperty(indexes, indexes, async (solo, multi) => {
				const kv = store({ 'user:a:fragments:solo': set(solo, 's'), 'user:a:fragments:multi': set(multi, 'm') });
				const before = new Map(kv.data);
				const both = new Set([...solo, ...multi]);
				expect(new Set((await owned(kv, 'a')).fragments.map((f) => f.index))).toEqual(both);
				const { fragment, fragmentCount } = await finish(kv, 'a', 'new');
				expect(fragment === null).toBe(both.size === TOTAL_FRAGMENTS);
				if (fragment) expect(both.has(fragment.index)).toBe(false);
				expect(fragmentCount).toBe(Math.min(both.size + 1, TOTAL_FRAGMENTS));
				for (const [key, value] of before) expect(kv.data.get(key)).toBe(value);
			}),
			{ numRuns: 60 }
		);
	});

	it('reads a set from when there were twelve pieces', async () => {
		await fc.assert(
			fc.asyncProperty(fc.integer({ min: 0, max: 12 }), fc.string(), async (had, seed) => {
				const old = Array.from({ length: had }, (_, index) => ({
					...generateFragment(seed, Math.min(index, TOTAL_FRAGMENTS - 1), `old-${index}`, `2026-01-${10 + index}T00:00:00.000Z`),
					index,
					loreText: 'Twelve fragments'
				}));
				const kv = store({ 'user:a:fragments': { fragments: old, metaSolved: had === 12 } });
				const now = await owned(kv, 'a');
				const kept = Math.min(had, TOTAL_FRAGMENTS);
				expect(now.fragments.map((f) => f.index)).toEqual(old.slice(0, kept).map((f) => f.index));
				expect(now.metaSolved).toBe(had >= TOTAL_FRAGMENTS);
				expect(JSON.stringify(now)).not.toMatch(/twelve/i);
				const next = await finish(kv, 'a', 'new');
				expect(next.fragment?.index).toBe(had < TOTAL_FRAGMENTS ? had : undefined);
			}),
			{ numRuns: 60 }
		);
	});

	it('never says there are twelve', () => {
		fc.assert(
			fc.property(fc.string(), (seed) => {
				const all = Array.from({ length: TOTAL_FRAGMENTS }, (_, i) => generateFragment(seed, i, 'g'));
				const words = [...all.map((f) => `${f.title} ${f.loreText}`), generateMetaRevelation(all)].join(' ');
				expect(words).not.toMatch(/twelve|\b12\b/i);
			}),
			{ numRuns: 300 }
		);
	});

	it('never overwrites a collection it could not read', async () => {
		const kv = store();
		await finish(kv, 'a', 'one');
		const before = new Map(kv.data);
		kv.down = true;
		expect((await POST(event(kv, 'a', { sessionId: 'two' }))).status).toBe(503);
		expect(kv.data).toEqual(before);
	});

	it('refuses guests and claims without a game', async () => {
		const kv = store();
		expect((await POST(event(kv, null, { sessionId: 'x' }))).status).toBe(401);
		for (const body of [{}, null, { sessionId: '' }, { sessionId: 5 }, { sessionId: 'x'.repeat(65) }]) {
			expect((await POST(event(kv, 'a', body))).status).toBe(400);
		}
		expect(kv.data.size).toBe(0);
	});
});
