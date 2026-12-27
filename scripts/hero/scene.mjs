// @ts-nocheck: a drawing script; src/lib/hero.test.ts holds its rules.
// The home page hero: one 30 s lap of the sphere, drawn as an SVG that loops
// with no seam. The camera stays on the ship; the world turns once under it.
// Anything the ship changes (a broken rock, a lit node) goes over the horizon
// and is reset where nobody can see it.

export const LAP = 30;
const W = 600, H = 380, CX = 300, CY = 262, R = 262;
const STEP = 0.2;
const GREEN = '#00ff88', BLUE = '#4488ff', RED = '#ff4d5e', GOLD = '#ffcc44', ROCK = '#8a93a8';

const times = Array.from({ length: Math.round(LAP / STEP) + 1 }, (_, i) => i * STEP);
const n = (v) => +v.toFixed(1);
const mod = (v, m) => ((v % m) + m) % m;
const clamp = (v) => Math.min(1, Math.max(0, v));
const ease = (v) => v * v * (3 - 2 * v);
const lerp = (a, b, k) => a + (b - a) * k;

/** 0 before `from`, rising to 1 over `rise`, held, falling back to 0 by `to`. */
const window_ = (t, from, to, rise = 0.2, fall = rise) => clamp((t - from) / rise) * clamp((to - t) / fall);

/** Straight-line path through [time, value] points. */
function path(points, t) {
	const i = points.findIndex(([at]) => at >= t);
	if (i <= 0) return i === 0 ? points[0][1] : points[points.length - 1][1];
	const [a, va] = points[i - 1], [b, vb] = points[i];
	return lerp(va, vb, ease((t - a) / (b - a)));
}

/** Where something fixed to the world is at time t. It passes level with the ship at `at`. */
export function onWorld(across, at, t) {
	const angle = mod(((at - t) / LAP) * 2 * Math.PI + Math.PI, 2 * Math.PI) - Math.PI;
	const depth = Math.cos(angle);
	return {
		x: CX + R * Math.sin(across),
		y: CY - R * Math.cos(across) * Math.sin(angle),
		scale: 0.4 + 0.6 * Math.max(0, depth),
		seen: clamp(depth * 4)
	};
}

export const ship = (t) => ({
	x: CX + path([[0, 0], [1, 0], [2.6, -55], [4.5, -20], [7, 45], [9.5, -40], [11.5, 0], [13, 62], [15, 20], [17, -30], [21, -30], [23.5, 40], [25.5, -35], [28, 0], [30, 0]], t),
	y: CY + 8 * Math.sin((t / LAP) * 2 * Math.PI * 6)
});

const animate = (attr, values) => `<animate attributeName="${attr}" dur="${LAP}s" repeatCount="indefinite" values="${values.join(';')}"/>`;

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

const hostile = `<path d="M0 14 L13 -10 L0 -3 L-13 -10 Z" fill="${RED}"/>`;
const ally = `<circle r="5" fill="${GREEN}"/><path d="M-11 0H-6M6 0H11" stroke="${GREEN}" stroke-width="3"/>`;
const rock = `<path d="M-15 -4 L-6 -15 L9 -12 L16 1 L7 14 L-10 11 Z" fill="none" stroke="${ROCK}" stroke-width="2.5"/>`;
const shard = `<path d="M-5 2 L0 -6 L5 3 Z" fill="${ROCK}"/>`;

/** A bolt from a to b, leaving at `at` and landing 0.4 s later. */
function bolt(at, a, b, colour) {
	const to = b(at + 0.4), from = a(at);
	const turn = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;
	return sprite(`<path d="M-9 0H9" stroke="${colour}" stroke-width="3.5" stroke-linecap="round"/>`, (t) => {
		const k = clamp((t - at) / 0.4);
		return { x: lerp(from.x, to.x, k), y: lerp(from.y, to.y, k), turn, seen: t >= at && t <= at + 0.4 ? 1 : 0 };
	});
}

const burst = (at, where, colour) =>
	sprite(`<circle r="14" fill="none" stroke="${colour}" stroke-width="2.5"/>`, (t) => {
		const k = clamp((t - at) / 0.7), p = where(Math.max(at, t));
		return { x: p.x, y: p.y, scale: 0.3 + 1.8 * ease(k), seen: t >= at && t < at + 0.7 ? 1 - k : 0 };
	});

