import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { initialQuality, ratioOf, step, RATIOS, WINDOW, type Quality } from './quality';

const device = fc.record({ dpr: fc.double({ min: 0.5, max: 4, noNaN: true }), mobile: fc.boolean() });
const times = fc.array(fc.double({ min: -5, max: 500, noNaN: true }), { maxLength: 800 });

/** Run whole windows where the frame time depends on the current ratio. */
function run(q: Quality, cost: (ratio: number) => number, windows: number): Quality[] {
	const seen = [q];
	for (let w = 0; w < windows; w++) {
		for (let i = 0; i < WINDOW; i++) q = step(q, cost(ratioOf(q)));
		seen.push(q);
	}
	return seen;
}

describe('resolution governor', () => {
	it('starts no sharper than the screen or the device class allows', () => {
		fc.assert(
			fc.property(device, ({ dpr, mobile }) => {
				const ratio = ratioOf(initialQuality(dpr, mobile));
				expect(RATIOS).toContain(ratio);
				expect(ratio).toBeLessThanOrEqual(Math.max(RATIOS.at(-1)!, Math.min(dpr, mobile ? 1.5 : 2)));
			})
		);
	});

	it('never ends up sharper than it started, whatever the frame times', () => {
		fc.assert(
			fc.property(device, times, ({ dpr, mobile }, frames) => {
				const start = initialQuality(dpr, mobile);
				let q = start;
				for (const ms of frames) {
					q = step(q, ms);
					expect(q.level).toBeGreaterThanOrEqual(start.level);
					expect(q.level).toBeLessThan(RATIOS.length);
				}
			})
		);
	});

	it('leaves the resolution alone while frames are fast', () => {
		fc.assert(
			fc.property(device, fc.double({ min: 1, max: 24, noNaN: true }), ({ dpr, mobile }, ms) => {
				const start = initialQuality(dpr, mobile);
				for (const q of run(start, () => ms, 8)) expect(q.level).toBe(start.level);
			})
		);
	});

	it('undoes a step that did not help, and then stops', () => {
		fc.assert(
			fc.property(device, fc.double({ min: 25, max: 190, noNaN: true }), ({ dpr, mobile }, ms) => {
				const start = initialQuality(dpr, mobile);
				const end = run(start, () => ms, 12).at(-1)!;
				expect(end.level).toBe(start.level);
			})
		);
	});

	it('reaches a ratio a pixel-bound GPU can hold, or the lowest one', () => {
		fc.assert(
			fc.property(device, fc.double({ min: 10, max: 45, noNaN: true }), ({ dpr, mobile }, perPixel) => {
				const cost = (r: number) => perPixel * r * r;
				const end = run(initialQuality(dpr, mobile), cost, 12).at(-1)!;
				const settled = cost(ratioOf(end)) <= 24 || end.level === RATIOS.length - 1;
				expect(settled || end.done).toBe(true);
			})
		);
	});
});
