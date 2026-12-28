/**
 * Procedural sound: every effect is synthesised with WebAudio, so there are no
 * asset files to ship. The context is created lazily on the first user gesture
 * (browsers block audio before one). Mute persists in localStorage; M toggles.
 *
 * Music is rendered layers that fade with the game (see mix.ts).
 */

import { layerGains, cutoffHz, shotHz, midiHz, LAYERS, LOOP_SECONDS, MARGIN_SECONDS, LOW_HEALTH, MASTER_LEVEL, MUSIC_LEVEL, limit, type Layer, type Mood } from './mix';
import base from './stems/base.mp3?url';
import arp from './stems/arp.mp3?url';
import drums from './stems/drums.mp3?url';
import drive from './stems/drive.mp3?url';
import lead from './stems/lead.mp3?url';
import shimmer from './stems/shimmer.mp3?url';

const FILES: Record<Layer, string> = { base, arp, drums, drive, lead, shimmer };

const MUTE_KEY = 'starspace_muted';

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let musicBus: GainNode | null = null;
let muted = false;
try { muted = localStorage.getItem(MUTE_KEY) === '1'; } catch { /* no storage */ }

const lastPlayed: Record<string, number> = {};
function throttle(key: string, ms: number): boolean {
	const now = performance.now();
	if (now - (lastPlayed[key] ?? -1e9) < ms) return false;
	lastPlayed[key] = now;
	return true;
}

function ensure(): AudioContext | null {
	if (typeof window === 'undefined') return null;
	if (!ctx) {
		const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!AC) return null;
		ctx = new AC();
		master = ctx.createGain();
		master.gain.value = muted ? 0 : MASTER_LEVEL;
		// A shaper takes -1..1, so the limiter covers twice full scale at half size.
		const half = ctx.createGain();
		half.gain.value = 0.5;
		const limiter = ctx.createWaveShaper();
		limiter.curve = Float32Array.from({ length: 4097 }, (_, i) => limit((i / 2048 - 1) * 2));
		master.connect(half).connect(limiter).connect(ctx.destination);
		musicBus = ctx.createGain();
		musicBus.gain.value = MUSIC_LEVEL;
		musicBus.connect(master);
	}
	if (ctx.state === 'suspended') void ctx.resume();
	return ctx;
}

function tone(freq: number, dur: number, opts: { type?: OscillatorType; gain?: number; slideTo?: number; delay?: number } = {}): void {
	const c = ensure();
	if (!c || !master || muted) return;
	const t0 = c.currentTime + (opts.delay ?? 0);
	const o = c.createOscillator();
	const g = c.createGain();
	o.type = opts.type ?? 'sine';
	o.frequency.setValueAtTime(freq, t0);
	if (opts.slideTo) o.frequency.exponentialRampToValueAtTime(opts.slideTo, t0 + dur);
	g.gain.setValueAtTime(0.0001, t0);
	g.gain.exponentialRampToValueAtTime(opts.gain ?? 0.2, t0 + 0.008);
	g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
	o.connect(g).connect(master);
	o.start(t0);
	o.stop(t0 + dur + 0.02);
}

function noise(dur: number, opts: { gain?: number; freq?: number; q?: number } = {}): void {
	const c = ensure();
	if (!c || !master || muted) return;
	const len = Math.max(1, Math.floor(c.sampleRate * dur));
	const buf = c.createBuffer(1, len, c.sampleRate);
	const d = buf.getChannelData(0);
	for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
	const src = c.createBufferSource();
	src.buffer = buf;
	const f = c.createBiquadFilter();
	f.type = 'bandpass';
	f.frequency.value = opts.freq ?? 800;
	f.Q.value = opts.q ?? 0.8;
	const g = c.createGain();
	g.gain.value = opts.gain ?? 0.3;
	src.connect(f).connect(g).connect(master);
	src.start();
}

// ─── Music ──────────────────────────────────────────────────────────
// Six layers of one loop, started together. mix.ts says how loud each is.
let mood: Mood = { wave: 1, threat: 0, align: null, health: 1 };
let shots = 0;
let buffers: Promise<AudioBuffer[]> | null = null;
let playing: {
	sources: AudioBufferSourceNode[];
	gains: GainNode[];
	filter: BiquadFilterNode;
	startedAt: number;
	timer: ReturnType<typeof setInterval>;
} | null = null;
/** Raised by every stop, so a load that finishes late does not start playing. */
let generation = 0;
let starting = false;

function loadLayers(c: AudioContext): Promise<AudioBuffer[]> {
	buffers ??= Promise.all(
		LAYERS.map(async (layer) => {
			const response = await fetch(FILES[layer]);
			return c.decodeAudioData(await response.arrayBuffer());
		})
	);
	// A failed download is tried again next time.
	buffers.catch(() => (buffers = null));
	return buffers;
}

function applyMood(): void {
	if (!playing || !ctx) return;
	const gains = layerGains(mood);
	LAYERS.forEach((layer, i) => playing!.gains[i].gain.setTargetAtTime(gains[layer], ctx!.currentTime, 0.4));
	playing.filter.frequency.setTargetAtTime(cutoffHz(mood), ctx.currentTime, 0.3);
}

