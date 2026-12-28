// @ts-nocheck: a drawing script; src/lib/hero.test.ts holds its rules.
// The home page hero: sim.mjs plays all six waves, this draws it from above
// with the ship fixed in the middle, as an SVG that loops with no seam.

import { SHIP } from './ship.mjs';
import { simulate, flight, skipping, waveAt, LAP, SAMPLE, SAMPLES, DISTANCE, STAGE, SKIP, WAVES } from './sim.mjs';

export { LAP };
export const TILE = 600;
// Wider than any one screen shows: the page crops it around the ship.
const W = 960, H = 700, CX = W / 2, CY = H / 2;
const LAP_PX = TILE * Math.round((21.8 * DISTANCE) / TILE);
/** Pixels per game unit: about what the game's camera gives in this height. */
const U = LAP_PX / DISTANCE;
const GREEN = '#00ff88', BLUE = '#4488ff', CYAN = '#00ffcc', GOLD = '#ffcc44';
const FONT = `font-family="'Courier New',monospace"`;

const n = (v) => +v.toFixed(1);
const mod = (v, m) => ((v % m) + m) % m;
const clamp = (v) => Math.min(1, Math.max(0, v));
const mix = (a, b, k) => a + (b - a) * k;
const deg = (r) => (r * 180) / Math.PI;
const window_ = (t, from, to, rise = 0.2, fall = rise) => clamp((t - from) / rise) * clamp((to - t) / fall);
const times = Array.from({ length: SAMPLES }, (_, i) => i * SAMPLE);
const index = (t) => Math.min(SAMPLES - 1, Math.round(t / SAMPLE));

/** Set to a second to draw that moment instead of the film. */
let frozen = null;

// ── Tracks ──────────────────────────────────────────────────────────
/** The samples that cannot be left out: the rest lie on the line between them. */
export function keys(rows, tolerance) {
	const kept = [0];
	for (let a = 0; a < rows.length - 1; ) {
		// The slopes a line from `a` may have and still pass near every sample so far.
		const low = rows[a].map(() => -Infinity), high = rows[a].map(() => Infinity);
		let b = a;
		for (let c = a + 1; c < rows.length; c++) {
			const slope = rows[c].map((v, d) => (v - rows[a][d]) / (c - a));
			if (slope.some((v, d) => v < low[d] || v > high[d])) break;
			b = c;
			slope.forEach((v, d) => {
				low[d] = Math.max(low[d], v - tolerance / (c - a));
				high[d] = Math.min(high[d], v + tolerance / (c - a));
			});
		}
		kept.push(b);
		a = b;
	}
	return kept;
}

function timing(rows, tolerance, text) {
	const kept = keys(rows, tolerance);
	const at = kept.map((i) => +(i / (rows.length - 1)).toFixed(4)).join(';');
	return `dur="${LAP}s" repeatCount="indefinite" keyTimes="${at}" values="${kept.map((i) => text(rows[i])).join(';')}"`;
}
const still_ = (rows) => rows[index(frozen)];
const constant = (rows) => rows.every((r) => r.every((v, d) => v === rows[0][d]));

/** A group that follows `at(t, i)` -> {x, y, scale, turn, seen}. */
function sprite(shape, at) {
	const states = times.map((t, i) => at(t, i));
	const shown = states.map((s) => s.seen ?? 1);
	// Out of sight a thing holds still, so its track stays short.
	let last = states[Math.max(0, shown.findIndex((v) => v > 0))];
	states.forEach((s, i) => { if (shown[i] > 0 || shown[i - 1] > 0 || shown[i + 1] > 0) last = s; else states[i] = last; });
	const rows = {
		translate: states.map((s) => [n(s.x), n(s.y)]),
		rotate: states.map((s) => [n(s.turn ?? 0)]),
		scale: states.map((s) => [+(s.scale ?? 1).toFixed(2)])
	};
	if (frozen !== null) {
		const seen = shown[index(frozen)];
		return seen > 0
			? `<g opacity="${+seen.toFixed(2)}" transform="translate(${still_(rows.translate)}) rotate(${still_(rows.rotate)}) scale(${still_(rows.scale)})">${shape}</g>`
			: '';
	}
	if (constant(rows.rotate) && rows.rotate[0][0]) shape = `<g transform="rotate(${rows.rotate[0][0]})">${shape}</g>`;
	let out = '';
	for (const [type, tolerance] of [['translate', 0.6], ['rotate', 1.2], ['scale', 0.03]]) {
		if (type !== 'translate' && constant(rows[type])) continue;
		out += `<animateTransform attributeName="transform" type="${type}" additive="sum" ${timing(rows[type], tolerance, (r) => r.join(' '))}/>`;
	}
	return `<g opacity="0">${out}<animate attributeName="opacity" ${timing(shown.map((v) => [+v.toFixed(2)]), 0.03, (r) => r[0])}/>${shape}</g>`;
}