/** A hostile that comes over the horizon and is turned into a satellite at `turned`. */
function convert(across, at, turned, slot) {
	const red = (t) => onWorld(across, at, t);
	const orbit = (t) => {
		const s = ship(t), a = (t / LAP) * 2 * Math.PI * 7 + slot * 2.1;
		return { x: s.x + 46 * Math.cos(a), y: s.y + 30 * Math.sin(a) };
	};
	// Late in the lap the satellite stays behind and the world carries it away.
	const leave = 27 + slot * 0.3;
	const green = (t) => {
		if (t < turned) return { ...red(t), seen: 0 };
		const k = ease(clamp((t - turned) / 1.4));
		const away = ease(clamp((t - leave) / 1.6));
		const from = red(turned), to = orbit(t);
		return { x: lerp(from.x, to.x, k), y: lerp(from.y, to.y, k) + 190 * away, scale: 1, seen: 1 - away };
	};
	return [
		sprite(hostile, (t) => ({ ...red(t), seen: t < turned ? red(t).seen : 0 })),
		bolt(turned - 0.4, ship, red, GREEN),
		burst(turned, red, GREEN),
		sprite(ally, green),
		orbit
	];
}

function asteroid(across, at, broken) {
	const where = (t) => onWorld(across, at, t);
	return [
		sprite(rock, (t) => ({ ...where(t), turn: (t * 24) % 360, seen: t < broken || t > at + 9 ? where(t).seen : 0 })),
		bolt(broken - 0.4, ship, where, GREEN),
		burst(broken, where, ROCK),
		...[-1, 0, 1].map((i) =>
			sprite(shard, (t) => {
				const k = clamp((t - broken) / 1.2), p = where(Math.max(broken, t));
				return { x: p.x + i * 44 * k, y: p.y + (i ? 6 : -34) * k, turn: i * 200 * k, seen: t >= broken && t < broken + 1.2 ? 1 - k : 0 };
			})
		)
	].join('');
}

/** The grid: rings around the world that come over the top and leave at the bottom. */
function grid() {
	const rings = 12, period = LAP / rings;
	const half = Array.from({ length: 13 }, (_, i) => {
		const angle = Math.PI / 2 - (i / 12) * (2 * Math.PI / rings);
		return angle;
	});
	let out = '';
	for (let ring = 0; ring < rings / 2 + 1; ring++) {
		const values = half.map((a) => {
			const angle = Math.max(-Math.PI / 2, a - ring * ((2 * Math.PI) / rings));
			const sin = Math.sin(angle);
			return `M${CX - R} ${CY}A${R} ${n(R * Math.abs(sin))} 0 0 ${sin >= 0 ? 1 : 0} ${CX + R} ${CY}`;
		});
		out += `<path d="${values[0]}"><animate attributeName="d" dur="${period}s" repeatCount="indefinite" values="${values.join(';')}"/></path>`;
	}
	for (const lat of [-60, -30, 0, 30, 60]) {
		const s = Math.sin((lat * Math.PI) / 180), c = Math.cos((lat * Math.PI) / 180);
		out += `<path d="M${n(CX + R * s)} ${n(CY - R * c)}V${n(CY + R * c)}"/>`;
	}
	return out;
}

function stars() {
	let seed = 7;
	const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
	return Array.from({ length: 70 }, () => `<circle cx="${n(rand() * W)}" cy="${n(rand() * H)}" r="${(0.4 + rand()).toFixed(1)}" opacity="${(0.2 + rand() * 0.6).toFixed(2)}"/>`).join('');
}

function node() {
	const across = -0.12, at = 21.6;
	const where = (t) => onWorld(across, at, t);
	const lit = (t) => clamp((t - 20.2) / 0.3) * (t < 27 ? 1 : 0);
	const hex = (r) => `M0 ${-r}L${n(r * 0.87)} ${-r / 2}V${r / 2}L0 ${r}L${n(-r * 0.87)} ${r / 2}V${-r / 2}Z`;
	const length = 2 * Math.PI * 34;
	const progress = times.map((t) => n(length * (1 - (t < 27 ? clamp((t - 17) / 3.2) : 0))));
	// A glimpse of the figure the nodes belong to.
	const figure = sprite(
		`<g fill="none" stroke="${GOLD}" stroke-width="1"><path d="${hex(96)}"/><path d="${hex(60)}" transform="rotate(30)"/><path d="M0 -96L52 30L-83 48L0 -60L83 48L-52 30Z"/></g>`,
		(t) => ({ ...where(t), scale: 0.6 + 0.6 * ease(clamp((t - 20.2) / 1.6)), seen: window_(t, 20.2, 23.2, 0.5, 1.6) * 0.8 })
	);
	const body = sprite(
		`<path d="${hex(17)}" fill="#0b1026" stroke="${BLUE}" stroke-width="3"/><circle r="5" fill="${BLUE}"/>` +
			`<circle r="34" transform="rotate(-90)" fill="none" stroke="${GOLD}" stroke-width="3" stroke-dasharray="${n(length)}" stroke-dashoffset="${length.toFixed(1)}">${animate('stroke-dashoffset', progress)}</circle>`,
		where
	);
	const gold = sprite(`<path d="${hex(17)}" fill="${GOLD}" stroke="#fff3c4" stroke-width="3"/>`, (t) => ({ ...where(t), seen: lit(t) * where(t).seen }));
	const tether = sprite(`<circle r="3" fill="${GOLD}"/>`, (t) => {
		const s = ship(t), p = where(t), k = mod(t * 1.6, 1);
		return { x: lerp(s.x, p.x, k), y: lerp(s.y, p.y, k), seen: window_(t, 17, 20.2) };
	});
	return figure + body + gold + tether + burst(20.2, where, GOLD);
}

