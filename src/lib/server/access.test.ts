import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canManageRoom, internalRequest, isInternal, openSession, openTicket, sealSession, sealTicket, SESSION_MS, TICKET_MS, TICKET_HEADER } from './access';
import { withTicket } from './forward';
import { signToken } from './signed';

const id = fc.string({ minLength: 1, maxLength: 40 });
const secret = fc.string({ minLength: 8, maxLength: 64 });
const now = fc.integer({ min: 1_700_000_000_000, max: 2_000_000_000_000 });

describe('sessions', () => {
	it('round-trip with the right secret until they expire', async () => {
		await fc.assert(fc.asyncProperty(id, secret, now, async (user, key, at) => {
			const cookie = await sealSession({ id: user }, key, at);
			expect((await openSession<{ id: string }>(cookie, key, false, at + SESSION_MS - 1))?.id).toBe(user);
			expect(await openSession(cookie, key, false, at + SESSION_MS)).toBeNull();
		}));
	});

	it('are refused with another secret, no secret, or any changed character', async () => {
		await fc.assert(fc.asyncProperty(id, secret, secret, fc.nat(), async (user, key, other, pos) => {
			fc.pre(key !== other);
			const cookie = await sealSession({ id: user }, key);
			expect(await openSession(cookie, other, false)).toBeNull();
			expect(await openSession(cookie, undefined, false)).toBeNull();
			// Change the first part (every character there carries bits).
			const i = pos % cookie.indexOf('.');
			const changed = cookie.slice(0, i) + (cookie[i] === 'A' ? 'B' : 'A') + cookie.slice(i + 1);
			expect(await openSession(changed, key, false)).toBeNull();
		}));
	});

	it('refuse the old unsigned JSON cookie, and any other text', async () => {
		const forged = JSON.stringify({ id: '1', username: 'x', expiresAt: Date.now() * 2, sessionExp: Date.now() * 2 });
		expect(await openSession(forged, 'k'.repeat(32), false)).toBeNull();
		await fc.assert(fc.asyncProperty(fc.string(), async (text) => {
			expect(await openSession(text, 'k'.repeat(32), false)).toBeNull();
		}));
	});

	it('refuse a dev session outside dev', async () => {
		const cookie = await sealSession({ id: 'a', dev: true }, 'key-12345678');
		expect(await openSession(cookie, 'key-12345678', false)).toBeNull();
		expect(await openSession(cookie, 'key-12345678', true)).not.toBeNull();
	});
});

describe('tickets', () => {
	it('open only while fresh', async () => {
		const at = 1_800_000_000_000;
		const t = await sealTicket({ id: 'u', username: 'U', admin: false }, 'key-12345678', at);
		expect((await openTicket(t, 'key-12345678', at + TICKET_MS - 1))?.id).toBe('u');
		expect(await openTicket(t, 'key-12345678', at + TICKET_MS)).toBeNull();
	});

	it('a session cookie is not a ticket', async () => {
		const cookie = await signToken('session', { id: 'u', admin: true, exp: Date.now() + 1000 }, 'key-12345678');
		expect(await openTicket(cookie, 'key-12345678')).toBeNull();
	});

	it('the forwarder drops a client ticket and the admin query', async () => {
		const sent = new Request('https://x/api/game/lobby?admin=1&room=r', { headers: { [TICKET_HEADER]: 'forged', Upgrade: 'websocket' } });
		const out = await withTicket(sent, null, 'key-12345678');
		expect(out.headers.get(TICKET_HEADER)).toBeNull();
		expect(out.headers.get('Upgrade')).toBe('websocket');
		expect(new URL(out.url).search).toBe('?room=r');
	});
});

describe('canManageRoom', () => {
	it('is true only for the signed-in creator or an admin', () => {
		const who = fc.option(fc.string(), { nil: undefined });
		fc.assert(fc.property(who, who, fc.boolean(), (user, creator, admin) => {
			expect(canManageRoom(user, creator, admin)).toBe(admin || (!!user && user === creator));
		}));
		fc.assert(fc.property(id, (u) => { expect(canManageRoom(u, u, false)).toBe(true); }));
	});
});

describe('internal calls', () => {
	it('open only for the signed path, while fresh, with the right secret', async () => {
		const at = 1_800_000_000_000;
		const req = await internalRequest('/terminate', 'key-12345678', undefined, at);
		expect(await isInternal(req, 'key-12345678', at + 1)).toBe(true);
		expect(await isInternal(req, 'other-secret', at + 1)).toBe(false);
		expect(await isInternal(req, 'key-12345678', at + TICKET_MS)).toBe(false);
		const moved = new Request('https://internal/configure', { method: 'POST', headers: req.headers });
		expect(await isInternal(moved, 'key-12345678', at + 1)).toBe(false);
		expect(await isInternal(new Request('https://internal/terminate', { method: 'POST' }), 'key-12345678')).toBe(false);
	});
});