/** A path whose points move: `points(t, i)` -> numbers, `d` -> path data. */
function line(attrs, points, d) {
	const rows = times.map((t, i) => points(t, i).map(n));
	if (frozen !== null) return `<path ${attrs} d="${d(still_(rows))}"/>`;
	return `<path ${attrs} d="${d(rows[0])}"><animate attributeName="d" ${timing(rows, 0.8, d)}/></path>`;
}

/** Screen position of something at (x, y) in the world. */
export function onWorld(x, y, t) {
	const p = flight(mod(t, LAP));
	const north = (mod(y - p.y + DISTANCE / 2, DISTANCE) - DISTANCE / 2) * U;
	const east = (x - p.x) * U;
	return { x: CX + east, y: CY - north, seen: Math.abs(north) < H / 2 + 90 && Math.abs(east) < W / 2 + 90 ? 1 : 0 };
}

// ── Shapes ──────────────────────────────────────────────────────────
const cone = (light, dark, edge) =>
	`<path d="M0 -20L12 14L0 10Z" fill="${light}"/><path d="M0 -20L-12 14L0 10Z" fill="${dark}"/>` +
	`<path d="M0 -23L14 16L0 20L-14 16Z" fill="none" stroke="${edge}" stroke-opacity="0.7"/>` +
	`<path d="M-25 5H-9M9 5H25" stroke="${edge}" stroke-width="5"/>`;
const RED_SHIP = cone('#e0533d', '#9c3425', '#ff6a50');
const TURNING_SHIP = cone('#b5d25a', '#7c9440', '#ccff00');
const GREEN_SHIP = cone('#21d79a', '#0b8a63', CYAN) + `<circle r="6" fill="${CYAN}" opacity="0.8"/><ellipse cy="10" rx="20" ry="7" fill="none" stroke="#00ffaa" stroke-width="2.5" opacity="0.5"/>`;
const nodeShape = (colour) =>
	`<path d="M0 -27L23 -14V14L0 27L-23 14V-14Z" fill="${colour}"/><path d="M0 -27V27M-23 -14L23 14M23 -14L-23 14" stroke="#000" stroke-opacity="0.22"/>` +
	`<path d="M0 -46L40 -23V23L0 46L-40 23V-23ZM0 -46L23 14H-23ZM0 46L23 -14H-23Z" fill="none" stroke="${colour}" stroke-opacity="0.5"/>`;

// ── The film ────────────────────────────────────────────────────────
function ground() {
	let seed = 11;
	const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	const at = () => n(12 + rand() * (TILE - 24));
	const dots = Array.from({ length: 260 }, () => `<circle cx="${at()}" cy="${at()}" r="${(0.5 + rand()).toFixed(1)}" opacity="${(0.12 + rand() * 0.45).toFixed(2)}"/>`).join('');
	const squares = Array.from({ length: 26 }, () => { const s = n(5 + rand() * 11); return `<rect x="${at()}" y="${at()}" width="${s}" height="${s}" opacity="0.12"/>`; }).join('');
	const rows = times.map((t) => { const p = flight(t); return [n(-p.x * U), n(p.y * U)]; });
	const rect = `<rect x="${-2 * TILE}" y="${-LAP_PX - TILE}" width="${W + 4 * TILE}" height="${LAP_PX + H + 2 * TILE}" fill="url(#g)"/>`;
	return (
		`<pattern id="g" width="${TILE}" height="${TILE}" patternUnits="userSpaceOnUse">` +
		`<path d="M0 .5H${TILE}M.5 0V${TILE}" stroke="#1a3366" stroke-opacity="0.4"/><g fill="#9fc4e8">${dots}${squares}</g></pattern>` +
		(frozen !== null
			? `<g id="ground" transform="translate(${still_(rows)})">${rect}</g>`
			: `<g id="ground"><animateTransform attributeName="transform" type="translate" ${timing(rows, 0.3, (r) => r.join(' '))}/>${rect}</g>`)
	);
}

/** How far east the ship is when it passes a given latitude. */
const eastAt = (y) => flight(times.find((t) => flight(t).y >= mod(y, DISTANCE)) ?? 0).x;

