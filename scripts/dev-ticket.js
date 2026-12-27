// @ts-nocheck
import { createHmac } from 'node:crypto';

// Dev only. The proxy skips SvelteKit, so it does the work of the ws routes:
// verify the session cookie and sign a ticket (same format as lib/server/signed).
const DEV_SECRET = 'dev-only-secret';
const mac = (purpose, body) =>
	createHmac('sha256', DEV_SECRET).update(`${purpose}.${body}`).digest('base64url');

export function addTicket(admin) {
	return (proxy) => {
		proxy.on('proxyReqWs', (proxyReq, req) => {
			proxyReq.removeHeader('X-Game-Ticket');
			const cookie = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
			if (!cookie) return;
			const [body, given] = decodeURIComponent(cookie).split('.');
			if (!body || mac('session', body) !== given) return;
			const s = JSON.parse(Buffer.from(body, 'base64url').toString());
			if (admin && s.superAdmin !== true) return;
			const ticket = Buffer.from(
				JSON.stringify({ id: s.id, username: s.username, avatarUrl: s.avatar, admin, exp: Date.now() + 60_000 })
			).toString('base64url');
			proxyReq.setHeader('X-Game-Ticket', `${ticket}.${mac('ticket', ticket)}`);
		});
	};
}
