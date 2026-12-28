import { TOTAL_FRAGMENTS, type FragmentData } from '$lib/game/fragments';
import { authState } from '$lib/stores/authState.svelte';
import { gameState } from '$lib/stores/gameState.svelte';

/**
 * A finished game, solo or multiplayer, earns one piece of the puzzle.
 * Asks again when it fails: the server gives one piece per game id.
 */
export async function claimFragment(): Promise<void> {
	gameState.lastUnlockedFragment = null;
	gameState.fragmentAward = authState.isLoggedIn ? 'waiting' : 'guest';
	if (!authState.isLoggedIn) return;

	const sessionId = gameState.gameSessionId;
	for (const wait of [0, 1000, 3000, 9000]) {
		if (wait) await new Promise((done) => setTimeout(done, wait));
		try {
			const res = await fetch('/api/secrets/unlock', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ sessionId })
			});
			if (res.status === 401) break;
			if (!res.ok) continue;
			const data = (await res.json()) as { fragment: FragmentData | null; fragmentCount: number };
			gameState.lastUnlockedFragment = data.fragment;
			gameState.fragmentCount = data.fragmentCount;
			gameState.fragmentAward = data.fragment ? 'given' : 'complete';
			if (data.fragment) {
				gameState.addHint('system', `✦ Fragment ${data.fragmentCount}/${TOTAL_FRAGMENTS} recovered — view at /secrets`);
			}
			return;
		} catch {
			// Offline for a moment. Try again.
		}
	}
	if (gameState.gameSessionId === sessionId) gameState.fragmentAward = 'failed';
}