function asteroids() {
	let seed = 5;
	const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	let out = '';
	for (let i = 0; i < 60; i++) {
		const y = (i / 60) * DISTANCE + rand() * 5;
		const x = eastAt(y) + (i % 2 ? 1 : -1) * (4 + rand() * 20);
		const s = (v) => n(v * r), r = (0.6 + rand() * 2.7) * U, spin = (rand() - 0.5) * 1.6;
		const shape =
			`<path d="M0 ${s(-1)}L${s(0.9)} ${s(-0.45)}L${s(0.85)} ${s(0.55)}L${s(0.05)} ${s(1)}L${s(-0.9)} ${s(0.45)}L${s(-0.85)} ${s(-0.55)}Z" fill="#1d1e1c"/>` +
			`<path d="M0 ${s(-1)}L${s(0.45)} ${s(0.25)}L${s(-0.55)} ${s(0.2)}Z" fill="#3b3c35"/>` +
			`<path d="M${s(0.45)} ${s(0.25)}L${s(0.05)} ${s(1)}L${s(-0.55)} ${s(0.2)}Z" fill="#2a2b27"/>` +
			`<path d="M0 ${s(-1)}L${s(0.9)} ${s(-0.45)}L${s(0.45)} ${s(0.25)}Z" fill="#2e2f2a"/>`;
		// Turned by how far it is from the ship's row, so it meets itself at the seam.
		out += sprite(shape, (t) => { const p = onWorld(x, y, t); return { ...p, turn: deg(((p.y - CY) / U / 12) * spin) + i * 40 }; });
	}
	return out;
}

const PICKUP = { SHIELD: BLUE, MULTI: '#ff44ff', REPAIR: '#44ff44' };
function pickup({ name, at, x, y }) {
	const colour = PICKUP[name];
	return sprite(
		`<circle r="21" fill="${colour}" fill-opacity="0.12"/><path d="M0 -13L12 -4L7 11H-7L-12 -4Z" fill="${colour}" fill-opacity="0.75"/>` +
			`<ellipse rx="26" ry="8" fill="none" stroke="${colour}" stroke-opacity="0.5" transform="rotate(-18)"/>` +
			`<rect x="16" y="-14" width="72" height="26" rx="6" fill="${colour}" fill-opacity="0.14" stroke="${colour}" stroke-opacity="0.55"/>` +
			`<text x="52" y="4" text-anchor="middle" ${FONT} font-size="13" font-weight="bold" fill="${colour}">${name}</text>`,
		(t) => { const p = onWorld(x, y, t); return { ...p, seen: t < at || t > at + 8 ? p.seen : 0 }; }
	);
}

// The colour of each wave's nodes, and what it becomes once locked.
const HUES = [200, 280, 50, 120, 340, 30];
const open_ = (wave) => `hsl(${HUES[wave - 1]},70%,60%)`;
const locked_ = (wave) => {
	const f = (k) => { const a = (k + HUES[wave - 1] / 30) % 12; return 0.5 - 0.35 * Math.max(-1, Math.min(a - 3, 9 - a, 1)); };
	return `rgb(${[f(0), f(8), f(4)].map((v, i) => Math.round(255 * mix(v, [0.27, 0.67, 1][i], 0.5) * 0.85))})`;
};
const ending = (t) => window_(t, film.solved, LAP - 0.02, 0.15, 0.1);

function node(it) {
	// After its wave the node is far behind, and is set back for the next lap.
	const over = Math.min(LAP - 0.05, (it.id + 1) * STAGE + 1);
	const row = (t, i) => it.track[t >= over ? 0 : i];
	const where = (t, i) => onWorld(row(t, i).x, row(t, i).y, t);
	return (
		sprite(nodeShape(open_(it.id + 1)), (t, i) => { const p = where(t, i); return { ...p, scale: 0.85, seen: row(t, i).locked ? 0 : p.seen }; }) +
		sprite(nodeShape(locked_(it.id + 1)), (t, i) => { const p = where(t, i); return { ...p, seen: row(t, i).locked ? p.seen : 0 }; }) +
		(it.id === WAVES - 1 ? sprite(nodeShape('#ffffff'), (t, i) => { const p = where(t, i); return { ...p, scale: 1.2 + 0.4 * Math.sin(t * 6), seen: ending(t) * p.seen }; }) : '') +
		sprite(`<circle r="46" fill="none" stroke="${CYAN}" stroke-width="4" stroke-opacity="0.8"/>`, (t, i) => ({ ...where(t, i), scale: 1.7 - 0.7 * row(t, i).align, seen: row(t, i).near ? 1 : 0 }))
	);
}