function powerUp() {
	const where = (t) => onWorld(0.24, 13, t);
	const orb = sprite(
		`<circle r="11" fill="none" stroke="${BLUE}" stroke-width="3"/><path d="M-5 0H5M0 -5V5" stroke="#cfe0ff" stroke-width="2.5"/>`,
		(t) => ({ ...where(t), seen: t < 13 || t > 22 ? where(t).seen : 0 })
	);
	const shield = sprite(`<circle r="30" fill="${BLUE}" fill-opacity="0.12" stroke="${BLUE}" stroke-width="2"/>`, (t) => ({
		...ship(t), seen: window_(t, 13, 24, 0.3, 1.5)
	}));
	return orb + burst(13, where, BLUE) + shield;
}

export function hero() {
	const one = convert(0.3, 9, 7.2, 0);
	const two = convert(-0.42, 10.5, 8.8, 1);
	const three = convert(0.12, 12, 10.6, 2);
	const allies = [one.pop(), two.pop(), three.pop()];

	// A last wave, met by the fleet.
	const wave = [[-0.5, 25.4, 23.4], [0.05, 26.6, 24.6], [0.5, 27.2, 25.4]].map(([across, at, dies], i) => {
		const where = (t) => onWorld(across, at, t);
		return (
			sprite(hostile, (t) => ({ ...where(t), seen: t < dies || t > at + 9 ? where(t).seen : 0 })) +
			bolt(dies - 1.1, where, ship, RED) +
			bolt(dies - 0.4, allies[i], where, GREEN) +
			bolt(dies - 0.6, ship, where, GREEN) +
			burst(dies, where, RED) +
			burst(dies - 0.7, ship, BLUE)
		);
	});

	const craft = sprite(
		`<path d="M-7 16L0 30L7 16Z" fill="${GOLD}" opacity="0.8"/><path d="M0 -22L17 17L0 9L-17 17Z" fill="#eafff5" stroke="${GREEN}" stroke-width="2.5" stroke-linejoin="round"/>`,
		(t) => ({ ...ship(t), turn: (ship(Math.min(LAP, t + 0.3)).x - ship(Math.max(0, t - 0.3)).x) * 0.5 })
	);

	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">` +
		`<defs><radialGradient id="w" cx="0.5" cy="0.35" r="0.65"><stop offset="0" stop-color="#122a4a"/><stop offset="1" stop-color="#060a18"/></radialGradient>` +
		`<linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#02030a" stop-opacity="0"/><stop offset="1" stop-color="#02030a"/></linearGradient></defs>` +
		`<rect width="${W}" height="${H}" rx="14" fill="#02030a"/>` +
		`<g fill="#cfd8ff">${stars()}</g>` +
		`<circle cx="${CX}" cy="${CY}" r="${R}" fill="url(#w)" stroke="${BLUE}" stroke-opacity="0.7" stroke-width="2"/>` +
		`<g fill="none" stroke="${BLUE}" stroke-opacity="0.22" stroke-width="1.2">${grid()}</g>` +
		node() +
		powerUp() +
		asteroid(-0.22, 4.6, 2.6) +
		asteroid(0.55, 6, 4.4) +
		asteroid(-0.62, 15.5, 14) +
		one.join('') + two.join('') + three.join('') +
		wave.join('') +
		craft +
		`<rect y="${H - 70}" width="${W}" height="70" fill="url(#f)"/>` +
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
