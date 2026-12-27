import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hero, still, onWorld, heading, LAP, TILE } from '../../scripts/hero/scene.mjs';
import svg from '../../static/hero.svg?raw';
import stillSvg from '../../static/hero-still.svg?raw';

const values = (text: string) => text.split(';');

describe('home page hero', () => {
	it('is the drawing the generator makes', () => {
		expect(svg).toBe(hero());
		expect(stillSvg).toBe(still(19));
	});

	it('loops with no seam: everything ends where it began', () => {
		const rest = svg.replace(/<g id="ground"><animateTransform [^>]*\/>/, '');
		const animations = [...rest.matchAll(/<animate[^>]* dur="([\d.]+)s" repeatCount="indefinite" values="([^"]*)"/g)];
		expect(animations.length).toBeGreaterThan(100);
		for (const [, dur, list] of animations) {
			expect(Number(dur)).toBe(LAP);
			expect(values(list).at(-1)).toBe(values(list)[0]);
		}
		// The ground has flown on by a whole number of tiles, so it looks the same.
		const ground = values(/<g id="ground">.*?values="([^"]*)"/.exec(svg)![1]).map((v) => v.split(' ').map(Number));
		for (const axis of [0, 1]) expect((ground.at(-1)![axis] - ground[0][axis]) % TILE).toBeCloseTo(0, 6);
	});

	it('brings the world and the ship back after any number of laps', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: -300, max: 300 }),
				fc.integer({ min: 0, max: 2400 }),
				fc.double({ min: 0, max: LAP, noNaN: true }),
				fc.integer({ min: 1, max: 5 }),
				(x, y, t, laps) => {
					const a = onWorld(x, y, t);
					const b = onWorld(x, y, t + laps * LAP);
					expect(b.x).toBeCloseTo(a.x, 6);
					expect(b.y).toBeCloseTo(a.y, 6);
					expect(heading(t + laps * LAP)).toBeCloseTo(heading(t), 6);
				}
			)
		);
	});

	it('keeps still frames free of animation', () => {
		expect(stillSvg).not.toContain('<animate');
	});
});
