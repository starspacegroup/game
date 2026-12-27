/**
 * What the music plays, as data. Pure: the same step and mood always give the
 * same notes, so the rules can be tested without sound.
 *
 * Time is in sixteenth-note steps, sixteen to a bar. A four-bar progression in
 * a minor key repeats; layers come and go with what is happening in the game.
 */

export interface Mood {
	/** 1..6. Raises the key and the tempo. */
	wave: number;
	/** 0 = nothing near, 1 = a hostile on top of you. */
	threat: number;
	/** How far the node in range has been aligned, 0..1, or null when none is. */
	align: number | null;
	/** Hull left, 0..1. */
	health: number;
}

export type Voice = 'kick' | 'snare' | 'hat' | 'bass' | 'pad' | 'lead' | 'arp' | 'heart';

export interface Note {
	voice: Voice;
	/** MIDI note number; 0 for drums. */
	midi: number;
	/** Loudness, 0..1. */
	vel: number;
	/** Length in steps. */
	len: number;
}

export const STEPS_PER_BAR = 16;
export const BARS = 4;

/** Natural minor, in semitones above the root. */
export const MINOR = [0, 2, 3, 5, 7, 8, 10];
/** i, VI, III, VII as scale degrees. */
const PROGRESSION = [0, 5, 2, 6];
/** A sparse tune for quiet stretches: step in the bar → scale degree above the chord. */
const MOTIFS: Record<number, number>[] = [{ 0: 4, 10: 2 }, { 4: 2, 12: 4 }, { 2: 0, 8: 4, 14: 5 }, { 6: 6 }];

export function rootMidi(wave: number): number {
	const w = Math.max(1, Math.min(6, Math.floor(wave) || 1));
	return 33 + (w - 1); // A1 up to D2
}

/** Beats per minute. */
export function tempo(mood: Mood): number {
	return 88 + rootMidi(mood.wave) - 33 + clamp(mood.threat) * 40;
}

/** A note of the current key: scale degree (may pass the octave) above the root. */
export function degree(wave: number, deg: number, octave = 0): number {
	const i = Math.floor(deg);
	const oct = Math.floor(i / 7);
	return rootMidi(wave) + MINOR[i - oct * 7] + (oct + octave) * 12;
}

/** The three notes of the bar's chord, as scale degrees. */
export function chordAt(step: number): number[] {
	const bar = Math.floor(step / STEPS_PER_BAR) % BARS;
	const d = PROGRESSION[bar];
	return [d, d + 2, d + 4];
}

export function notesForStep(step: number, mood: Mood): Note[] {
	const s = step % STEPS_PER_BAR;
	const bar = Math.floor(step / STEPS_PER_BAR) % BARS;
	const threat = clamp(mood.threat);
	const chord = chordAt(step);
	const out: Note[] = [];
	const add = (voice: Voice, midi: number, vel: number, len = 1) => out.push({ voice, midi, vel, len });

	if (s === 0) for (const d of chord) add('pad', degree(mood.wave, d, 2), 0.5 - threat * 0.25, STEPS_PER_BAR);

	const bassSteps = threat > 0.7 ? s % 2 === 0 : threat > 0.3 ? [0, 3, 6, 8, 11, 14].includes(s) : s === 0 || s === 8;
	if (bassSteps) add('bass', degree(mood.wave, chord[0], threat > 0.7 && s % 4 === 2 ? 1 : 0), 0.55 + threat * 0.35, 2);

	if (threat > 0.2 && s % (threat > 0.5 ? 4 : 8) === 0) add('kick', 0, 0.5 + threat * 0.5);
	if (threat > 0.45 && (s === 4 || s === 12)) add('snare', 0, 0.35 + threat * 0.45);
	if (threat > 0.25) {
		const hat = threat > 0.85 ? true : threat > 0.6 ? s % 2 === 0 : s % 4 === 2;
		if (hat) add('hat', 0, 0.2 + threat * 0.3);
	}

	// The tune steps back when the fight starts.
	if (threat < 0.4 && s in MOTIFS[bar]) add('lead', degree(mood.wave, chord[0] + MOTIFS[bar][s], 3), 0.4, 3);

	if (mood.align !== null) {
		const align = clamp(mood.align);
		if (align > 0.6 || s % 2 === 0) {
			const i = align > 0.6 ? s : s / 2;
			add('arp', degree(mood.wave, chord[i % 3], align > 0.5 ? 4 : 3), 0.25 + align * 0.45);
		}
	}

	if (mood.health < 0.35 && (s === 0 || s === 3)) add('heart', 0, s === 0 ? 0.9 : 0.6);

	return out;
}

/** The note for the player's nth shot: walks the current chord, so firing plays along. */
export function shotMidi(wave: number, step: number, shot: number): number {
	return degree(wave, chordAt(step)[shot % 3], 3);
}

export function midiHz(midi: number): number {
	return 440 * 2 ** ((midi - 69) / 12);
}

function clamp(v: number): number {
	return v > 0 ? Math.min(1, v) : 0;
}
