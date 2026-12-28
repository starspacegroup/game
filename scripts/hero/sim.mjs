// @ts-nocheck: a drawing script; src/lib/hero.test.ts holds its rules.
// All six waves in 30 seconds. Each wave is five seconds, played by the game's
// own rules at the game's own speed on a flat strip of the sphere, with a short
// fast-forward between waves. The last node ends the run, and as in the game a
// new wave 1 follows. Only the flight plan and the arrivals are scripted. Units
// are game units, y is north. Threats come from threat.ts; keep the other
// numbers equal to GameWorld.svelte and shared/protocol.ts.

import { threatForWave } from '../../src/lib/game/threat.ts';

export const LAP = 30;
export const WAVES = 6;
export const STAGE = LAP / WAVES;
/** Seconds of fast-forward that end each wave, and how much faster it flies. */
export const SKIP = 0.6;
const SKIP_SPEED = 7;
export const waveAt = (t) => Math.min(WAVES, Math.floor((t + 1e-6) / STAGE) + 1);
export const skipping = (t) => t % STAGE > STAGE - SKIP;
const DT = 1 / 60;
const EVERY = 3; // steps per recorded sample
export const SAMPLE = DT * EVERY;
export const SAMPLES = Math.round(LAP / SAMPLE) + 1;

export const RULES = {
	playerSpeed: 12,
	shootCooldown: 0.15,
	laserSpeed: 35,
	laserLife: 2,
	laserDamage: 30,
	hostileSpeed: 6,
	hostileRadius: 1.2,
	hostileLaserLife: 1.4,
	satelliteSpeed: 18,
	orbitSpeed: 1.5,
	convertTime: 0.5,
	alignRate: 0.015 * 20, // 1.5 % per collision check, 20 checks a second
	lockGap: 8
};

const D = Math.SQRT1_2;
// Keys held, and for how long. NE and NW take the same time, so the lap closes.
const FF = [0, SKIP_SPEED, SKIP];
const FLIGHT = [
	[0, 1, 1.8], [D, D, 1.2], [0, 1, 1.4], FF,
	[-D, D, 1.2], [0, 1, 1.4], [0, 0, 0.5], [0, 1, 1.3], FF,
	[0, 1, 1], [D, D, 1.6], [0, 1, 1.8], FF,
	[-D, D, 1.6], [0, 1, 2.8], FF,
	[0, 1, 1.4], [D, D, 1], [0, 1, 1], [-D, D, 1], FF,
	[0, 1, 2.6], [0, 0, 1.8], FF
];
export const DISTANCE = FLIGHT.reduce((sum, [, y, s]) => sum + y * s * RULES.playerSpeed, 0);

/** Where the ship is, and which way the keys push it. */
export function flight(t) {
	let x = 0, y = 0, dir = [0, 1];
	for (const [dx, dy, s] of FLIGHT) {
		const d = Math.min(s, t);
		x += dx * d * RULES.playerSpeed;
		y += dy * d * RULES.playerSpeed;
		dir = [dx, dy];
		if (t <= s) break;
		t -= s;
	}
	return { x, y, dir };
}
const beside = (t, dx, dy) => { const p = flight(t); return { x: p.x + dx, y: p.y + dy }; };

// Per wave: when each hostile comes, where from the ship, when it first fires,
// and (late waves) when it blinks to the ship's side.
const ARRIVALS = [
	[[0.1, -14, 15, 0.5], [1.6, 17, 13, 0.6]],
	[[0.1, 16, 13, 0.4], [1.2, -18, 12, 0.5], [2.4, 15, 14, 0.5]],
	[[0, -15, 14, 0.4], [1, 19, 11, 0.4], [2.1, -19, 10, 0.5]],
	[[0, 15, 14, 0.3], [0.8, -19, 11, 0.4], [2, 17, 13, 0.4]],
	[[0, -15, 14, 0.3], [0.7, 19, 11, 0.4, 0.8], [1.8, -18, 12, 0.4]],
	[[0, 16, 13, 0.3], [0.2, -18, 11, 0.4, 0.9], [1.2, 5, 18, 0.4], [1.9, -19, 9, 0.4]]
].flatMap((list, w) => list.map(([at, ...rest]) => [w * STAGE + at, w + 1, ...rest]));
// One node per wave: when the ship passes it, where from the ship, and the way it slides.
const NODES = [[2.6, 5, 5, 10, -5], [2.9, -7, 5, -9, 6], [2.3, 6, 4, 10, 5], [2.8, -6, 6, -10, 3], [2.8, 6, 5, 9, 6], [3, 0, 8, 7, 9]].map(([t, ...rest], w) => [w * STAGE + t, ...rest]);
export const PICKUPS = [['REPAIR', 8.9], ['MULTI', 11.3], ['SHIELD', 16.8], ['REPAIR', 28.2]];

