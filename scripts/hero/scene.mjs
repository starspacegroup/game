// @ts-nocheck: a drawing script; src/lib/hero.test.ts holds its rules.
// The home page hero: 30 s of the game as it is really played, seen from above
// with the ship fixed in the middle, looping with no seam. What it shows must
// stay true to the game: a wave 1 hostile takes two hits, a converted ship goes
// to work a node, a node slides into its slot while the player is near, and
// asteroids are scenery that nothing breaks.

import { SHIP } from './ship.mjs';

export const LAP = 30;
export const TILE = 300;
const W = 600, H = 460, CX = 300, CY = 245;
const STEP = 0.2;
const GREEN = '#00ff88', BLUE = '#4488ff', RED = '#e0533d', CYAN = '#00ffcc', GOLD = '#ffcc44';
const FONT = `font-family="'Courier New',monospace"`;

const times = Array.from({ length: Math.round(LAP / STEP) + 1 }, (_, i) => i * STEP);
const n = (v) => +v.toFixed(1);
const mod = (v, m) => ((v % m) + m) % m;
const clamp = (v) => Math.min(1, Math.max(0, v));
const ease = (v) => v * v * (3 - 2 * v);
const lerp = (a, b, k) => a + (b - a) * k;
const window_ = (t, from, to, rise = 0.2, fall = rise) => clamp((t - from) / rise) * clamp((to - t) / fall);

function path(points, t, shape = ease) {
	const i = points.findIndex(([at]) => at >= t);
	if (i <= 0) return i === 0 ? points[0][1] : points[points.length - 1][1];
	const [a, va] = points[i - 1], [b, vb] = points[i];
	return lerp(va, vb, shape((t - a) / (b - a)));
}

// ── The flight ──────────────────────────────────────────────────────
// How far the ship has flown. One lap is a whole number of ground tiles.
const NORTH = [[0, 0], [3, 240], [9, 640], [12, 900], [15, 1200], [16.5, 1330], [20.5, 1400], [23, 1650], [30, 2400]];
const EAST = [[0, 0], [4, -30], [9, 40], [12, 70], [15, -20], [17, -50], [20.5, -40], [24, 50], [27, 20], [30, 0]];
const DISTANCE = NORTH[NORTH.length - 1][1];
const camY = (t) => path(NORTH, t, (k) => k);
const camX = (t) => path(EAST, t);

/** Screen position of something fixed to the world. */
export function onWorld(x, y, t) {
	const north = mod(y - camY(mod(t, LAP)) + DISTANCE / 2, DISTANCE) - DISTANCE / 2;
	return { x: CX + x - camX(mod(t, LAP)), y: CY - north, seen: Math.abs(north) < 420 ? 1 : 0 };
}
/** A world point that is at screen offset (dx, dy) from the ship at time `at`. */
const placeAt = (at, dx, dy) => [camX(at) + dx, camY(at) - dy];

const centre = { x: CX, y: CY };
/** Which way the ship points, in degrees clockwise from up: it aims where it shoots. */
const AIM = [[0, 0], [3, 0], [3.8, -55], [5.6, -55], [6.4, 48], [8.4, 48], [9.6, 0], [14.8, 0], [15.6, 65], [17.2, 65], [18, 0], [22.6, 0], [23.4, -125], [25.4, -125], [26.2, 115], [27.8, 115], [29, 0], [30, 0]];
export const heading = (t) => path(AIM, mod(t, LAP));

const animate = (attr, values, dur = LAP) =>
	`<animate attributeName="${attr}" dur="${dur}s" repeatCount="indefinite" values="${values.join(';')}"/>`;

/** A group that follows `at(t)` -> {x, y, scale, turn, seen}. */
function sprite(shape, at) {
	const states = times.map((t) => at(t === LAP ? 0 : t));
	const move = (type, values) =>
		`<animateTransform attributeName="transform" type="${type}" additive="sum" dur="${LAP}s" repeatCount="indefinite" values="${values.join(';')}"/>`;
	let out = move('translate', states.map((s) => `${n(s.x)} ${n(s.y)}`));
	if (states.some((s) => s.turn)) out += move('rotate', states.map((s) => n(s.turn ?? 0)));
	if (states.some((s) => (s.scale ?? 1) !== 1)) out += move('scale', states.map((s) => (s.scale ?? 1).toFixed(2)));
	return `<g opacity="0">${out}${animate('opacity', states.map((s) => +(s.seen ?? 1).toFixed(2)))}${shape}</g>`;
}

