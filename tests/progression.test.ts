import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import { generatePuzzleNodes } from '../src/lib/game/procedural';
import { surfaceProximity, nodeInteractRange, projectToSphere, SPHERE_RADIUS } from '../src/lib/game/world';
import { isWaveSolved } from '../src/lib/game/puzzle';
import { E8_TOTAL_WAVES } from '../src/lib/game/e8';
import { NODE_ALIGN_RATE, NODE_CONNECT_DIST } from '../src/lib/shared/protocol';
import { threatForWave, PLAYER_LASER_DAMAGE } from '../src/lib/game/threat';
import * as THREE from 'three';

describe('waves', () => {
	test('sizes climb 20/28/36/44/52/60', () => {
		const sizes = [];
		for (let w = 1; w <= E8_TOTAL_WAVES; w++) {
			sizes.push(generatePuzzleNodes(w).filter((n) => n.wave === w).length);
		}
		expect(sizes).toEqual([20, 28, 36, 44, 52, 60]);
	});

	// Headless playthrough: a bot that flies at player speed to the nearest
	// unaligned node must clear every wave. This is the regression for
	// "single player never progresses".
	test('a player-speed bot clears all six waves', () => {
		for (let wave = 1; wave <= E8_TOTAL_WAVES; wave++) {
			const nodes = generatePuzzleNodes(wave);
			const p = new THREE.Vector3(0, 0, SPHERE_RADIUS);
			const dt = 0.05;
			let t = 0;
			while (!isWaveSolved(nodes, wave) && t < 900) {
				let best = null as (typeof nodes)[number] | null;
				let bd = Infinity;
				for (const n of nodes) {
					if (n.connected || n.wave !== wave) continue;
					const d = surfaceProximity(p, n.position);
					if (d < bd) { bd = d; best = n; }
				}
				const goal = best!.position.clone();
				projectToSphere(goal);
				const dir = goal.sub(p);
				const L = dir.length();
				if (L > 0.5) p.add(dir.multiplyScalar(Math.min(1, (12 * dt) / L)));
				projectToSphere(p);
				for (const n of nodes) {
					if (n.connected) continue;
					if (surfaceProximity(p, n.position) < nodeInteractRange(1, n.radius)) {
						n.position.lerp(n.targetPosition, NODE_ALIGN_RATE);
						if (n.position.distanceTo(n.targetPosition) < NODE_CONNECT_DIST) n.connected = true;
					}
				}
				t += dt;
			}
			expect(isWaveSolved(nodes, wave)).toBe(true);
		}
	}, 60_000);
});

describe('threat', () => {
	test('wave 1 already needs a fight', () => {
		const t = threatForWave(1);
		expect(t.health).toBeGreaterThan(PLAYER_LASER_DAMAGE);
		expect(t.minHostile).toBeGreaterThanOrEqual(2);
		expect(t.shootInterval).toBeLessThan(4);
		// Still gentle: single straight shots, no wells or blinks.
		expect([t.volley, t.homing, t.wellPull, t.blinkInterval]).toEqual([1, 0, 0, 0]);
	});

	test('never gets easier from one wave to the next', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 5 }), (w) => {
				const a = threatForWave(w), b = threatForWave(w + 1);
				return b.health >= a.health && b.damage >= a.damage && b.speedMul >= a.speedMul &&
					b.shootInterval <= a.shootInterval && b.volley >= a.volley && b.homing >= a.homing &&
					b.wellPull >= a.wellPull && b.minHostile >= a.minHostile && b.fireRange >= a.fireRange;
			})
		);
	});

	test('any input clamps to a defined wave', () => {
		fc.assert(
			fc.property(fc.double({ noNaN: false }), (w) => {
				const t = threatForWave(w);
				return t === threatForWave(1) || t === threatForWave(6) || [2, 3, 4, 5].some((k) => t === threatForWave(k));
			})
		);
	});

	test('a well never pulls harder than the player can fly', () => {
		for (let w = 1; w <= 6; w++) expect(threatForWave(w).wellPull).toBeLessThan(12);
	});
});
