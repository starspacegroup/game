/**
 * The home page clip's sound: the game's own effects and music layers, played
 * at the moments the recording had them. scripts/clip writes clip-sound.json.
 */
import { sfx } from './sfx';
import sound from './clip-sound.json';

export const CLIP_SECONDS = sound.seconds;

type Row = [at: number, wave: number, threat: number, align: number | null, health: number];
type Effect = 'shoot' | 'enemyShoot' | 'hit' | 'convert' | 'damage' | 'pickup' | 'nodeLock' | 'blink' | 'waveAdvance' | 'victory';

const wrap = (t: number) => ((t % CLIP_SECONDS) + CLIP_SECONDS) % CLIP_SECONDS;

/** What the music heard at a time in the clip; the clip repeats. */
export function moodAt(seconds: number) {
	const at = wrap(seconds);
	const [, wave, threat, align, health] = ((sound.moods as Row[]).findLast((m) => m[0] <= at) ?? sound.moods[0]) as Row;
	return { wave, threat, align, health };
}

/** The effects that fall after `from` and up to `to`, in seconds since the start. */
export function effectsBetween(from: number, to: number): Effect[] {
	// After a sleep there is nothing to catch up on.
	if (to <= from || to - from > 1) return [];
	const a = wrap(from), b = a + (to - from);
	return (sound.events as [number, Effect][])
		.flatMap(([t, name]) => [[t, name], [t + CLIP_SECONDS, name]] as [number, Effect][])
		.filter(([t]) => t > a && t <= b)
		.map(([, name]) => name);
}

let timer: ReturnType<typeof setInterval> | undefined;

/** `startedAt` gives the time the clip began, on the performance.now() clock. */
export async function startPreview(startedAt: () => number): Promise<void> {
	if (sfx.muted) sfx.toggleMute();
	sfx.unlock();
	clearInterval(timer);
	await sfx.music.start(1);
	let heard = (performance.now() - startedAt()) / 1000;
	timer = setInterval(() => {
		const now = (performance.now() - startedAt()) / 1000;
		const mood = moodAt(now);
		sfx.music.update(mood);
		for (const name of effectsBetween(heard, now)) sfx[name](mood.wave);
		heard = now;
	}, 40);
}

/** Stops following the clip. The music goes on if a game is about to take it over. */
export function stopPreview(keepPlaying = false): void {
	clearInterval(timer);
	if (!keepPlaying) sfx.music.stop();
}
