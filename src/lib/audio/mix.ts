/**
 * How loud each layer of the soundtrack is, given what is happening. Pure, so
 * the rules can be tested without sound. The layers are one 32 s loop rendered
 * through Arizona Iced (scripts/music/render.py) and always play in step.
 */

export interface Mood {
	/** 1..6. Brings the tune forward. */
	wave: number;
	/** 0 = nothing near, 1 = a hostile on top of you. */
	threat: number;
	/** How far the node in range has been aligned, 0..1, or null when none is. */
	align: number | null;
	/** Hull left, 0..1. */
	health: number;
}

export const LAYERS = ['base', 'arp', 'drums', 'drive', 'lead', 'shimmer'] as const;
export type Layer = (typeof LAYERS)[number];

export const BPM = 120;
export const LOOP_SECONDS = 32;
/** Audio either side of the loop in each file. */
export const MARGIN_SECONDS = 0.5;
/** Below this the hull is in trouble. */
export const LOW_HEALTH = 0.35;

/** How loud everything is, and the music within it. */
export const MASTER_LEVEL = 0.8;
export const MUSIC_LEVEL = 0.7;

const KNEE = 0.7;
/** Leaves normal levels alone and rounds off a pile-up, which would distort. */
export function limit(sample: number): number {
	const size = Math.abs(sample);
	return size <= KNEE ? sample : Math.sign(sample) * (KNEE + (1 - KNEE) * Math.tanh((size - KNEE) / (1 - KNEE)));
}

export function layerGains(mood: Mood): Record<Layer, number> {
	const threat = clamp(mood.threat);
	const late = clamp((mood.wave - 1) / 5);
	return {
		base: 0.8,
		arp: 0.5 + threat * 0.2,
		drums: 0.3 + threat * 0.6,
		// The rolling bass is the sound of a fight.
		drive: clamp((threat - 0.3) / 0.5) * 0.75,
		lead: (0.45 + late * 0.2) * (1 - threat * 0.4),
		shimmer: mood.align === null ? 0 : 0.45 + clamp(mood.align) * 0.5
	};
}

/** Low-pass cutoff for the whole soundtrack: it goes under water with the hull. */
export function cutoffHz(mood: Mood): number {
	return mood.health < LOW_HEALTH ? 700 + clamp(mood.health / LOW_HEALTH) * 2500 : 18000;
}

/**
 * Three notes of each chord, two bars each, as MIDI notes; the files were
 * written on the same chords. The last one leaves out the note that moves.
 */
const CHORDS = [
	[57, 60, 64], // Am9
	[53, 57, 60], // Fmaj9
	[52, 55, 60], // C/E
	[55, 59, 62], // G6
	[50, 53, 57], // Dm9
	[52, 55, 59], // Em7
	[53, 57, 60], // Fmaj9
	[52, 59, 62] // E7sus4 to E7
];

export function chordAt(seconds: number): number[] {
	const at = ((seconds % LOOP_SECONDS) + LOOP_SECONDS) % LOOP_SECONDS;
	return CHORDS[Math.min(CHORDS.length - 1, Math.floor((at / LOOP_SECONDS) * CHORDS.length))];
}

/** The note for the player's nth shot: walks the sounding chord, so firing plays along. */
export function shotHz(seconds: number, shot: number): number {
	return midiHz(chordAt(seconds)[shot % 3] + 12);
}

export function midiHz(midi: number): number {
	return 440 * 2 ** ((midi - 69) / 12);
}

function clamp(v: number): number {
	return v > 0 ? Math.min(1, v) : 0;
}
