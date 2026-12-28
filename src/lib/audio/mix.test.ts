import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { layerGains, cutoffHz, chordAt, shotHz, midiHz, LAYERS, LOOP_SECONDS, LOW_HEALTH } from './mix';

const unit = fc.double({ min: 0, max: 1, noNaN: true });
const mood = fc.record({
	wave: fc.integer({ min: 1, max: 6 }),
	threat: unit,
	align: fc.option(unit, { nil: null }),
	health: unit
});

describe('soundtrack mix', () => {
	it('keeps every layer between silent and full', () => {
		fc.assert(
			fc.property(mood, (m) => {
				const gains = layerGains(m);
				for (const layer of LAYERS) {
					expect(gains[layer]).toBeGreaterThanOrEqual(0);
					expect(gains[layer]).toBeLessThanOrEqual(1);
				}
			})
		);
	});

	it('brings up drums and the fighting bass as a hostile closes in', () => {
		fc.assert(
			fc.property(mood, unit, unit, (m, a, b) => {
				const low = layerGains({ ...m, threat: Math.min(a, b) });
				const high = layerGains({ ...m, threat: Math.max(a, b) });
				expect(high.drums).toBeGreaterThanOrEqual(low.drums);
				expect(high.drive).toBeGreaterThanOrEqual(low.drive);
				expect(layerGains({ ...m, threat: 0 }).drive).toBe(0);
			})
		);
	});

	it('shimmers exactly while a node is in range, and muffles only on a low hull', () => {
		fc.assert(
			fc.property(mood, (m) => {
				expect(layerGains(m).shimmer > 0).toBe(m.align !== null);
				expect(cutoffHz(m) < 18000).toBe(m.health < LOW_HEALTH);
			})
		);
	});

	it('plays shots on the chord that is sounding, loop after loop', () => {
		fc.assert(
			fc.property(fc.double({ min: 0, max: 1000, noNaN: true }), fc.nat(), (t, shot) => {
				expect(chordAt(t).map((n) => midiHz(n + 12))).toContain(shotHz(t, shot));
			})
		);
		expect([0, 4, 8, 12, 16, 20, 24, 28].map((t) => chordAt(t + LOOP_SECONDS)[0])).toEqual([57, 53, 52, 55, 50, 52, 53, 52]);
	});
});
