// Everything the menu needs once the player starts something. It pulls in the
// world model and Three.js, so the menu only imports it on demand.
import { gameState, loadSoloWave } from '$lib/stores/gameState.svelte';
import { deathReplay } from '$lib/stores/deathReplay.svelte';
import { resetWorld, world } from '$lib/game/world';
import {
	generateAsteroids,
	generateNpcs,
	generatePuzzleNodes,
	generatePowerUps,
	resetIdCounter
} from '$lib/game/procedural';
import { threatForWave } from '$lib/game/threat';

export { connectToServer, disconnect, sendSetPrivacy, sendStartGame } from '$lib/stores/socketClient';

/** Clear the last run, both the world and the HUD state. */
export function resetRun(): void {
	resetIdCounter();
	resetWorld();
	deathReplay.fullReset();
	gameState.reset();
}

/** Fill the world for a solo run. In multiplayer the server sends the world. */
export function prepareSoloWorld(): void {
	// Resume from the solo checkpoint. Earlier waves' fragments were
	// already granted when they were cleared.
	gameState.wave = loadSoloWave();
	gameState.fragmentUnlockedForWave = gameState.wave - 1;
	// Spawn enough entities to feel populated across the sphere
	world.asteroids = generateAsteroids(400);
	const { minHostile } = threatForWave(gameState.wave);
	world.npcs = generateNpcs(Math.max(gameState.npcCount, minHostile), gameState.wave);
	world.puzzleNodes = generatePuzzleNodes(gameState.wave);
	world.powerUps = generatePowerUps(80);
	gameState.mode = 'solo';
}
