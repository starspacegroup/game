// Films and builds the home page clip from the game as it is now: npm run clip.
// Needs Chrome, uv and ffmpeg. Everything is headless and muted.
import { execFileSync, spawn } from 'node:child_process';
import { connect } from 'node:net';
import { constants, cpSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { changed, markCurrent, sources } from './sources.mjs';

const app = resolve(import.meta.dirname, '../..');
if (process.argv.includes('--same')) {
	console.log('Marked as not showing in the clip:', changed().join(', ') || 'nothing');
	markCurrent();
	process.exit();
}

const MIN_FPS = 20, TRIES = 4;
// Not a temp folder: the copy holds programs.
const work = join(homedir(), '.cache/space-game-clip'), copy = join(work, 'game'), take = join(work, 'take');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const open = (port) => new Promise((r) => { const s = connect(port, '127.0.0.1', () => { s.destroy(); r(true); }).on('error', () => r(false)); });
const servers = [];
function serve(name, dir, args) {
	const log = openSync(join(work, `${name}.log`), 'w');
	const child = spawn('npx', args, { cwd: dir, detached: true, stdio: ['ignore', log, log] });
	child.on('error', (e) => console.log(name, e.message));
	servers.push(child);
}
function stop() {
	for (const s of servers.splice(0)) try { process.kill(-s.pid); } catch { /* gone already */ }
}
process.on('exit', stop);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

for (const port of [4311, 4202]) if (await open(port)) throw new Error(`Port ${port} is in use. Stop what is running there first.`);

const files = sources();
rmSync(work, { recursive: true, force: true });
mkdirSync(take, { recursive: true });
const skip = /(^|\/)(\.git|\.env|\.env\.(?!example).*|\.dev\.vars.*|\.wrangler|\.svelte-kit|\.claude|tmp_build)$/;
cpSync(app, copy, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE, filter: (from) => !skip.test(from) });
execFileSync('patch', ['-p1', '-i', join(import.meta.dirname, 'staging.patch')], { cwd: copy, stdio: 'inherit' });
if (!existsSync(join(copy, 'game-worker/node_modules'))) execFileSync('npm', ['ci'], { cwd: join(copy, 'game-worker'), stdio: 'inherit' });

serve('page', copy, ['vite', 'dev', '--port', '4311', '--strictPort', '--host', '127.0.0.1']);
serve('room', join(copy, 'game-worker'), ['wrangler', 'dev', '--port', '4202', '--ip', '127.0.0.1', '--var', 'SESSION_SECRET:dev-only-secret']);
for (let i = 0; !(await open(4311)) || !(await open(4202)); i++) {
	if (i > 90) throw new Error(`The local servers did not start. See ${work}/*.log`);
	await wait(1000);
}

/** Why a scene cannot be used, or null. */
function fault(i) {
	if (!existsSync(join(take, String(i), 'clip.json'))) return 'not filmed';
	const s = JSON.parse(readFileSync(join(take, String(i), 'clip.json'), 'utf8'));
	const fps = s.frames.length / s.seconds;
	if (fps < MIN_FPS) return `${fps.toFixed(1)} fps`;
	return s.finished ? null : 'the wave was not finished';
}
let left = [0, 1, 2, 3, 4, 5];
for (let n = 1; left.length && n <= TRIES; n++) {
	try {
		execFileSync('node', [join(import.meta.dirname, 'record.mjs'), take, left.join(',')], { stdio: 'inherit', timeout: 300_000 });
	} catch (e) { console.log('filming stopped:', e.message); }
	left = left.filter((i) => { const why = fault(i); if (why) console.log(`scene ${i} again: ${why}`); return why; });
}
stop();
if (left.length) throw new Error(`Scenes ${left.join(', ')} did not come out. The clip was not changed. Try when the computer is less busy; if a wave was not finished, stage.js may need the new rules.`);

execFileSync('node', [join(import.meta.dirname, 'build.mjs'), take], { stdio: 'inherit' });
markCurrent(files);
rmSync(copy, { recursive: true, force: true });
console.log(`Look at the new clip before you commit it. The take is in ${take}.`);
