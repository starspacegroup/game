import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { GET, POST } from './+server';

type Event = Parameters<typeof POST>[0];

const post = async (body: unknown) =>
	POST({
		request: new Request('http://x/api/leaderboard', { method: 'POST', body: JSON.stringify(body) }),
		platform: undefined,
		locals: {}
	} as unknown as Event);

const list = async () => {
	const response = await GET({ platform: undefined, url: new URL('http://x/api/leaderboard') } as never);
	return ((await response.json()) as { entries: { userId: string; username: string }[] }).entries;
};

describe('guest scores', () => {
	it('are always listed as Guest, under a guest id, whatever the browser sends', async () => {
		await fc.assert(
			fc.asyncProperty(fc.uuid(), fc.string(), fc.integer({ min: 1, max: 1000 }), async (guestId, guestName, score) => {
				await post({ score, guestId, guestName });
				for (const entry of await list()) {
					expect(entry.username).toBe('Guest');
					expect(entry.userId.startsWith('guest_')).toBe(true);
				}
			})
		);
	});

	it('are refused with a guest id that is missing, too long or oddly shaped', async () => {
		for (const guestId of [undefined, '', 'a'.repeat(65), '<script>', 42]) {
			expect((await post({ score: 5, guestId })).status).toBe(401);
		}
	});
});