/** Shown while `seen(t)`; does not move. */
const shown = (shape, seen) => {
	const values = times.map((t) => +seen(t === LAP ? 0 : t).toFixed(2));
	return `<g opacity="0">${animate('opacity', values)}${shape}</g>`;
};

// ── Ships, bolts, bursts ────────────────────────────────────────────
const cone = (light, dark, edge) =>
	`<path d="M0 -20L12 12L0 8Z" fill="${light}"/><path d="M0 -20L-12 12L0 8Z" fill="${dark}"/>` +
	`<path d="M0 -20L12 12L0 16L-12 12Z" fill="none" stroke="${edge}" stroke-width="1.2"/>` +
	`<path d="M-21 6H-9M9 6H21" stroke="${edge}" stroke-width="4"/>`;
const hostileShape = cone(RED, '#9c3425', '#ff6a50');
const allyShape =
	cone('#21d79a', '#0b8a63', CYAN) +
	`<circle r="5" fill="${CYAN}" opacity="0.8"/><ellipse cy="9" rx="17" ry="6" fill="none" stroke="#00ffaa" stroke-width="2" opacity="0.5"/>`;

const facing = (from, to) => (Math.atan2(to.x - from.x, from.y - to.y) * 180) / Math.PI;

/** A dashed bolt from a to b that lands at `lands`. */
function bolt(lands, a, b, colour, side = 0) {
	const at = lands - 0.4;
	const from = a(at), to = b(lands);
	const turn = facing(from, to);
	const off = { x: side * Math.cos((turn * Math.PI) / 180), y: side * Math.sin((turn * Math.PI) / 180) };
	return sprite(`<path d="M0 -13V13" stroke="${colour}" stroke-width="4" stroke-dasharray="8 3"/>`, (t) => {
		const k = clamp((t - at) / 0.4);
		return { x: lerp(from.x, to.x, k) + off.x, y: lerp(from.y, to.y, k) + off.y, turn, seen: t > at && t < lands ? 1 : 0 };
	});
}

const burst = (at, where, colour, size = 14) =>
	sprite(`<circle r="${size}" fill="none" stroke="${colour}" stroke-width="2.5"/>`, (t) => {
		const k = clamp((t - at) / 0.6), p = where(Math.max(at, t));
		return { x: p.x, y: p.y, scale: 0.3 + 1.4 * ease(k), seen: t >= at && t < at + 0.6 ? 1 - k : 0 };
	});

const popup = (at, where, text) =>
	sprite(`<text text-anchor="middle" ${FONT} font-size="17" font-weight="bold" fill="${GREEN}">${text}</text>`, (t) => {
		const k = clamp((t - at) / 1), p = where(Math.max(at, t));
		return { x: p.x, y: p.y - 20 - 24 * k, seen: t >= at && t < at + 1 ? 1 - k * k : 0 };
	});

// ── Nodes ───────────────────────────────────────────────────────────
const nodeShape = (colour) =>
	`<path d="M0 -15L13 -8V8L0 15L-13 8V-8Z" fill="${colour}"/><path d="M0 -15V15M-13 -8L13 8M13 -8L-13 8" stroke="#000" stroke-opacity="0.25"/>` +
	`<path d="M0 -26L23 -13V13L0 26L-23 13V-13ZM0 -26L13 8H-13ZM0 26L13 -8H-13Z" fill="none" stroke="${colour}" stroke-opacity="0.55"/>`;

const LOCK = 20.4;
/** The node being solved. It starts off its slot and slides in while the ship is near. */
const nodeAt = (t) => {
	const k = ease(clamp((t - 17) / (LOCK - 17)));
	const [x, y] = placeAt(19, -10, -125);
	const p = onWorld(x + 55 * k, y - 20 * k, t);
	return p;
};

