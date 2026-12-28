// Runs inside the game's page (dev server), through the game's own modules.
// It sets up a moment of play and flies the ship. The game does the rest.

const [{ gameState }, { world, getPlayerFrame, sphereDirection }, { inputState }, { generatePuzzleNodes }, { threatForWave }, { sfx }, socket] = await Promise.all([
	import('/src/lib/stores/gameState.svelte.ts'),
	import('/src/lib/game/world.ts'),
	import('/src/lib/stores/inputState.svelte.ts'),
	import('/src/lib/game/procedural.ts'),
	import('/src/lib/game/threat.ts'),
	import('/src/lib/audio/sfx.ts'),
	import('/src/lib/stores/socketClient.ts')
]);

const V = (p) => world.player.position.clone().set(p.x, p.y, p.z);
const plain = (v) => ({ x: v.x, y: v.y, z: v.z });

/**
 * One wave with a single node left to align. `s` gives everything in surface
 * units from the point above that node: east, then north.
 */
export function stage(s) {
	const nodes = generatePuzzleNodes(s.wave);
	// It starts above its place, so it stays under the ships while it settles.
	const last = nodes.filter((n) => n.wave === s.wave).sort((a, b) => b.targetPosition.length() - a.targetPosition.length())[0];
	const up = last.targetPosition.clone().normalize();
	const north = V({ x: 0, y: 1, z: 0 });
	north.addScaledVector(up, -north.dot(up)).normalize();
	const east = north.clone().cross(up).normalize();
	const at = ([x, y0], y = y0 + (s.shift ?? 0)) => up.clone().multiplyScalar(100).addScaledVector(east, x).addScaledVector(north, y).normalize().multiplyScalar(100);

	for (const n of nodes) {
		n.connected = n !== last;
		if (n.connected) n.position.copy(n.targetPosition);
	}
	last.position.copy(last.targetPosition).addScaledVector(east, s.gap[0]).addScaledVector(north, s.gap[1]).addScaledVector(up, s.gap[2] ?? 0);

	const threat = threatForWave(s.wave);
	const zero = { x: 0, y: 0, z: 0 };
	const npcs = s.hostiles.map(([x, y, cooldown], i) => ({
		id: `clip${s.wave}_${i}`, position: plain(at([x, y])), velocity: zero, rotation: zero, radius: 1.2,
		health: threat.health, maxHealth: threat.health, shootCooldown: cooldown, destroyed: false, converted: false,
		conversionProgress: 0, targetNodeId: null, orbitAngle: i * 2, orbitDistance: 6 + i * 0.5, hintTimer: 60, hintData: null,
		blinkTimer: threat.blinkInterval > 0 ? 1.2 + i : undefined
	}));
	const powerUps = s.powerUps.map(([type, x, y], i) => ({ id: `clipp${s.wave}_${i}`, position: plain(at([x, y])), type, radius: 0.8, collected: false, bobPhase: i }));
	// No rock over the ships.
	const lanes = s.ships.flatMap((ship) => [ship.from, ...ship.path]).map((p) => at(p));
	return {
		wave: s.wave,
		clear: world.asteroids.filter((a) => lanes.some((l) => l.distanceTo(a.position) < a.radius + 7)).map((a) => a.id),
		radius: last.targetPosition.length(),
		nodes: nodes.map((n) => ({ ...n, position: plain(n.position), targetPosition: plain(n.targetPosition) })),
		npcs, powerUps,
		players: s.ships.map((ship) => ({ position: plain(at(ship.from)), path: ship.path.map((p) => plain(at(p))), score: ship.score, health: ship.health })),
		north: plain(north)
	};
}

let path = [];

