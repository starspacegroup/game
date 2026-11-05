import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';

const WORKER_URL = 'http://127.0.0.1:4202';
// Shared secret game-worker requires on /admin-ws (from env or .env.local).
const ADMIN_WS_TOKEN = loadEnv('development', '.', '').ADMIN_WS_TOKEN;

export default defineConfig({
	plugins: [sveltekit()],
	server: {
		port: 4201,
		// Cloudflare Tunnel dev URLs (dev-game-<hash>.starspace.group) — Vite
		// rejects unknown Host headers otherwise.
		allowedHosts: ['.starspace.group'],
		proxy: {
			// Proxy WebSocket (and HTTP) requests to the game-worker so
			// Durable Object connections work in local dev.
			'/api/game/lobby': {
				target: WORKER_URL,
				ws: true,
				rewrite: () => '/lobby'
			},
			'/api/game/ws': {
				target: WORKER_URL,
				ws: true,
				rewrite: (path) => path.replace('/api/game', '')
			},
			'/api/game/admin-ws': {
				target: WORKER_URL,
				ws: true,
				rewrite: () => '/admin-ws',
				// game-worker refuses /admin-ws without this shared secret.
				// Set ADMIN_WS_TOKEN here (env/.env.local) and in game-worker/.dev.vars.
				headers: ADMIN_WS_TOKEN ? { 'X-Admin-WS-Token': ADMIN_WS_TOKEN } : undefined
			}
		}
	},
	preview: {
		port: 4201
	},
	ssr: {
		noExternal: ['three', '@threlte/core', '@threlte/extras']
	}
});