function node() {
	const unlocked = sprite(nodeShape(GOLD), (t) => ({ ...nodeAt(t), seen: t < LOCK || t > 28 ? nodeAt(t).seen : 0 }));
	const locked = sprite(nodeShape('#7fa6c8'), (t) => ({ ...nodeAt(t), seen: t >= LOCK && t <= 28 ? nodeAt(t).seen : 0 }));
	const ring = sprite(`<circle r="34" fill="none" stroke="${CYAN}" stroke-width="3"/>`, (t) => ({
		...nodeAt(t),
		scale: lerp(1.7, 1, clamp((t - 17) / (LOCK - 17))),
		seen: window_(t, 16.6, LOCK)
	}));
	const [sx, sy] = placeAt(19, 45, -105);
	const slot = sprite(`<circle r="4" fill="none" stroke="${GOLD}" stroke-dasharray="2 2"/>`, (t) => ({
		...onWorld(sx, sy, t),
		seen: window_(t, 16.6, LOCK) * 0.8
	}));
	return slot + unlocked + locked + ring + burst(LOCK, nodeAt, BLUE, 34) + popup(LOCK, nodeAt, 'NODE ALIGNED');
}

// ── A hostile: flies in, shoots, takes two hits, turns, goes to work ──
function hostile({ path: route, fires, hits, slot = 0, stays = false, spread = 0 }) {
	const [first, turned] = hits;
	const red = (t) => ({
		x: path(route.map(([at, x]) => [at, x]), t, (k) => k),
		y: path(route.map(([at, , y]) => [at, y]), t, (k) => k)
	});
	const from = route[0][0];
	const redSeen = (t) => (t >= from && t < turned + 0.5 ? clamp((t - from) / 0.3) : 0);
	const hullBar = `<rect x="-18" y="-32" width="36" height="4" fill="#330800"/><rect x="-18" y="-32" width="12" height="4" fill="#ff5522"/>`;

	// Converted: it leaves for the node and orbits it, still working, until it is done.
	const conversionSpot = red(turned);
	const [wx, wy] = [conversionSpot.x - CX + camX(turned), camY(turned) - (conversionSpot.y - CY)];
	const where = (t) => onWorld(wx, wy, t);
	const green = (t) => {
		const start = where(t);
		if (!stays) {
			// Other nodes are off the screen: it flies away to one.
			const k = clamp((t - turned - 0.5) / 2.2);
			return { x: start.x + (slot % 2 ? 260 : -200) * ease(k), y: start.y - 420 * k, seen: t >= turned + 0.5 && t < turned + 2.7 ? 1 : 0 };
		}
		const a = (t / LAP) * 2 * Math.PI * 7 + slot * Math.PI;
		const node_ = nodeAt(t);
		const orbit = { x: node_.x + 52 * Math.cos(a), y: node_.y + 40 * Math.sin(a) };
		const k = ease(clamp((t - turned - 0.5) / 3));
		const leave = clamp((t - LOCK - 0.6) / 2.4);
		const x = lerp(start.x, orbit.x, k) + (slot ? 300 : -300) * ease(leave);
		const y = lerp(start.y, orbit.y, k) - 260 * leave;
		return { x, y, seen: t >= turned + 0.5 && t < LOCK + 3 && node_.seen + where(t).seen > 0 ? 1 : 0 };
	};
	const greenTurned = sprite(allyShape, (t) => {
		const p = green(t), q = green(t + 0.1);
		return { ...p, turn: n(facing(p, q)) };
	});

	const link = stays
		? shown(
				(() => {
					const values = times.map((t) => {
						const p = green(t === LAP ? 0 : t), q = nodeAt(t === LAP ? 0 : t);
						return `M${n(p.x)} ${n(p.y)}L${n(q.x)} ${n(q.y)}`;
					});
					return `<path d="${values[0]}" fill="none" stroke="${GREEN}" stroke-width="1.5" stroke-opacity="0.55">${animate('d', values)}</path>`;
				})(),
				(t) => window_(t, turned + 3.4, LOCK)
			)
		: '';

	const sides = spread ? [-spread, spread] : [0];
	return (
		link +
		sprite(hostileShape, (t) => ({ ...red(t), turn: n(facing(red(t), centre)), seen: redSeen(t) })) +
		sprite(hullBar, (t) => ({ ...red(t), seen: t >= first && t < turned ? 1 : 0 })) +
		sprite(
			`<path d="M0 -24L17 -17L24 0L17 17L0 24L-17 17L-24 0L-17 -17Z" fill="none" stroke="#aaff00" stroke-width="4" stroke-dasharray="10 5"/>`,
			(t) => ({ ...red(t), turn: n((t - turned) * 300), seen: window_(t, turned, turned + 0.6, 0.1) })
		) +
		greenTurned +
		fires.map((at) => bolt(at, red, () => centre, '#ff5a3c') + burst(at, () => centre, BLUE, 16)).join('') +
		hits.map((at) => sides.map((s) => bolt(at, () => centre, red, '#7dffc0', s)).join('') + burst(at, red, GREEN)).join('') +
		popup(first, red, '+5') +
		popup(turned, red, '+25')
	);
}

