/**
 * Picks the render resolution from measured frame times, so a weak GPU draws
 * fewer pixels and a strong one stays sharp.
 *
 * It only ever settles: a step down lowers the ceiling for good, and if a step
 * down does not make frames faster (the limit is the CPU or a battery-saver
 * cap, not pixels) it is undone and the governor stops.
 */

/** Device pixel ratios to choose from, sharpest first. */
export const RATIOS = [2, 1.5, 1.25, 1, 0.75] as const;

/** Frames averaged per decision. */
export const WINDOW = 90;
/** Slower than this on average (about 42 fps) means step down. */
export const SLOW_MS = 24;
/** A frame this long is a stall (tab switch, shader build), not the steady rate. */
export const STALL_MS = 200;

export interface Quality {
	/** Index into RATIOS. */
	level: number;
	sum: number;
	frames: number;
	/** Average before the last step down, while that step is still unproven. */
	before: number | null;
	done: boolean;
}

/** Start sharp enough for the device: phones at 1.5 at most, others at 2. */
export function initialQuality(devicePixelRatio: number, mobile: boolean): Quality {
	const cap = Math.min(devicePixelRatio || 1, mobile ? 1.5 : 2);
	const found = RATIOS.findIndex((r) => r <= cap);
	const level = found < 0 ? RATIOS.length - 1 : found;
	return { level, sum: 0, frames: 0, before: null, done: false };
}

export function ratioOf(q: Quality): number {
	return RATIOS[q.level];
}

/** Feed one frame time; returns the next state. */
export function step(q: Quality, frameMs: number): Quality {
	if (q.done || !(frameMs > 0) || frameMs > STALL_MS) return q;
	const sum = q.sum + frameMs;
	const frames = q.frames + 1;
	if (frames < WINDOW) return { ...q, sum, frames };

	const mean = sum / frames;
	const next = { ...q, sum: 0, frames: 0 };
	// The last step down bought less than a tenth: pixels are not the problem.
	if (q.before !== null && mean > q.before * 0.9) {
		return { ...next, level: q.level - 1, before: null, done: true };
	}
	if (mean > SLOW_MS && q.level < RATIOS.length - 1) {
		return { ...next, level: q.level + 1, before: mean };
	}
	return { ...next, before: null };
}
