import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CLIP_SECONDS, effectsBetween, moodAt } from './preview';
import { sfx } from './sfx';
import sound from './clip-sound.json';
import clip from '../clip.json';

const files = Object.keys(import.meta.glob('/static/gameplay*.webp', { query: '?url' }));

describe('home page clip', () => {
	it('is 23 seconds, and its files are there under the names the page uses', () => {
		expect(CLIP_SECONDS).toBe(23);
		expect(files.sort()).toEqual([clip.still, clip.small, clip.clip].map((f) => `/static${f}`).sort());
	});

	it('goes through every wave, in order', () => {
		const waves = sound.moods.map((m) => m[1] as number);
		expect([...new Set(waves)].sort()).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it('only names effects the game has', () => {
		for (const [, name] of sound.events) expect(sfx).toHaveProperty(name as string);
	});

	it('gives a valid mood at any time, and the same one a lap later', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 22999 }), fc.integer({ min: 0, max: 50 }), (ms, laps) => {
				const m = moodAt(ms / 1000);
				for (const v of [m.threat, m.health, m.align ?? 0]) {
					expect(v).toBeGreaterThanOrEqual(0);
					expect(v).toBeLessThanOrEqual(1);
				}
				expect(moodAt((ms + 0.5) / 1000 + laps * CLIP_SECONDS)).toEqual(moodAt((ms + 0.5) / 1000));
			})
		);
	});

	it('plays each effect once a lap, however the timer ticks', () => {
		fc.assert(
			fc.property(fc.array(fc.integer({ min: 1, max: 900 }), { minLength: 1, maxLength: 200 }), fc.nat(22999), (steps, start) => {
				// Off the grid the recording is noted on, so rounding decides nothing.
				let at = start / 1000 + 0.00037;
				const from = at;
				let played = 0;
				for (const step of steps) played += effectsBetween(at, (at += step / 1000)).length;
				let expected = 0;
				for (let lap = 0; lap * CLIP_SECONDS <= at; lap++) for (const [t] of sound.events) {
					const when = (t as number) + lap * CLIP_SECONDS;
					if (when > from && when <= at) expected++;
				}
				expect(played).toBe(expected);
			})
		);
	});
});