// ── Scenery and pickups ─────────────────────────────────────────────
function asteroid(at, dx, dy, r) {
	const [x, y] = placeAt(at, dx, dy);
	const s = (v) => n(v * r);
	const shape =
		`<path d="M0 ${s(-1)}L${s(0.9)} ${s(-0.45)}L${s(0.85)} ${s(0.55)}L${s(0.05)} ${s(1)}L${s(-0.9)} ${s(0.45)}L${s(-0.85)} ${s(-0.55)}Z" fill="#1d1e1c"/>` +
		`<path d="M0 ${s(-1)}L${s(0.45)} ${s(0.25)}L${s(-0.55)} ${s(0.2)}Z" fill="#383932"/>` +
		`<path d="M${s(0.45)} ${s(0.25)}L${s(0.05)} ${s(1)}L${s(-0.55)} ${s(0.2)}Z" fill="#2a2b27"/>` +
		`<path d="M0 ${s(-1)}L${s(0.9)} ${s(-0.45)}L${s(0.45)} ${s(0.25)}Z" fill="#2c2d29"/>`;
	return sprite(shape, (t) => ({ ...onWorld(x, y, t), turn: n(18 * Math.sin((t / LAP) * 2 * Math.PI * 2 + r)) }));
}

const PICKUP = { SHIELD: { colour: BLUE, at: 10.6 }, MULTI: { colour: '#ff44ff', at: 14.2 }, REPAIR: { colour: '#44ff44', at: 28.3 } };

function pickup(name) {
	const { colour, at } = PICKUP[name];
	const [x, y] = placeAt(at, 0, 0);
	const where = (t) => onWorld(x, y, t);
	const shape =
		`<circle r="21" fill="${colour}" fill-opacity="0.12"/><path d="M0 -12L11 -4L7 11H-7L-11 -4Z" fill="${colour}" fill-opacity="0.75"/>` +
		`<ellipse rx="25" ry="8" fill="none" stroke="${colour}" stroke-opacity="0.5" transform="rotate(-18)"/>` +
		`<rect x="14" y="-13" width="66" height="24" rx="6" fill="${colour}" fill-opacity="0.16" stroke="${colour}" stroke-opacity="0.6"/>` +
		`<text x="47" y="4" text-anchor="middle" ${FONT} font-size="12" font-weight="bold" fill="${colour}">${name}</text>`;
	return sprite(shape, (t) => ({ ...where(t), seen: t < at || t > at + 8 ? where(t).seen : 0 })) + burst(at, () => centre, colour, 22);
}

// ── Ground, ship, HUD ───────────────────────────────────────────────
function ground() {
	let seed = 11;
	const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	const at = () => n(12 + rand() * (TILE - 24));
	const dots = Array.from({ length: 90 }, () => `<circle cx="${at()}" cy="${at()}" r="${(0.6 + rand()).toFixed(1)}" opacity="${(0.15 + rand() * 0.45).toFixed(2)}"/>`).join('');
	const squares = Array.from({ length: 9 }, () => {
		const x = at(), y = at(), s = n(6 + rand() * 9);
		return `<rect x="${x}" y="${y}" width="${s}" height="${s}" opacity="0.14"/>`;
	}).join('');
	const moves = times.map((t) => `${n(-camX(t))} ${n(camY(t))}`);
	return (
		`<pattern id="g" width="${TILE}" height="${TILE}" patternUnits="userSpaceOnUse">` +
		`<path d="M0 .5H${TILE}M.5 0V${TILE}" stroke="#1a3366" stroke-opacity="0.45"/><g fill="#9fc4e8">${dots}${squares}</g></pattern>` +
		`<g id="ground"><animateTransform attributeName="transform" type="translate" dur="${LAP}s" repeatCount="indefinite" values="${moves.join(';')}"/>` +
		`<rect x="${-TILE}" y="${-DISTANCE - TILE}" width="${W + 2 * TILE}" height="${DISTANCE + H + 2 * TILE}" fill="url(#g)"/></g>`
	);
}

const HEALTH = [[0, 100], [4.6, 100], [4.7, 85], [7.4, 85], [7.5, 70], [10.6, 70], [10.9, 100], [24, 100], [24.1, 85], [28.3, 85], [28.7, 100], [30, 100]];