/** Nodes locked in earlier waves: none in wave 1, a crowd by wave 6. */
function solvedNodes() {
	let seed = 23, out = '';
	const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	for (let wave = 2; wave <= WAVES; wave++) {
		const count = wave * 2 - 1;
		for (let k = 0; k < count; k++) {
			const y = mix(flight((wave - 1) * STAGE + 0.3).y, flight(wave * STAGE - SKIP).y + 14, (k + rand() * 0.6) / count);
			const x = eastAt(y) + (k % 2 ? 1 : -1) * (5 + rand() * 15);
			const from = 1 + Math.floor(rand() * (wave - 1));
			out += sprite(nodeShape(locked_(from)), (t) => { const p = onWorld(x, y, t); return { ...p, scale: 0.9 }; });
			if (wave === WAVES) out += sprite(nodeShape('#ffffff'), (t) => ({ ...onWorld(x, y, t), scale: 1.2 + 0.4 * Math.sin(t * 6 + k), seen: ending(t) * onWorld(x, y, t).seen }));
		}
	}
	return out;
}

/** Fast-forward: streaks, and the number of the wave that comes next. */
function skips() {
	let seed = 3, streaks = '';
	const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	for (let i = 0; i < 46; i++) streaks += `M${n(rand() * W)} ${n(rand() * H - 120)}v${n(90 + rand() * 260)}`;
	const amount = (t) => { const s = t % STAGE; return s > STAGE - SKIP ? window_(s, STAGE - SKIP - 0.05, STAGE + 0.05, 0.15, 0.15) : 0; };
	let out = sprite(`<path d="${streaks}" stroke="#a9d4ff" stroke-width="2" stroke-opacity="0.45"/>`, (t) => ({ x: 0, y: 0, seen: amount(t) }));
	for (let wave = 1; wave <= WAVES; wave++) {
		// It comes up during the skip and stays while the wave gets going.
		const from = mod((wave - 1) * STAGE - SKIP, LAP);
		out += sprite(
			`<text text-anchor="middle" ${FONT} font-size="30" font-weight="bold" letter-spacing="6" fill="${GREEN}">WAVE ${wave}</text>`,
			(t) => ({ x: CX, y: CY - 170, seen: window_(mod(t - from, LAP), 0, 1.7, 0.15, 0.4) })
		);
	}
	return out;
}

/** The last node is home: everything goes white, and a new lattice begins. */
const finale = () =>
	sprite(`<rect width="${W}" height="${H}" fill="#9fd0ff"/>`, (t) => ({ x: 0, y: 0, seen: t > film.solved ? 0.4 * clamp((t - film.solved - 0.35) / 0.5) * clamp((LAP - 0.05 - t) / 0.35) : 0 }));

function hostile(h) {
	const where = (t, i) => onWorld(h.track[i].x, h.track[i].y, t);
	const during = (from, to) => (t, i) => {
		const p = where(t, i);
		return { ...p, turn: deg(h.track[i].turn), seen: t >= from && t < to ? p.seen : 0 };
	};
	const turning = h.turning ?? Infinity, green = h.green ?? Infinity;
	const ship = during(green, h.until);
	const target = h.node && ((t) => onWorld(h.node.x, h.node.y, t));
	return (
		sprite(RED_SHIP, during(h.at, Math.min(h.until, turning))) +
		sprite(`<path d="M-20 -36H20" stroke="#330800" stroke-width="4"/><path d="M-20 -36H-7" stroke="#ff5522" stroke-width="4"/>`, (t, i) => ({ ...where(t, i), seen: h.hit !== null && t >= h.hit && t < turning ? 1 : 0 })) +
		sprite(TURNING_SHIP, during(turning, green)) +
		sprite(`<path d="M0 -29L21 -21L29 0L21 21L0 29L-21 21L-29 0L-21 -21Z" fill="none" stroke="#aaff00" stroke-width="6"/>`, (t, i) => ({ ...where(t, i), seen: t >= turning && t < green ? 0.2 + (t - turning) * 1.2 : 0 })) +
		sprite(GREEN_SHIP, ship) +
		// "+25" rises at the camera, so it grows.
		sprite(`<text y="12" text-anchor="middle" font-family="Arial,sans-serif" font-size="34" font-weight="bold" fill="#fff" stroke="${GREEN}" stroke-width="5" stroke-opacity="0.35" paint-order="stroke">+25</text>`, (t) => {
			const k = clamp((t - turning) / 1.2), i = index(Math.min(LAP, turning));
			const p = onWorld(h.track[i].x, h.track[i].y, t);
			return { ...p, scale: 0.6 + 0.9 * k, seen: t >= turning && k < 1 ? (1 - k * k) * p.seen : 0 };
		}) +
		(target
			? sprite(
					line(`fill="none" stroke="${GREEN}" stroke-width="1.5" stroke-opacity="0.55"`, (t, i) => {
						const on = ship(t, i).seen, k = on ? i : index(Math.min(LAP, green)), p = where(times[k], k), q = target(times[k]);
						return [p.x, p.y, q.x, q.y];
					}, (v) => `M${v[0]} ${v[1]}L${v[2]} ${v[3]}`),
					(t, i) => ({ x: 0, y: 0, seen: ship(t, i).seen })
				)
			: '')
	);
}

