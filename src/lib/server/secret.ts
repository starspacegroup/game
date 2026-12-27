import { dev } from '$app/environment';

/** Local dev only. `npm run dev:full` gives the worker the same value. */
export const DEV_SECRET = 'dev-only-secret';

/** Undefined in production when the secret is not set: then nobody is signed in. */
export function sessionSecret(platform: App.Platform | undefined): string | undefined {
	return platform?.env?.SESSION_SECRET || (dev ? DEV_SECRET : undefined);
}
