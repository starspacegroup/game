// Records the home page clip from the real game. See README.md beside this.
//   node record.mjs OUT_DIR [segment numbers]
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
const puppeteer = (await import(process.env.PUPPETEER ?? 'puppeteer-core')).default;

const URL_ = 'http://127.0.0.1:4311/';
const [out, only] = process.argv.slice(2);
// 1280 by 800 pixels, drawn a little large so that the score and wave can be read.
const SIZE = { width: 1024, height: 640, deviceScaleFactor: 1.25 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The game runs this much slower while it is filmed, and the pictures are put
// back at true speed. A busy computer then still gives smooth play. The room
// server is slowed by the same amount in staging.patch.
const SLOW = 3;

/** Seconds after set-up before the camera and lists have settled. */
const SETTLE = 0.45;
const ship = (from, path, score, health = 100) => ({ from, path, score, health });
const SEGMENTS = [
	{ mode: 'solo', wave: 1, seconds: 3.4, gap: [3, 2, 16], hostiles: [[-15, 3, 1.1], [16, 7, 1.5], [-6, 19, 2]], powerUps: [['shield', 2, 0]],
		ships: [ship([-5, -13], [[2, 0], [0, 14]], 60)] },
	{ mode: 'multi', wave: 2, seconds: 3.0, shift: -15, gap: [4, 3, 62], hostiles: [[-19, 8, 1], [18, 9, 1.2], [2, 19, 1.4], [-16, -20, 1.6], [24, -6, 1.8]], powerUps: [['multishot', 0, 0], ['speed', -9, 6]],
		ships: [ship([0, -12], [[0, 0], [4, 14]], 1240), ship([-14, -9], [[-9, 6], [-8, 18]], 985), ship([13, -13], [[12, 0], [14, 14]], 1110)] },
	{ mode: 'solo', wave: 3, seconds: 3.4, gap: [-3, 2, 18], hostiles: [[16, 3, 1], [-17, 0, 1.4], [-4, 19, 1.8]], powerUps: [['multishot', -3, -2]],
		ships: [ship([4, -13], [[-3, -2], [-5, 14]], 2870)] },
	{ mode: 'multi', wave: 4, seconds: 3.3, shift: -15, gap: [4, 3, 62], hostiles: [[-18, 6, 1.1], [19, 8, 1.3], [8, 19, 1.6], [-9, 21, 1.9], [25, -4, 2.2]], powerUps: [['shield', 0, 0], ['multishot', 12, 3]],
		ships: [ship([3, -13], [[0, 0], [-4, 12]], 4615), ship([-13, -12], [[-12, 2], [-14, 14]], 4180), ship([15, -9], [[12, 3], [8, 14]], 4390)] },
	{ mode: 'solo', wave: 5, seconds: 3.4, gap: [3, 2, 16], hostiles: [[-16, 5, 1.2], [17, 5, 1.5], [3, 20, 1.9]], powerUps: [['shield', 3, -6], ['multishot', 3, 4]],
		ships: [ship([0, -14], [[3, -6], [3, 4], [-3, 14]], 7940)] },
	{ mode: 'multi', wave: 6, seconds: 6.5, shift: -15, gap: [4, 3, 72], hostiles: [[-18, 8, 1.5], [18, 9, 1.7], [-3, 21, 2], [24, -8, 2.4]], powerUps: [['multishot', 0, -4], ['shield', -11, 2]],
		ships: [ship([-2, -13], [[0, -4], [2, 6]], 12480), ship([-14, -10], [[-11, 2], [-9, 10]], 11720), ship([14, -11], [[12, 0], [11, 9]], 11965)] }
];

async function open(name, size) {
	const b = await puppeteer.launch({
		executablePath: process.env.CHROME ?? '/usr/bin/google-chrome-stable', headless: true, defaultViewport: null, // 2 and 87: the window's own frame
		args: ['--mute-audio', '--use-angle=vulkan', '--enable-gpu', '--ignore-gpu-blocklist', `--window-size=${size.width + 2},${size.height + 87}`, `--force-device-scale-factor=${size.deviceScaleFactor ?? 1}`]
	});
	const [p] = await b.pages();
	p.on('pageerror', (e) => console.log(name, 'error:', e.message));
	// Nothing recorded here is a real run.
	await p.setRequestInterception(true);
	p.on('request', (r) => {
		if (r.method() === 'POST' && r.url().includes('/api/leaderboard')) return r.abort();
		// The success screen gets a test message; the real ones are for players to find.
		if (r.url().includes('/api/secrets/unlock')) {
			return r.respond({ contentType: 'application/json', body: JSON.stringify({ success: true, fragmentCount: 0, fragment: { id: 'test', index: 0, seed: 'test', title: 'This is a test message', loreText: 'This is a test message.', glyphParams: [0.45, 0.8, 6, 0, 0.5, 3, 0.2, 0], unlockedAt: '' } }) });
		}
		return r.continue();
	});
	await p.goto(URL_, { waitUntil: 'load', timeout: 60000 });
	if (name) {
		await p.evaluate((username) => fetch('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }) }), name);
		await p.reload({ waitUntil: 'load' });
	}
	await p.waitForSelector('.solo-btn:not([disabled])', { timeout: 30000 });
	return p;
}
const load = (p) => p.evaluate(async (code, slow) => {
	const date = Date.now.bind(Date), clock = performance.now.bind(performance), frame = requestAnimationFrame.bind(window);
	const later = setTimeout.bind(window), every = setInterval.bind(window);
	const d0 = date(), c0 = clock();
	Date.now = () => d0 + (date() - d0) / slow;
	performance.now = () => c0 + (clock() - c0) / slow;
	window.requestAnimationFrame = (f) => frame(() => f(performance.now())); // the frame time itself may be slowed already
	window.setTimeout = (f, ms = 0, ...a) => later(f, ms * slow, ...a);
	window.setInterval = (f, ms = 0, ...a) => every(f, ms * slow, ...a);
	window.clipZero = d0;
	window.clip = await import(URL.createObjectURL(new Blob([code.replaceAll("'/src/", `'${location.origin}/src/`)], { type: 'text/javascript' })));
}, readFileSync(new URL('./stage.js', import.meta.url), 'utf8'), SLOW);

async function film(p, segment, index, start) {
	// Once off camera first: shaders compile, and nothing stalls in the take.
	await start();
	await sleep(500 * SLOW);
	const dir = `${out}/${index}`;
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	const cdp = await p.createCDPSession();
	await cdp.send('Animation.enable');
	await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 / SLOW });
	const zero = (await p.evaluate(() => window.clipZero)) / 1000;
	/** Real seconds to the page's slowed seconds. */
	const inGame = (t) => zero + (t - zero) / SLOW;
	const frames = [];
	cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
		frames.push([inGame(metadata.timestamp), Buffer.from(data, 'base64')]);
		cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
	});
	await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 96, maxWidth: 1280, maxHeight: 800, everyNthFrame: 1 });
	await start();
	const from = inGame(Date.now() / 1000) + SETTLE;
	await sleep((SETTLE + segment.seconds + 0.2) * 1000 * SLOW);
	await cdp.send('Page.stopScreencast');
	const kept = frames.filter(([t]) => t >= from - 0.05 && t <= from + segment.seconds);
	kept.forEach(([, jpeg], i) => writeFileSync(`${dir}/${String(i).padStart(4, '0')}.jpg`, jpeg));
	const heard = await p.evaluate(() => { const h = { events: window.clip.heard.events.splice(0), moods: window.clip.heard.moods.splice(0) }; return h; });
	const rel = (t) => +(t / 1000 - from).toFixed(3);
	const inside = ([t]) => t >= 0 && t < segment.seconds;
	const s = await p.evaluate(() => ({ lock: window.clip.world.puzzleNodes.every((n) => n.connected), gap: Math.min(...window.clip.world.puzzleNodes.filter((n) => !n.connected).map((n) => +n.position.distanceTo(n.targetPosition).toFixed(1))), wave: window.clip.gameState.wave, health: window.clip.gameState.health, score: window.clip.gameState.score, solved: window.clip.gameState.puzzleSolved }));
	writeFileSync(`${dir}/clip.json`, JSON.stringify({
		mode: segment.mode, finished: s.solved || s.wave > segment.wave, seconds: segment.seconds, frames: kept.map(([t]) => +(t - from).toFixed(4)),
		events: heard.events.map(([t, name]) => [rel(t), name]).filter(inside), moods: heard.moods.map(([t, ...m]) => [rel(t), ...m]).filter(inside)
	}));
	const locked = heard.moods.find((m) => m[1] > segment.wave && m[0] / 1000 > from - 0.4)?.[0];
	console.log(index, 'locked', locked && rel(locked), segment.mode, segment.wave, 'fps', (kept.length / segment.seconds).toFixed(1), JSON.stringify(s),
		heard.events.map(([t, n]) => [rel(t), n]).filter(([t, n]) => t > -0.5 && !/shoot|hit/i.test(n)).map((e) => e.join(' ')).join(', '));
	await cdp.detach();
}