const hypot = Math.hypot;
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

export function simulate() {
	let solved = null;
	const samples = [];
	const nodes = NODES.map(([t, dx, dy, ox, oy], id) => {
		const slot = beside(t, dx, dy);
		const far = 14 / hypot(ox, oy);
		return { id, slot: { x: slot.x - ox * far, y: slot.y - oy * far }, x: slot.x, y: slot.y, locked: null, taken: false, track: [] };
	});
	const hostiles = ARRIVALS.map(([at, wave, dx, dy, first, blink], id) => ({
		id, at, wave, threat: threatForWave(wave), until: wave * STAGE, ...beside(at, dx, dy), blink: blink ? at + blink : null,
		health: threatForWave(wave).health, cooldown: first, seenFor: 0, hit: null, turning: null, green: null, node: null,
		angle: id * 2, orbit: 5 + ((id * 7) % 4), turn: 0, track: []
	}));
	const bolts = [];
	const player = { turn: 0, cooldown: 0, health: 100, shield: 0, shieldUntil: -1, multiUntil: -1 };
	const got = PICKUPS.map(() => null);

	for (let step = 0; step <= Math.round(LAP / DT); step++) {
		const t = step * DT;
		const p = flight(t);

		// Aim at the nearest hostile on screen, a little ahead of it, as a player does.
		let target = null, near = 16;
		for (const h of hostiles) {
			const d = hypot(h.x - p.x, h.y - p.y);
			if (t >= h.at && t < h.until - SKIP && h.turning === null && d < near) { near = d; target = h; }
		}
		let want = p.dir[0] || p.dir[1] ? Math.atan2(p.dir[0], p.dir[1]) : player.turn;
		if (target) {
			target.seenFor += DT;
			const ahead = near / RULES.laserSpeed;
			want = Math.atan2(target.x + (target.vx ?? 0) * ahead - p.x, target.y + (target.vy ?? 0) * ahead - p.y);
			// The hand is never exact, and settles.
			want += 0.22 * Math.sin(t * 9 + target.id) * Math.exp(-1.6 * target.seenFor);
		}
		player.turn += wrap(want - player.turn) * (1 - Math.exp(-18 * DT));

		player.cooldown -= DT;
		if (target && target.seenFor > 0.2 && player.cooldown <= 0) {
			player.cooldown = RULES.shootCooldown;
			for (const side of t < player.multiUntil ? [-0.5, 0.5] : [0]) {
				const a = player.turn + (side * Math.PI) / 180;
				const v = { x: Math.sin(a), y: Math.cos(a) };
				bolts.push({ mine: true, from: t, until: t + RULES.laserLife, x: p.x + v.x * 1.5 + v.y * side * 0.5, y: p.y + v.y * 1.5 - v.x * side * 0.5, vx: v.x * RULES.laserSpeed, vy: v.y * RULES.laserSpeed, turn: a });
			}
		}

		for (const h of hostiles) {
			if (t < h.at || t >= h.until) continue;
			const dx = p.x - h.x, dy = p.y - h.y, d = hypot(dx, dy);
			if (h.green !== null) {
				const n = h.node, gx = n.x - h.x, gy = n.y - h.y, gap = hypot(gx, gy);
				if (!h.arrived && gap > h.orbit + 0.3) {
					h.x += (gx / gap) * RULES.satelliteSpeed * DT;
					h.y += (gy / gap) * RULES.satelliteSpeed * DT;
					h.turn += wrap(Math.atan2(gx, gy) - h.turn) * 0.3;
				} else {
					if (!h.arrived) { h.arrived = true; h.angle = Math.atan2(-gy, -gx); }
					h.angle += RULES.orbitSpeed * DT;
					h.x = n.x + Math.cos(h.angle) * h.orbit;
					h.y = n.y + Math.sin(h.angle) * h.orbit;
					h.turn += wrap(-h.angle - h.turn) * 0.2;
				}
			} else if (h.turning !== null) {
				h.turn += 10 * DT;
				if (t - h.turning >= RULES.convertTime) {
					h.green = t;
					h.node = nodes[h.wave - 1];
				}
			} else {
				if (h.blink !== null && t >= h.blink) {
					h.blink = null;
					Object.assign(h, beside(t, h.x < p.x ? 11 : -11, 7));
				}
				const speed = RULES.hostileSpeed * h.threat.speedMul;
				h.vx = (dx / d) * speed;
				h.vy = (dy / d) * speed;
				h.x += h.vx * DT;
				h.y += h.vy * DT;
				h.turn = Math.atan2(dx, dy);
				h.cooldown -= DT;
				if (h.cooldown <= 0 && !skipping(t)) {
					h.cooldown = h.threat.shootInterval + 0.5;
					for (let k = 0; k < h.threat.volley; k++) {
						const turn = h.turn + (h.threat.volley > 1 ? (k / (h.threat.volley - 1) - 0.5) * h.threat.spreadRad : 0);
						const fast = RULES.laserSpeed * 0.5 * h.threat.laserSpeedMul;
						bolts.push({ mine: false, from: t, until: t + RULES.hostileLaserLife, x: h.x, y: h.y, vx: Math.sin(turn) * fast, vy: Math.cos(turn) * fast, turn, threat: h.threat });
					}
				}
			}
		}

		for (const b of bolts) {
			if (t >= b.until) continue;
			b.track ??= [];
			if (!b.mine && b.threat.homing) {
				const want_ = Math.atan2(p.x - b.x, p.y - b.y), fast = hypot(b.vx, b.vy);
				b.turn += wrap(want_ - b.turn) * Math.min(1, b.threat.homing * DT);
				b.vx = Math.sin(b.turn) * fast;
				b.vy = Math.cos(b.turn) * fast;
			}
			b.x += b.vx * DT;
			b.y += b.vy * DT;
			if (b.mine) {
				const h = hostiles.find((h) => t >= h.at && t < h.until && h.turning === null && hypot(h.x - b.x, h.y - b.y) < 0.3 + RULES.hostileRadius + 1);
				if (h) {
					b.until = t;
					h.health -= RULES.laserDamage;
					if (h.health > 0) h.hit = t;
					else h.turning = t;
				}
			} else if (hypot(p.x - b.x, p.y - b.y) < 1.4) {
				b.until = t;
				if (t >= player.shieldUntil) player.health -= b.threat.damage;
			}
		}

		PICKUPS.forEach(([name, at], i) => {
			if (got[i] !== null || t < at) return;
			got[i] = t;
			if (name === 'SHIELD') { player.shieldUntil = t + 12; player.health = Math.min(100, player.health + 50); }
			if (name === 'MULTI') player.multiUntil = t + 10;
			if (name === 'REPAIR') player.health = Math.min(100, player.health + 25);
		});

		let align = null;
		for (const n of nodes) {
			const gap = hypot(n.x - n.slot.x, n.y - n.slot.y);
			n.near = n.locked === null && hypot(n.x - p.x, n.y - p.y) < 14;
			if (n.near) {
				const k = 1 - Math.exp(-RULES.alignRate * DT);
				n.x += (n.slot.x - n.x) * k;
				n.y += (n.slot.y - n.y) * k;
				align = Math.max(align ?? 0, 1 - (gap - RULES.lockGap) / 32);
				if (gap < RULES.lockGap) { n.locked = t; if (n.id === WAVES - 1) solved = t; }
			}
			n.align = Math.min(1, Math.max(0, 1 - (gap - RULES.lockGap) / 6));
		}

		if (step % EVERY === 0) {
			let danger = Infinity;
			for (const h of hostiles) {
				h.track.push({ x: h.x, y: h.y, turn: h.turn, health: h.health });
				if (t >= h.at && t < h.until && h.turning === null) danger = Math.min(danger, hypot(h.x - p.x, h.y - p.y));
			}
			for (const n of nodes) n.track.push({ x: n.x, y: n.y, near: n.near, align: n.align, locked: n.locked !== null });
			for (const b of bolts) if (t < b.until || !b.done) { b.track.push({ t, x: b.x, y: b.y, turn: b.turn }); b.done = t >= b.until; }
			samples.push({
				t, wave: waveAt(t), x: p.x, y: p.y, turn: player.turn, health: player.health, shield: t < player.shieldUntil,
				// The same sum GameWorld.svelte gives the music.
				threat: Math.min(1, Math.max(0, (55 - danger) / 43)), align
			});
		}
	}
	return { solved, samples, hostiles, nodes, bolts, pickups: PICKUPS.map(([name, at], i) => ({ name, at: got[i], ...flight(at) })) };
}