function bolt(b) {
	const first = index(b.from), end = b.track[b.track.length - 1];
	const shape = b.mine
		? `<path d="M0 -21V21" stroke="${GREEN}" stroke-opacity="0.2" stroke-width="9"/><path d="M0 -19V19" stroke="${CYAN}" stroke-width="3.5"/><path d="M0 -14V-7M0 0V4M0 8V15" stroke="#7dffc0" stroke-width="6"/>`
		: `<path d="M0 -13V13" stroke="#ff4444" stroke-width="3.5"/>`;
	return sprite(shape, (t, i) => {
		const s = b.track[Math.min(b.track.length - 1, Math.max(0, i - first))];
		const p = onWorld(s.x, s.y, t);
		return { ...p, turn: deg(s.turn), seen: t > b.from && t < end.t ? p.seen : 0 };
	});
}

function player(samples) {
	const centre = { x: CX, y: CY };
	return (
		sprite(`<image href="${SHIP}" x="-29" y="-29" width="58" height="58"/>`, (_, i) => ({ ...centre, turn: deg(samples[i].turn) })) +
		`<g transform="translate(${CX - 32} ${CY - 54})"><text x="32" y="-6" text-anchor="middle" ${FONT} font-size="12" fill="#7fe8e0">Player</text><path d="M0 0H64" stroke="#173a2e" stroke-width="4"/>` +
		line(`stroke="#44ddaa" stroke-width="4"`, (_, i) => [0.64 * Math.max(0, samples[i].health)], (v) => `M0 0H${v[0]}`) + `</g>` +
		sprite(`<circle r="44" fill="${BLUE}" fill-opacity="0.13" stroke="${BLUE}" stroke-opacity="0.55" stroke-width="2"/>`, (_, i) => ({ ...centre, seen: samples[i].shield ? 1 : 0 }))
	);
}

/** The arrow by the ship that points to the nearest node still to align. */
const pointer = ({ samples, nodes }) =>
	sprite(`<path d="M0 -8L6 6H-6Z" fill="${CYAN}"/>`, (t, i) => {
		if (i === SAMPLES - 1) t = i = 0; // already in the next lap's wave 1
		const s = samples[i];
		const next = nodes.filter((k) => k.id === waveAt(t) - 1 && !k.track[i].locked).map((k) => k.track[i]).sort((a, b) => Math.hypot(a.x - s.x, a.y - s.y) - Math.hypot(b.x - s.x, b.y - s.y))[0];
		if (!next) return { x: CX, y: CY, seen: 0 };
		const a = Math.atan2(next.x - s.x, next.y - s.y);
		return { x: CX + 92 * Math.sin(a), y: CY - 92 * Math.cos(a), turn: deg(a), seen: skipping(t) ? 0 : 1 };
	});

const film = simulate();

export function hero() {
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">` +
		`<rect width="${W}" height="${H}" fill="#030615"/>` +
		ground() + asteroids() + solvedNodes() + film.nodes.map(node).join('') + film.pickups.map(pickup).join('') +
		film.hostiles.map(hostile).join('') + film.bolts.filter((b) => b.track?.length > 1).map(bolt).join('') +
		skips() + pointer(film) + finale() + player(film.samples) +
		`</svg>\n`
	);
}

/** The same drawing frozen at `second`, for people who turn motion off. */
export function still(second) {
	frozen = second;
	try {
		return hero();
	} finally {
		frozen = null;
	}
}

/** What the music hears during the film, twice a second: [wave, threat, align, health]. */
export const mood = () =>
	film.samples.filter((_, i) => i % 10 === 0).map((s) => [s.wave, +s.threat.toFixed(2), s.align === null ? null : +clamp(s.align).toFixed(2), s.health / 100]);
