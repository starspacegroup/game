import { describe, expect, it, vi } from 'vitest';
import { sealSession } from '$lib/server/access';
import { handle } from './hooks.server';

vi.mock('$lib/server/spacebot', () => ({ tickSpaceBot: () => {} }));

const SECRET = 'test-secret';
const session = (expiresAt: number) => ({
	id: '1',
	username: 'A',
	avatar: null,
	accessToken: 't',
	refreshToken: 't',
	expiresAt
});

async function get(cookie: string | undefined, type: string): Promise<string | null> {
	const event = {
		cookies: { get: () => cookie, set: () => {}, delete: () => {} },
		request: new Request('http://x/'),
		url: new URL('http://x/'),
		platform: { env: { SESSION_SECRET: SECRET } },
		locals: {}
	};
	const response = await handle({
		event: event as never,
		resolve: async () => new Response('', { headers: { 'content-type': type } })
	});
	return response.headers.get('cache-control');
}

describe('page caching', () => {
	it('marks every page private, signed in or not', async () => {
		const valid = await sealSession(session(Date.now() + 3_600_000), SECRET);
		for (const cookie of [undefined, 'bad', valid]) {
			expect(await get(cookie, 'text/html')).toBe('private, no-cache');
		}
	});

	it('leaves other responses alone', async () => {
		expect(await get(undefined, 'application/json')).toBeNull();
	});
});
