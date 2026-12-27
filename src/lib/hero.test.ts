import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hero, still, onWorld, ship, LAP } from '../../scripts/hero/scene.mjs';

import svg from '../../static/hero.svg?raw';
import stillSvg from '../../static/hero-still.svg?raw';

describe('home page hero', () => {
	it('is the drawing the generator makes', () => {
		expect(svg).toBe(hero());
		expect(stillSvg).toBe(still(8));
	});

	it('loops with no seam: every animation ends where it began, in step with the lap', () => {
		const animations = [...svg.matchAll(/<animate[^>]* dur="([\d.]+)s" repeatCount="indefinite" values="([^"]*)"/g)];
		expect(animations.length).toBeGreaterThan(50);
		for (const [, dur, values] of animations) {
			const list = values.split(';');
			expect(Number.isInteger(LAP / Number(dur))).toBe(true);
			// The grid rings hand over to their neighbour instead of returning.
			if (Number(dur) === LAP) expect(list[list.length - 1]).toBe(list[0]);
		}
	});

	it('brings the world back to the same place after any number of laps', () => {
		fc.assert(
			fc.property(
				fc.double({ min: -1, max: 1, noNaN: true }),
				fc.double({ min: 0, max: LAP, noNaN: true }),
				fc.double({ min: 0, max: LAP, noNaN: true }),
				fc.integer({ min: 1, max: 5 }),
				(across, at, t, laps) => {
					const a = onWorld(across, at, t);
					const b = onWorld(across, at, t + laps * LAP);
					expect(b.x).toBeCloseTo(a.x, 6);
					expect(b.y).toBeCloseTo(a.y, 6);
					expect(b.seen).toBeCloseTo(a.seen, 6);
				}
			)
		);
		expect(ship(LAP).x).toBeCloseTo(ship(0).x, 6);
		expect(ship(LAP).y).toBeCloseTo(ship(0).y, 6);
	});

	it('keeps still frames free of animation', () => {
		expect(still(8)).not.toContain('<animate');
	});
});
