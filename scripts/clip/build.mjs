// Turns a take into the files the home page uses. See README.md beside this.
//   node build.mjs TAKE_DIR
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const take = resolve(process.argv[2]);
const app = resolve(import.meta.dirname, '../..');
export const FPS = 20;
// The page shows a file at its own size or smaller, never larger.
const SIZES = { clip: [1280, 46], small: [960, 42] };

const segments = readdirSync(take).sort().map((dir) => ({ dir: join(take, dir), ...JSON.parse(readFileSync(join(take, dir, 'clip.json'), 'utf8')) }));
const work = mkdtempSync(join(tmpdir(), 'clip-'));
const run = (args) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args]);
try {
	// Even frames: at each tick, the newest picture the browser had drawn.
	let n = 0, at = 0;
	const events = [], moods = [];
	for (const s of segments) {
		const count = Math.round(s.seconds * FPS);
		for (let k = 0; k < count; k++) {
			const i = Math.max(0, s.frames.findLastIndex((t) => t <= k / FPS));
			symlinkSync(join(s.dir, `${String(i).padStart(4, '0')}.jpg`), join(work, `${String(n++).padStart(4, '0')}.jpg`));
		}
		for (const [t, name] of s.events) events.push([+(at + t).toFixed(2), name]);
		for (let t = 0; t < s.seconds - 1e-6; t += 0.25) {
			const m = s.moods.findLast((m) => m[0] <= t) ?? s.moods[0];
			moods.push([+(at + t).toFixed(2), m[1], +m[2].toFixed(2), m[3] === null ? null : +m[3].toFixed(2), +Math.min(1, m[4]).toFixed(2)]);
		}
		at += s.seconds;
	}
	await Promise.all(Object.entries(SIZES).map(([key, [width, quality]]) =>
		promisify(execFile)('uv', ['run', '-q', join(import.meta.dirname, 'webp.py'), work, join(work, `${key}.webp`), String(FPS), String(width), String(quality)])));
	run(['-i', join(work, '0036.jpg'), '-vf', 'scale=1280:800', '-c:v', 'libwebp', '-quality', '70', join(work, 'still.webp')]);

	const files = {};
	for (const old of readdirSync(join(app, 'static')).filter((f) => /^gameplay(-still|-small)?\.\w{8}\.webp$/.test(f))) rmSync(join(app, 'static', old));
	for (const [key, name] of [['clip', 'gameplay'], ['small', 'gameplay-small'], ['still', 'gameplay-still']]) {
		const bytes = readFileSync(join(work, `${key}.webp`));
		// Named by content, so no browser goes on showing an old one.
		files[key] = `/${name}.${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.webp`;
		writeFileSync(join(app, 'static', files[key]), bytes);
		console.log(files[key], (bytes.length / 1024).toFixed(0), 'KB');
	}
	writeFileSync(join(app, 'src/lib/clip.json'), JSON.stringify(files, null, '\t') + '\n');
	writeFileSync(join(app, 'src/lib/audio/clip-sound.json'), JSON.stringify({ seconds: +at.toFixed(3), events, moods }).replaceAll('],[', '],\n[') + '\n');
	console.log(n, 'frames,', at.toFixed(2), 's,', events.length, 'sounds');
} finally {
	rmSync(work, { recursive: true, force: true });
}
