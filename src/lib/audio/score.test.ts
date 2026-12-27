import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { notesForStep, shotMidi, tempo, rootMidi, MINOR, STEPS_PER_BAR, type Mood, type Voice } from './score';

const unit = fc.double({ min: 0, max: 1, noNaN: true });
const mood = fc.record({
	wave: fc.integer({ min: 1, max: 6 }),
	threat: unit,
	align: fc.option(unit, { nil: null }),
	health: unit
});
const step = fc.nat({ max: 2000 });

const inKey = (midi: number, wave: number) => MINOR.includes((((midi - rootMidi(wave)) % 12) + 12) % 12);
const bar = (m: Mood) => Array.from({ length: STEPS_PER_BAR }, (_, s) => notesForStep(s, m)).flat();
const count = (m: Mood, voice: Voice) => bar(m).filter((n) => n.voice === voice).length;

describe('score', () => {
	it('keeps every pitched note and every shot in the key of the wave', () => {
		fc.assert(
			fc.property(step, mood, fc.nat(), (s, m, shot) => {
				for (const n of notesForStep(s, m)) if (n.midi) expect(inKey(n.midi, m.wave)).toBe(true);
				expect(inKey(shotMidi(m.wave, s, shot), m.wave)).toBe(true);
			})
		);
	});

	it('has no drums in the quiet, and more of them as a hostile closes in', () => {
		fc.assert(
			fc.property(mood, unit, unit, (m, a, b) => {
				const drums = (t: number) => (['kick', 'snare', 'hat'] as const).reduce((n, v) => n + count({ ...m, threat: t }, v), 0);
				expect(drums(0)).toBe(0);
				expect(drums(Math.max(a, b))).toBeGreaterThanOrEqual(drums(Math.min(a, b)));
			})
		);
	});

	it('speeds up with danger', () => {
		fc.assert(
			fc.property(mood, unit, unit, (m, a, b) => {
				expect(tempo({ ...m, threat: Math.max(a, b) })).toBeGreaterThanOrEqual(tempo({ ...m, threat: Math.min(a, b) }));
			})
		);
	});

	it('plays the arpeggio exactly while a node is in range, and the heartbeat only on low hull', () => {
		fc.assert(
			fc.property(mood, (m) => {
				expect(count(m, 'arp') > 0).toBe(m.align !== null);
				expect(count(m, 'heart') > 0).toBe(m.health < 0.35);
			})
		);
	});

	it('changes from bar to bar, so it is not one held sound', () => {
		const calm: Mood = { wave: 1, threat: 0, align: null, health: 1 };
		const bars = [0, 1, 2, 3].map((b) =>
			JSON.stringify(Array.from({ length: STEPS_PER_BAR }, (_, s) => notesForStep(b * STEPS_PER_BAR + s, calm)))
		);
		expect(new Set(bars).size).toBe(4);
	});
});
