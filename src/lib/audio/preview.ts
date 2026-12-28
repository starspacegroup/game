/**
 * The soundtrack on the home page: the same layers as in play, following the
 * film beside it. scripts/hero writes what the film does into hero-mood.json.
 */
import { sfx } from './sfx';
import film from './hero-mood.json';

/** Seconds the film takes; its mood is noted at even steps, both ends included. */
export const FILM_SECONDS = 30;

type Row = [wave: number, threat: number, align: number | null, health: number];

export function moodAt(seconds: number) {
	const steps = film.length - 1;
	const at = (((seconds % FILM_SECONDS) + FILM_SECONDS) % FILM_SECONDS) / FILM_SECONDS;
	const [wave, threat, align, health] = film[Math.min(steps, Math.floor(at * steps))] as Row;
	return { wave, threat, align, health };
}

let timer: ReturnType<typeof setInterval> | undefined;

/** `filmStart` is when the film began, on the performance.now() clock. */
export async function startPreview(filmStart: number): Promise<void> {
	if (sfx.muted) sfx.toggleMute();
	const follow = () => sfx.music.update(moodAt((performance.now() - filmStart) / 1000));
	clearInterval(timer);
	timer = setInterval(follow, 150);
	await sfx.music.start(1);
	follow();
}

/** Stops following the film. The music goes on if a game is about to take it over. */
export function stopPreview(keepPlaying = false): void {
	clearInterval(timer);
	if (!keepPlaying) sfx.music.stop();
}