/** Puts a set-up moment into this page's world. `me` is the ship it flies. */
export function apply(m, me) {
	const p = m.players[me];
	const live = (e) => ({ ...e, position: V(e.position), velocity: V(e.velocity ?? { x: 0, y: 0, z: 0 }), rotation: world.player.rotation.clone().set(0, 0, 0) });
	world.npcs = m.npcs.map(live);
	world.lasers = [];
	world.asteroids = world.asteroids.filter((a) => !m.clear.includes(a.id));
	const rest = world.powerUps.filter((u) => !u.id.startsWith('clip'));
	world.powerUps = [...rest, ...m.powerUps.map((u) => ({ ...u, position: V(u.position) }))];
	world.puzzleNodes = m.nodes.map((n) => ({ ...n, position: V(n.position), targetPosition: V(n.targetPosition) }));
	world.player.position.copy(V(p.position));
	const up = V(p.position).normalize();
	world.playerUp.copy(V(m.north)).addScaledVector(up, -V(m.north).dot(up)).normalize();
	world.player.speed = 12;
	world.player.health = gameState.health = p.health;
	world.player.damageCooldownUntil = 0;
	gameState.score = p.score;
	gameState.wave = m.wave;
	gameState.fragmentUnlockedForWave = m.wave; // no fragment card over the clip
	gameState.puzzleSolved = false;
	gameState.activeBuffs = [];
	gameState.shieldHealth = 0;
	gameState.hints = [];
	gameState.latestHint = null;
	gameState.pickupNotifications = [];
	path = p.path.map(V);
}

/** Flies: follow the path, shoot the nearest hostile, keep off their hulls. */
let aim = 0, before = performance.now();
function fly(now) {
	const dt = Math.min(0.1, (now - before) / 1000 || 0);
	before = now;
	requestAnimationFrame(fly);
	if (gameState.phase !== 'playing' || !path.length) return;
	const me = world.player.position;
	const local = (to) => {
		const { dx, dy, dz, dist } = sphereDirection(me, to);
		const { east, north } = getPlayerFrame(me);
		return [dx * east.x + dy * east.y + dz * east.z, dx * north.x + dy * north.y + dz * north.z, dist];
	};
	if (path.length > 1 && local(path[0])[2] < 2) path.shift();
	let [mx, my, left] = local(path[0]);
	const k = path.length === 1 ? Math.min(1, left / 3) : 1;
	mx = (mx / (left || 1)) * k; my = (my / (left || 1)) * k;

	let best = null, near = 30;
	for (const n of world.npcs) {
		if (n.destroyed || n.converted || n.conversionProgress > 0) continue;
		const [x, y, d] = local(n.position);
		if (d < 8) { mx -= (x / d) * (8 - d) * 0.4; my -= (y / d) * (8 - d) * 0.4; }
		if (d < near) { near = d; best = [x, y, n]; }
	}
	const size = Math.hypot(mx, my);
	inputState.moveX = size > 1 ? mx / size : mx;
	inputState.moveY = size > 1 ? my / size : my;

	let want = Math.atan2(my, mx);
	if (best) {
		// Lead the target by the bolt's flight time, less what the ship adds.
		const t = near / 35, n = best[2], { east, north } = getPlayerFrame(me);
		want = Math.atan2(best[1] + n.velocity.dot(north) * t, best[0] + n.velocity.dot(east) * t);
	}
	const turn = Math.atan2(Math.sin(want - aim), Math.cos(want - aim));
	aim += turn * (1 - Math.exp(-16 * dt));
	inputState.aimX = Math.cos(aim) * 0.6;
	inputState.aimY = Math.sin(aim) * 0.6;
	inputState.shooting = !!best && near < 26 && Math.abs(turn) < 0.12;
}
requestAnimationFrame(fly);

/** What the game played and how the music felt, for the home page's sound. */
export const heard = { events: [], moods: [] };
for (const name of ['shoot', 'enemyShoot', 'hit', 'convert', 'damage', 'pickup', 'nodeLock', 'blink', 'waveAdvance', 'victory']) {
	const play = sfx[name];
	sfx[name] = (...args) => { heard.events.push([Date.now(), name]); return play.apply(sfx, args); };
}
const update = sfx.music.update;
sfx.music.update = (m) => {
	heard.moods.push([Date.now(), gameState.wave, m.threat, m.align, m.health]);
	update(m);
};

/** Joins a room the way an invite link does. */
export function join(room) {
	gameState.phase = 'lobby';
	gameState.mode = 'multiplayer';
	socket.connectToServer(room);
}

export { gameState, world, socket };
