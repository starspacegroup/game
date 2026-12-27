/**
 * The one place that decides who is let in. The rules are proved in
 * dafny/AccessCore.dfy; this file checks signatures and passes values in.
 */
import BigNumber from 'bignumber.js';
import { _dafny, AccessCore } from './generated/access-core.js';
import { readToken, signToken } from './signed';

export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const TICKET_MS = 60 * 1000;
export const TICKET_HEADER = 'X-Game-Ticket';

/** What a socket is allowed to be. Made by Pages from a verified session. */
export interface Ticket {
	id: string;
	username: string;
	avatarUrl?: string;
	admin: boolean;
	exp: number;
}

const core = AccessCore.__default;

function accept(sigOk: boolean, expiresAt: unknown, now: number, devClaim: boolean, devBuild: boolean): boolean {
	const exp = typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) ? expiresAt : 0;
	return core.Accept(sigOk, new BigNumber(exp), new BigNumber(now), devClaim, devBuild);
}

export function canManageRoom(userId: string | undefined, creatorId: string | undefined, isAdmin: boolean): boolean {
	const s = (v: string | undefined) => _dafny.Seq.UnicodeFromString(v ?? '');
	return core.CanManageRoom(s(userId), s(creatorId), isAdmin);
}

export function sealSession<T extends object>(session: T, secret: string, now = Date.now()): Promise<string> {
	return signToken('session', { ...session, sessionExp: now + SESSION_MS }, secret);
}

export async function openSession<T extends object>(
	cookie: string | undefined,
	secret: string | undefined,
	devBuild: boolean,
	now = Date.now()
): Promise<T | null> {
	const s = await readToken<T & { sessionExp?: number; dev?: boolean }>('session', cookie, secret);
	if (!s || !accept(true, s.sessionExp, now, s.dev === true, devBuild)) return null;
	return s;
}

export function sealTicket(ticket: Omit<Ticket, 'exp'>, secret: string, now = Date.now()): Promise<string> {
	return signToken('ticket', { ...ticket, exp: now + TICKET_MS }, secret);
}

export async function openTicket(
	token: string | null | undefined,
	secret: unknown,
	now = Date.now()
): Promise<Ticket | null> {
	const t = await readToken<Ticket>('ticket', token, typeof secret === 'string' ? secret : undefined);
	if (!t || !accept(true, t.exp, now, false, false)) return null;
	return typeof t.id === 'string' && t.id ? t : null;
}

export const INTERNAL_HEADER = 'X-Game-Internal';

/**
 * A call between Pages and a Durable Object, or between two objects. Old Pages
 * builds stay reachable and share the objects, so the binding alone proves
 * nothing: every call that changes or reveals state carries one of these.
 */
export async function internalRequest(path: string, secret: unknown, body?: unknown, now = Date.now()): Promise<Request> {
	const headers: Record<string, string> = { 'Content-Type': 'application/json' };
	if (typeof secret === 'string' && secret) {
		headers[INTERNAL_HEADER] = await signToken('internal', { path, exp: now + TICKET_MS }, secret);
	}
	return new Request(`https://internal${path}`, {
		method: body === undefined && path === '/admin-detail' ? 'GET' : 'POST',
		headers,
		body: body === undefined ? undefined : JSON.stringify(body)
	});
}

export async function isInternal(request: Request, secret: unknown, now = Date.now()): Promise<boolean> {
	const t = await readToken<{ path?: string; exp?: number }>(
		'internal',
		request.headers.get(INTERNAL_HEADER),
		typeof secret === 'string' ? secret : undefined
	);
	return !!t && t.path === new URL(request.url).pathname && accept(true, t.exp, now, false, false);
}