const wanted = SEGMENTS.map((s, i) => [s, i]).filter(([, i]) => !only || only.split(',').includes(String(i)));
const pages = [];
const track = async (page) => { const p = await page; pages.push(p); return p; };
try {
	if (wanted.some(([s]) => s.mode === 'solo')) {
		const p = await track(open('', SIZE));
		await p.click('.solo-btn');
		await p.waitForSelector('canvas', { timeout: 30000 });
		await load(p);
		await sleep(2500);
		for (const [segment, i] of wanted.filter(([s]) => s.mode === 'solo')) {
			await film(p, segment, i, () => p.evaluate((s) => window.clip.apply(window.clip.stage(s), 0), segment));
		}
		await p.browser().close();
	}
	if (wanted.some(([s]) => s.mode === 'multi')) {
		const names = ['Vesper', 'Kestrel', 'Orrin'];
		const crew = await Promise.all(names.map((name, i) => track(open(name, i ? { width: 480, height: 320 } : SIZE))));
		const room = `clip-${Date.now()}`;
		for (const p of crew) { await load(p); await p.evaluate((r) => window.clip.join(r), room); await sleep(500); }
		await crew[0].evaluate(() => window.clip.socket.sendStartGame());
		await Promise.all(crew.map((p) => p.waitForSelector('canvas', { timeout: 30000 })));
		await sleep(3000);
		const ids = await Promise.all(crew.map((p) => p.evaluate(() => window.clip.socket.getPlayerId())));
		for (const [segment, i] of wanted.filter(([s]) => s.mode === 'multi')) {
			await film(crew[0], segment, i, async () => {
				const m = await crew[0].evaluate((s, ids) => { const m = window.clip.stage(s); window.clip.socket.send?.({ type: 'clip', m, ids }); return m; }, segment, ids);
				await Promise.all(crew.map((p, me) => p.evaluate((m, me) => window.clip.apply(m, me), m, me)));
			});
		}
	}
} finally {
	await Promise.all(pages.map((p) => p.browser().close().catch(() => {})));
}