function player() {
	const craft = sprite(
		`<image href="${SHIP}" x="-27" y="-27" width="54" height="54"/>`,
		(t) => ({ ...centre, turn: n(heading(t)) })
	);
	const bar = sprite(`<rect width="56" height="4" fill="#44ddaa"/>`, (t) => ({ x: CX - 28, y: CY - 48, seen: path(HEALTH, t) > 99 ? 1 : 0 })) +
		[85, 70].map((h) => sprite(`<rect width="56" height="4" fill="#173a2e"/><rect width="${n(56 * h / 100)}" height="4" fill="#44ddaa"/>`, (t) => ({ x: CX - 28, y: CY - 48, seen: Math.round(path(HEALTH, t)) === h ? 1 : 0 }))).join('');
	const label = `<text x="${CX}" y="${CY - 53}" text-anchor="middle" ${FONT} font-size="11" fill="#7fe8e0">Player</text>`;
	const shield = shown(
		`<circle cx="${CX}" cy="${CY}" r="40" fill="${BLUE}" fill-opacity="0.14" stroke="${BLUE}" stroke-opacity="0.6" stroke-width="2"/>`,
		(t) => window_(t, 10.6, 22.6, 0.3, 1.2)
	);
	return craft + label + bar + shield;
}

/** One text of a series, on screen from its time to the next one's. The last gives way to the first across the seam. */
function counter(steps, attrs) {
	return steps
		.map(([at, text], i) => {
			const next = i + 1 < steps.length ? steps[i + 1][0] : 29.6;
			const seen = i === 0 ? (t) => (t < next || t >= 29.6 ? 1 : 0) : (t) => (t >= at && t < next ? 1 : 0);
			return text === '' ? '' : shown(`<text ${attrs}>${text}</text>`, seen);
		})
		.join('');
}

function hud() {
	const label = (x, y, text, anchor = 'start') => `<text x="${x}" y="${y}" text-anchor="${anchor}" ${FONT} font-size="10" letter-spacing="2" fill="#7b93b8">${text}</text>`;
	const big = `${FONT} font-size="20" font-weight="bold" fill="${GREEN}"`;
	const score = counter([[0, 0], [5, 5], [5.6, 30], [7.6, 35], [8.2, 60], [14.2, 85], [16.2, 90], [16.8, 115], [24.6, 120], [25.2, 145], [27, 150], [27.6, 175]], `x="18" y="38" ${big}`);
	const sats = counter([[0, ''], [6.1, '◉ 1'], [8.7, '◉ 2'], [17.3, '◉ 3'], [25.7, '◉ 4'], [28.1, '◉ 5']], `x="582" y="66" text-anchor="end" ${FONT} font-size="15" fill="${GREEN}"`);
	const bar = sprite(`<rect width="90" height="4" fill="${BLUE}"/>`, (t) => ({ x: 80, y: 57, seen: t < LOCK || t >= 29.6 ? 1 : 0 })) +
		sprite(`<rect width="112" height="4" fill="${BLUE}"/>`, (t) => ({ x: 80, y: 57, seen: t >= LOCK && t < 29.6 ? 1 : 0 }));
	// The radar: the ship in the middle, nodes around it, the one being worked ringed.
	const dots = [[-22, -12], [18, -24], [26, 8], [-14, 20], [6, 26], [-30, 4]].map(([x, y]) => `<circle cx="${CX + x}" cy="${44 + y}" r="1.8" fill="${GOLD}"/>`).join('');
	const radar =
		`<circle cx="${CX}" cy="44" r="36" fill="#071022" fill-opacity="0.85" stroke="${BLUE}" stroke-opacity="0.35"/>` +
		dots + `<circle cx="${CX}" cy="44" r="2.8" fill="${CYAN}"/>` +
		counter([[0, '0/20 NODES'], [LOCK, '1/20 NODES']], `x="${CX}" y="92" text-anchor="middle" ${FONT} font-size="10" fill="${GOLD}"`) +
		sprite(`<circle r="4" fill="none" stroke="${GOLD}"/><circle r="1.8" fill="${GOLD}"/>`, (t) => {
			const p = nodeAt(t);
			const dx = (p.x - CX) / 14, dy = (p.y - CY) / 14, d = Math.max(1, Math.hypot(dx, dy) / 30);
			return { x: CX + dx / d, y: 44 + dy / d, seen: t < LOCK ? 1 : 0 };
		});
	// The arrow by the ship that points to the node.
	const pointer = sprite(`<path d="M0 -7L5 5H-5Z" fill="${CYAN}"/>`, (t) => {
		const p = nodeAt(t), a = Math.atan2(p.y - CY, p.x - CX);
		return { x: CX + 82 * Math.cos(a), y: CY + 82 * Math.sin(a), turn: n((a * 180) / Math.PI + 90), seen: window_(t, 9.5, 16.4) };
	});
	return pointer + radar + label(18, 18, 'SCORE') + label(582, 18, 'WAVE', 'end') + `<text x="582" y="38" text-anchor="end" ${big}>1</text>` +
		label(18, 62, 'PUZZLE') + `<rect x="80" y="57" width="420" height="4" fill="#16213f"/>` + bar + score + sats;
}

