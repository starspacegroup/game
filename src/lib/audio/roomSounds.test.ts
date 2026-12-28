import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hullSound, progressSounds, type Hull } from './roomSounds';

describe('room sounds', () => {
	it('plays every hit and one conversion for a hostile, however updates are spaced', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 8 }), fc.array(fc.nat(3), { minLength: 1, maxLength: 60 }), (health, skips) => {
				// The server's side: one point of hull a step, then it converts.
				const life: Hull[] = [];
				for (let h = health; h > 0; h--) life.push({ health: h, converted: false, conversionProgress: 0 });
				for (const p of [0.01, 0.5, 1]) life.push({ health: 0, converted: p === 1, conversionProgress: p });
				let heard = life[0], hits = 0, conversions = 0, at = 0, changes = 0;
				for (const skip of [...skips, life.length]) {
					const next = life[(at = Math.min(life.length - 1, at + skip))];
					if (next.health < heard.health && next.health > 0) changes++;
					const sound = hullSound(heard, next);
					if (sound === 'hit') hits++;
					if (sound === 'convert') conversions++;
					expect(hullSound(next, next)).toBeNull();
					heard = next;
				}
				expect(hits).toBe(changes);
				expect(conversions).toBe(1);
			})
		);
	});

	it('announces each wave and the win once, and nothing on joining', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 6 }), fc.array(fc.nat(4), { maxLength: 6 }), (joined, waits) => {
				let before: { wave: number; solved: boolean } | null = null;
				const heard: string[] = [];
				const update = (wave: number, solved: boolean) => {
					heard.push(...progressSounds(before, { wave, solved }));
					before = { wave, solved };
				};
				for (let wave = joined; wave <= 6; wave++) for (let i = 0; i <= (waits[wave - joined] ?? 0); i++) update(wave, false);
				update(6, true);
				update(6, true);
				expect(heard.filter((s) => s === 'waveAdvance')).toHaveLength(6 - joined);
				expect(heard.filter((s) => s === 'nodeLock')).toHaveLength(6 - joined);
				expect(heard.filter((s) => s === 'victory')).toHaveLength(1);
				expect(progressSounds(null, { wave: joined, solved: true })).toEqual([]);
			})
		);
	});
});
