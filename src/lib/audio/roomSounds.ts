/**
 * What a multiplayer room update sounds like. In solo the game plays a sound
 * where it decides something. In a room the server decides, so the sounds come
 * from what changed between two updates. Pure, so it can be tested without sound.
 */

/** Hostiles further away than this are not heard. */
export const HEARING_RANGE = 30;

export interface Hull {
	health: number;
	converted: boolean;
	conversionProgress: number;
}

export function hullSound(before: Hull, after: Hull): 'hit' | 'convert' | null {
	const turned = (h: Hull) => h.converted || h.conversionProgress > 0;
	if (turned(before)) return null;
	if (turned(after)) return 'convert';
	return after.health < before.health ? 'hit' : null;
}

export interface Progress {
	wave: number;
	solved: boolean;
}

/**
 * `before` is null for the first update after joining: walking in on wave 4 is
 * not news. The node that ends a wave is replaced at once, so its lock is only
 * known from the wave.
 */
export function progressSounds(before: Progress | null, after: Progress): ('nodeLock' | 'waveAdvance' | 'victory')[] {
	if (!before) return [];
	if (after.solved && !before.solved) return ['victory'];
	return after.wave > before.wave ? ['nodeLock', 'waveAdvance'] : [];
}