export function hero() {
	const hostiles =
		hostile({ path: [[1.5, 70, 40], [4.6, 165, 150], [5.6, 180, 165], [6.2, 190, 175]], fires: [4.6], hits: [5, 5.6], slot: 0, stays: true }) +
		hostile({ path: [[3.5, 650, 110], [7.2, 440, 130], [8.4, 420, 150], [9, 415, 155]], fires: [7.4], hits: [7.6, 8.2], slot: 1, stays: true }) +
		hostile({ path: [[13, 640, 120], [16, 470, 172], [17, 455, 180], [17.6, 450, 185]], fires: [], hits: [16.2, 16.8], slot: 1, spread: 5 }) +
		hostile({ path: [[21.5, 20, 450], [24.2, 160, 345], [25.4, 175, 335], [26, 180, 332]], fires: [24], hits: [24.6, 25.2], slot: 0 }) +
		hostile({ path: [[23, 640, 330], [26.6, 455, 320], [27.8, 440, 315], [28.4, 437, 313]], fires: [], hits: [27, 27.6], slot: 1 });

	// time it passes, offset from the ship then, size
	const rocks = [[1, -230, -60, 34], [2.5, 210, 40, 22], [6, -240, 90, 40], [8.5, 250, -30, 30], [11, -150, -90, 18], [13, 230, 60, 44], [15.5, -250, 20, 26], [19, 215, 70, 36], [19.5, -220, 95, 24], [22, -190, -50, 38], [24.5, 240, -100, 20], [27.5, -240, -40, 32]]
		.map((r) => asteroid(...r))
		.join('');

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">` +
		`<rect width="${W}" height="${H}" fill="#030615"/>` +
		ground() + rocks + node() + pickup('SHIELD') + pickup('MULTI') + pickup('REPAIR') + hostiles + player() + hud() +
		`</svg>\n`
	);
}

/** The same drawing frozen at `second`, for people who turn motion off. */
export function still(second) {
	const pick = (values, dur) => {
		const list = values.split(';');
		return list[Math.round((mod(second, dur) / dur) * (list.length - 1))];
	};
	let svg = hero();
	svg = svg.replace(/<g id="ground"><animateTransform [^>]*values="([^"]*)"\/>/, (_, values) => `<g id="ground" transform="translate(${pick(values, LAP)})">`);
	// Transforms first: they add up, in order, on the group that opens before them.
	svg = svg.replace(/<g opacity="0">((?:<animate(?:Transform)?\s[^>]*\/>)+)/g, (_, list) => {
		let transform = '', opacity = '0';
		for (const [, tag, attr, type, dur, values] of list.matchAll(/<(animate(?:Transform)?) attributeName="([\w-]+)"(?: type="(\w+)" additive="sum")? dur="([\d.]+)s" repeatCount="indefinite" values="([^"]*)"\/>/g)) {
			if (tag === 'animateTransform') transform += `${type}(${pick(values, +dur)})`;
			else if (attr === 'opacity') opacity = pick(values, +dur);
		}
		return `<g opacity="${opacity}" transform="${transform}">`;
	});
	// What is left animates one attribute of the element that holds it.
	return svg.replace(/(<(?:path|circle)(?:\s[^>]*?)?) ([\w-]+)="[^"]*"([^>]*)><animate attributeName="\2" dur="([\d.]+)s" repeatCount="indefinite" values="([^"]*)"\/>/g,
		(_, head, attr, tail, dur, values) => `${head} ${attr}="${pick(values, +dur)}"${tail}>`);
}
