/**
 * HMAC-signed tokens: `base64url(json).base64url(mac)`. Runs in Pages and in the
 * game worker. The purpose is part of the MAC, so a token made for one use (a
 * session cookie) is not valid for another (a socket ticket).
 *
 * This checks the signature only. Expiry and the other rules are in access.ts.
 */

export type Purpose = 'session' | 'ticket' | 'internal';

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
	const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
	return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function hmacKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
		'sign',
		'verify'
	]);
}

export async function signToken(purpose: Purpose, payload: object, secret: string): Promise<string> {
	if (!secret) throw new Error('SESSION_SECRET is not set');
	const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
	const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(`${purpose}.${body}`));
	return `${body}.${toBase64Url(new Uint8Array(mac))}`;
}

/** The payload, or null when the signature is wrong or the secret is missing. */
export async function readToken<T>(purpose: Purpose, token: string | null | undefined, secret: string | undefined): Promise<T | null> {
	if (!token || !secret) return null;
	const parts = token.split('.');
	if (parts.length !== 2) return null;
	try {
		const ok = await crypto.subtle.verify(
			'HMAC',
			await hmacKey(secret),
			fromBase64Url(parts[1]) as BufferSource,
			encoder.encode(`${purpose}.${parts[0]}`)
		);
		if (!ok) return null;
		return JSON.parse(new TextDecoder().decode(fromBase64Url(parts[0]))) as T;
	} catch {
		return null;
	}
}
