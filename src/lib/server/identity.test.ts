import { describe, expect, it, vi } from 'vitest';
import { GameRoom } from './GameRoom';
import { GameLobby } from './GameLobby';
import { TICKET_HEADER, sealTicket, type Ticket } from './access';

const KEY = 'test-secret-123456';

function mockState() {
	const storage = {
		get: vi.fn(async () => undefined), put: vi.fn(async () => {}), deleteAll: vi.fn(async () => {}),
		getAlarm: vi.fn(async () => 1), setAlarm: vi.fn(async () => {}), deleteAlarm: vi.fn(async () => {})
	};
	let ready = Promise.resolve();
	const state = {
		storage, getWebSockets: vi.fn(() => []), acceptWebSocket: vi.fn(),
		blockConcurrencyWhile: vi.fn((cb: () => Promise<void>) => { ready = cb(); })
	};
	return { state: state as unknown as DurableObjectState, accept: state.acceptWebSocket, ready: () => ready };
}

function socket(auth?: Omit<Ticket, 'exp'>) {
	let attachment: unknown = auth ? { auth: { ...auth, exp: 0 } } : null;
	const sent: string[] = [];
	return {
		sent,
		ws: {
			send: (m: string) => sent.push(m), close: vi.fn(),
			serializeAttachment: (v: unknown) => { attachment = v; },
			deserializeAttachment: () => attachment
		} as unknown as WebSocket
	};
}

const upgrade = (ticket?: string) =>
	new Request('https://x/api/game/ws?room=r', { headers: ticket ? { Upgrade: 'websocket', [TICKET_HEADER]: ticket } : { Upgrade: 'websocket' } });

describe('GameRoom identity', () => {
	it('refuses a socket with no ticket, a forged one, or another secret', async () => {
		const mock = mockState();
		const room = new GameRoom(mock.state, { SESSION_SECRET: KEY });
		await mock.ready();
		const other = await sealTicket({ id: 'a', username: 'A', admin: false }, 'some-other-secret');
		for (const t of [undefined, 'forged.ticket', other]) {
			expect((await room.fetch(upgrade(t))).status).toBe(401);
		}
		expect(mock.accept).not.toHaveBeenCalled();
	});

	it('takes the player from the ticket, not from the join message', async () => {
		const mock = mockState();
		const room = new GameRoom(mock.state, { SESSION_SECRET: KEY });
		await mock.ready();
		const victim = socket({ id: 'host', username: 'Host', admin: false });
		const attacker = socket({ id: 'mallory', username: 'Mallory', admin: false });
		await room.webSocketMessage(victim.ws, JSON.stringify({ type: 'join', id: 'host', username: 'Host' }));
		await room.webSocketMessage(attacker.ws, JSON.stringify({ type: 'join', id: 'host', username: 'Host' }));
		expect(victim.ws.close).not.toHaveBeenCalled();
		expect((attacker.ws.deserializeAttachment() as { id: string }).id).toBe('mallory');
	});

	it('ignores a join from a socket with no identity', async () => {
		const mock = mockState();
		const room = new GameRoom(mock.state, { SESSION_SECRET: KEY });
		await mock.ready();
		const anon = socket();
		await room.webSocketMessage(anon.ws, JSON.stringify({ type: 'join', id: 'host', username: 'Host' }));
		expect(anon.sent).toEqual([]);
	});
});

describe('GameLobby admin view', () => {
	async function tagFor(url: string, ticket?: string): Promise<string[]> {
		const mock = mockState();
		const lobby = new GameLobby(mock.state, { SESSION_SECRET: KEY });
		await mock.ready();
		(mock.state as unknown as { getTags: unknown }).getTags = () => [];
		vi.stubGlobal('WebSocketPair', class { 0 = socket().ws; 1 = socket().ws; });
		const RealResponse = Response;
		vi.stubGlobal('Response', class extends RealResponse {
			constructor(body: BodyInit | null, init?: ResponseInit) { super(body, { ...init, status: 200 }); }
		});
		try {
			await lobby.fetch(new Request(url, { headers: ticket ? { Upgrade: 'websocket', [TICKET_HEADER]: ticket } : { Upgrade: 'websocket' } }));
		} finally {
			vi.unstubAllGlobals();
		}
		return mock.accept.mock.calls[0][1] as string[];
	}

	it('needs an admin ticket; the query string does nothing', async () => {
		const player = await sealTicket({ id: 'p', username: 'P', admin: false }, KEY);
		const admin = await sealTicket({ id: 'a', username: 'A', admin: true }, KEY);
		expect(await tagFor('https://x/lobby?admin=1')).toEqual(['lobby']);
		expect(await tagFor('https://x/lobby?admin=1', player)).toEqual(['lobby']);
		expect(await tagFor('https://x/lobby', 'forged.ticket')).toEqual(['lobby']);
		expect(await tagFor('https://x/lobby', admin)).toEqual(['admin']);
	});
});