/** A heartbeat under the muffled music while the hull is low. */
function heartbeat(): void {
	if (muted || mood.health >= LOW_HEALTH || mood.health <= 0) return;
	tone(70, 0.2, { gain: 0.35, slideTo: 45 });
	tone(62, 0.2, { gain: 0.25, slideTo: 40, delay: 0.22 });
}

async function startMusic(wave: number): Promise<void> {
	const c = ensure();
	mood = { ...mood, wave };
	if (!c || !musicBus || playing || starting) return;
	starting = true;
	const mine = generation;
	try {
		const layers = await loadLayers(c);
		if (mine !== generation || playing) return;
		const filter = c.createBiquadFilter();
		filter.type = 'lowpass';
		filter.frequency.value = 18000;
		filter.connect(musicBus);
		const at = c.currentTime + 0.05;
		const gains: GainNode[] = [];
		const sources = layers.map((buffer) => {
			const source = c.createBufferSource();
			source.buffer = buffer;
			source.loop = true;
			source.loopStart = MARGIN_SECONDS;
			source.loopEnd = MARGIN_SECONDS + LOOP_SECONDS;
			const gain = c.createGain();
			gain.gain.value = 0;
			source.connect(gain).connect(filter);
			source.start(at, MARGIN_SECONDS);
			gains.push(gain);
			return source;
		});
		let beat = 0;
		const timer = setInterval(() => {
			applyMood();
			if (++beat % 6 === 0) heartbeat();
		}, 150);
		playing = { sources, gains, filter, startedAt: at, timer };
		applyMood();
	} catch {
		// No music is better than no game.
	} finally {
		starting = false;
	}
}

function stopMusic(): void {
	generation++;
	mood = { wave: 1, threat: 0, align: null, health: 1 };
	if (!playing) return;
	clearInterval(playing.timer);
	for (const source of playing.sources) source.stop();
	playing.filter.disconnect();
	playing = null;
}

export const sfx = {
	/** Call from any user gesture to unlock audio. */
	unlock(): void { ensure(); },
	get muted(): boolean { return muted; },
	toggleMute(): boolean {
		muted = !muted;
		try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch { /* ignore */ }
		if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : MASTER_LEVEL, ctx.currentTime, 0.05);
		return muted;
	},
	/** Each shot plays the next note of the chord that is sounding. */
	shoot(): void {
		if (!throttle('shoot', 60)) return;
		const hz = shotHz(playing && ctx ? Math.max(0, ctx.currentTime - playing.startedAt) : 0, shots++);
		tone(hz, 0.09, { type: 'square', gain: 0.05, slideTo: hz * 0.75 });
	},
	enemyShoot(): void { if (throttle('eshoot', 120)) tone(300, 0.15, { type: 'sawtooth', gain: 0.05, slideTo: 150 }); },
	hit(): void { if (throttle('hit', 40)) { tone(200, 0.06, { type: 'square', gain: 0.08 }); noise(0.05, { freq: 2000, gain: 0.1 }); } },
	convert(): void { [523, 659, 784].forEach((f, i) => tone(f, 0.25, { type: 'triangle', gain: 0.1, delay: i * 0.06 })); },
	damage(): void { if (throttle('dmg', 150)) { noise(0.25, { freq: 300, gain: 0.35 }); tone(120, 0.25, { type: 'sawtooth', gain: 0.12, slideTo: 60 }); } },
	pickup(): void { tone(660, 0.1, { type: 'sine', gain: 0.12 }); tone(990, 0.15, { type: 'sine', gain: 0.12, delay: 0.08 }); },
	nodeLock(): void { [392, 587, 784, 1175].forEach((f, i) => tone(f, 0.4, { type: 'sine', gain: 0.1, delay: i * 0.05 })); },
	blink(): void { if (throttle('blink', 200)) tone(1600, 0.3, { type: 'sine', gain: 0.07, slideTo: 200 }); },
	waveAdvance(wave: number): void {
		const base = midiHz(57 + Math.min(5, wave - 1));
		[1, 1.25, 1.5, 2].forEach((r, i) => tone(base * r, 0.6, { type: 'triangle', gain: 0.12, delay: i * 0.12 }));
		void startMusic(wave);
	},
	death(): void { noise(1.2, { freq: 150, gain: 0.5, q: 0.5 }); tone(220, 1.2, { type: 'sawtooth', gain: 0.15, slideTo: 30 }); },
	victory(): void {
		[1, 1.25, 1.5, 2, 2.5, 3, 4].forEach((r, i) => tone(220 * r, 1.4, { type: 'triangle', gain: 0.1, delay: i * 0.15 }));
	},
	music: {
		start: startMusic,
		stop: stopMusic,
		/** Tell the music what is happening; cheap enough to call every frame. */
		update(next: Partial<Mood>): void { Object.assign(mood, next); }
	}
};
