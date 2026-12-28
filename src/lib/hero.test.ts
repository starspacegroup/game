import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hero, still, onWorld, keys, LAP, TILE } from '../../scripts/hero/scene.mjs';
import { simulate, DISTANCE, WAVES } from '../../scripts/hero/sim.mjs';
import svg from '../../static/hero.svg?raw';
import stillSvg from '../../static/hero-still.svg?raw';

const values = (text: string) => text.split(';');

describe('home page hero', () => {
	it('is the drawing the generator makes', () => {
		expect(svg).toBe(hero());
		expect(stillSvg).toBe(still(17.3));
	});

	it('loops with no seam: everything ends where it began', () => {
		const track = /attributeName="(\w+)"(?: type="(\w+)")?[^>]*? values="([^"]*)"/g;
		const sprites = [...svg.matchAll(/<g opacity="0">((?:<animate[^>]*>)+)/g)];
		expect(sprites.length).toBeGreaterThan(100);
		let seen = 0;
		for (const [, animations] of sprites) {
			const ends = [...animations.matchAll(track)].map(([, name, type, list]) => ({ name: type ?? name, first: values(list)[0], last: values(list).at(-1)! }));
			const opacity = ends.find((e) => e.name === 'opacity')!;
			expect(opacity.last).toBe(opacity.first);
			if (Number(opacity.first) === 0) continue; // out of sight at the seam
			seen++;
			for (const { name, first, last } of ends) {
				// A ship may have turned full circles.
				if (name === 'rotate') expect(Math.cos(((Number(last) - Number(first)) * Math.PI) / 180)).toBeCloseTo(1, 4);
				else expect(last).toBe(first);
			}
		}
		expect(seen).toBeGreaterThan(3);
		for (const [, dur] of svg.matchAll(/ dur="([\d.]+)s"/g)) expect(Number(dur)).toBe(LAP);
		const health = values(/stroke="#44ddaa"[^>]*><animate[^>]*? values="([^"]*)"/.exec(svg)![1]);
		expect(health.at(-1)).toBe(health[0]);
		// The ground has flown on by a whole number of tiles, so it looks the same.
		const ground = values(/<g id="ground">.*? values="([^"]*)"/.exec(svg)![1]).map((v) => v.split(' ').map(Number));
		for (const axis of [0, 1]) expect((ground.at(-1)![axis] - ground[0][axis]) % TILE).toBeCloseTo(0, 6);
	});

	it('brings the world and the ship back after any number of laps', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: -300, max: 300 }),
				fc.integer({ min: 0, max: Math.floor(DISTANCE) }),
				fc.double({ min: 0, max: LAP, noNaN: true }),
				fc.integer({ min: 1, max: 5 }),
				(x, y, t, laps) => {
					const a = onWorld(x, y, t);
					const b = onWorld(x, y, t + laps * LAP);
					expect(b.x).toBeCloseTo(a.x, 6);
					expect(b.y).toBeCloseTo(a.y, 6);
				}
			)
		);
	});

	it('plays a run the game allows: every wave solved, the ship alive and whole at the end', () => {
		const run = simulate();
		expect(run.nodes.map((n: { locked: number | null }) => n.locked !== null)).toEqual(Array(WAVES).fill(true));
		expect(Math.min(...run.samples.map((s: { health: number }) => s.health))).toBeGreaterThan(0);
		expect(run.samples.at(-1)).toMatchObject({ health: 100, shield: false });
	});

	it('leaves out only the samples that lie on the line between the others', () => {
		fc.assert(
			fc.property(fc.array(fc.integer({ min: -50, max: 50 }), { minLength: 2, maxLength: 60 }), (list) => {
				const rows = list.map((v) => [v]);
				const kept = keys(rows, 1);
				expect([kept[0], kept.at(-1)]).toEqual([0, rows.length - 1]);
				for (let k = 1; k < kept.length; k++) {
					const [a, b] = [kept[k - 1], kept[k]];
					for (let i = a; i <= b; i++) {
						const on = list[a] + ((list[b] - list[a]) * (i - a)) / (b - a);
						expect(Math.abs(on - list[i])).toBeLessThanOrEqual(1 + 1e-9);
					}
				}
			})
		);
	});

	it('keeps still frames free of animation', () => {
		expect(stillSvg).not.toContain('<animate');
	});
});
