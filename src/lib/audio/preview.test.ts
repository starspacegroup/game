import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { moodAt, FILM_SECONDS } from './preview';
import film from './hero-mood.json';
import { mood } from '../../../scripts/hero/scene.mjs';

describe('music preview', () => {
	it('follows the film that is on the page', () => {
		expect(film).toEqual(mood());
	});

	it('gives a valid mood at any time, and the same one a lap later', () => {
		fc.assert(
			fc.property(fc.double({ min: 0, max: 600, noNaN: true }), (t) => {
				const m = moodAt(t);
				expect(m.wave).toBeGreaterThanOrEqual(1);
				expect(m.wave).toBeLessThanOrEqual(6);
				for (const v of [m.threat, m.health, m.align ?? 0]) {
					expect(v).toBeGreaterThanOrEqual(0);
					expect(v).toBeLessThanOrEqual(1);
				}
			})
		);
		for (const t of [0.1, 7.3, 16.2, 28.9]) expect(moodAt(t + FILM_SECONDS)).toEqual(moodAt(t));
	});

	it('goes through every wave', () => {
		expect(new Set([...Array(30).keys()].map((t) => moodAt(t).wave)).size).toBe(6);
	});
});
