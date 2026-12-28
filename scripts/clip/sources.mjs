// Which files the home page clip shows, and whether they changed since it was
// filmed. made-from.json is the record; `npm run clip` writes it.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const app = resolve(import.meta.dirname, '../..');
const record = join(import.meta.dirname, 'made-from.json');

// The game on screen, the room it plays multiplayer in, and the filming itself.
const START = ['src/lib/components/InGame.svelte', 'src/lib/game/session.ts', 'src/lib/server/GameRoom.ts', 'src/app.css',
	...['record.mjs', 'stage.js', 'staging.patch', 'build.mjs', 'webp.py'].map((f) => `scripts/clip/${f}`)];
const LIBRARIES = ['three', '@threlte/core', '@threlte/extras'];

/** Sound is played live beside the clip; sign-in and storage do not show in it. */
const unseen = (path) =>
	/\.(test|d)\.ts$|^src\/lib\/audio\/|^src\/lib\/stores\/(authState|lobbyClient)/.test(path) ||
	(path.startsWith('src/lib/server/') && !/\/(GameRoom|worldGenerator)\.ts$/.test(path));

/** The text without whole-line comments and layout, which cannot change the picture. */
export function meaning(text) {
	return text
		.replace(/^[ \t]*(\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->)[ \t]*$/gm, '')
		.replace(/^[ \t]*\/\/.*$/gm, '')
		.replace(/\s+/g, ' ')
		.trim();
}

function find(from, wanted) {
	const base = wanted.startsWith('$lib/') ? join(app, 'src/lib', wanted.slice(5)) : wanted.startsWith('.') ? resolve(dirname(from), wanted) : null;
	if (!base) return null;
	return [base, `${base}.ts`, base.replace(/\.js$/, '.ts'), join(base, 'index.ts')].find((f) => /\.\w+$/.test(f) && existsSync(f)) ?? null;
}

/** A short hash for every file the clip depends on, by its path in the repo. */
export function sources() {
	const files = {}, todo = START.map((f) => join(app, f));
	while (todo.length) {
		const file = todo.pop(), path = relative(app, file).replaceAll('\\', '/');
		if (path in files || unseen(path)) continue;
		const bytes = readFileSync(file), code = /\.(svelte|m?[jt]s|css)$/.test(path);
		files[path] = createHash('sha256').update(code ? meaning(bytes.toString()) : bytes).digest('hex').slice(0, 12);
		if (!/^src\/.*\.(svelte|ts|js)$/.test(path)) continue;
		for (const [, a, b] of bytes.toString().matchAll(/(?:\bfrom|\bimport)\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/g)) {
			const next = find(file, (a ?? b).replace(/\?\w+$/, ''));
			if (next) todo.push(next);
		}
	}
	const lock = JSON.parse(readFileSync(join(app, 'package-lock.json'), 'utf8')).packages;
	for (const name of LIBRARIES) files[name] = lock[`node_modules/${name}`].version;
	return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function compare(before, now) {
	return [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((f) => before[f] !== now[f]).sort();
}

/** What changed since the clip was filmed. */
export function changed() {
	return compare(existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : {}, sources());
}

export function markCurrent(files = sources()) {
	writeFileSync(record, JSON.stringify(files, null, '\t') + '\n');
}
