/**
 * Procedural sound: every effect is synthesised with WebAudio, so there are no
 * asset files to ship. The context is created lazily on the first user gesture
 * (browsers block audio before one). Mute persists in localStorage; M toggles.
 *
 * Music is a slow drone whose layers and pitch climb with the wave, so the
 * escalation is heard as well as seen.
 */

const MUTE_KEY = 'starspace.muted';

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
		master.gain.value = muted ? 0 : 0.5;
		master.connect(ctx.destination);
		musicBus = ctx.createGain();
		musicBus.gain.value = 0.35;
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
let drone: { oscs: OscillatorNode[]; gains: GainNode[]; lfo: OscillatorNode } | null = null;
// A minor-ish root ladder that rises a little each wave.
const ROOTS = [55, 58.27, 61.74, 65.41, 69.3, 73.42];

function setMusicWave(wave: number): void {
	const c = ensure();
	if (!c || !musicBus) return;
	const root = ROOTS[Math.max(0, Math.min(5, wave - 1))];
	const ratios = [1, 1.5, 2, 2.997, 4.02, 6];
	if (!drone) {
		const oscs: OscillatorNode[] = [];
		const gains: GainNode[] = [];
		const lfo = c.createOscillator();
		lfo.frequency.value = 0.07;
		const lfoGain = c.createGain();
		lfoGain.gain.value = 3;
		lfo.connect(lfoGain);
		ratios.forEach((r, i) => {
			const o = c.createOscillator();
			o.type = i < 2 ? 'sawtooth' : 'triangle';
			o.frequency.value = root * r;
			lfoGain.connect(o.detune);
			const f = c.createBiquadFilter();
			f.type = 'lowpass';
			f.frequency.value = 400 + i * 150;
			const g = c.createGain();
			g.gain.value = 0;
			o.connect(f).connect(g).connect(musicBus!);
			o.start();
			oscs.push(o);
			gains.push(g);
		});
		lfo.start();
		drone = { oscs, gains, lfo };
	}
	const t = c.currentTime;
	drone.oscs.forEach((o, i) => o.frequency.setTargetAtTime(root * ratios[i], t, 1.5));
	// Wave n opens layers 0..n.
	drone.gains.forEach((g, i) => g.gain.setTargetAtTime(i <= wave ? 0.06 / (1 + i * 0.4) : 0, t, 2));
}

function stopMusic(): void {
	if (!drone || !ctx) return;
	const t = ctx.currentTime;
	drone.gains.forEach((g) => g.gain.setTargetAtTime(0, t, 0.5));
}

export const sfx = {
	/** Call from any user gesture to unlock audio. */
	unlock(): void { ensure(); },
	get muted(): boolean { return muted; },
	toggleMute(): boolean {
		muted = !muted;
		try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch { /* ignore */ }
		if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.5, ctx.currentTime, 0.05);
		return muted;
	},
	shoot(): void { if (throttle('shoot', 60)) tone(880, 0.08, { type: 'square', gain: 0.05, slideTo: 440 }); },
	enemyShoot(): void { if (throttle('eshoot', 120)) tone(300, 0.15, { type: 'sawtooth', gain: 0.05, slideTo: 150 }); },
	hit(): void { if (throttle('hit', 40)) { tone(200, 0.06, { type: 'square', gain: 0.08 }); noise(0.05, { freq: 2000, gain: 0.1 }); } },
	convert(): void { [523, 659, 784].forEach((f, i) => tone(f, 0.25, { type: 'triangle', gain: 0.1, delay: i * 0.06 })); },
	damage(): void { if (throttle('dmg', 150)) { noise(0.25, { freq: 300, gain: 0.35 }); tone(120, 0.25, { type: 'sawtooth', gain: 0.12, slideTo: 60 }); } },
	pickup(): void { tone(660, 0.1, { type: 'sine', gain: 0.12 }); tone(990, 0.15, { type: 'sine', gain: 0.12, delay: 0.08 }); },
	nodeLock(): void { [392, 587, 784, 1175].forEach((f, i) => tone(f, 0.4, { type: 'sine', gain: 0.1, delay: i * 0.05 })); },
	blink(): void { if (throttle('blink', 200)) tone(1600, 0.3, { type: 'sine', gain: 0.07, slideTo: 200 }); },
	waveAdvance(wave: number): void {
		const base = ROOTS[Math.min(5, wave - 1)] * 4;
		[1, 1.25, 1.5, 2].forEach((r, i) => tone(base * r, 0.6, { type: 'triangle', gain: 0.12, delay: i * 0.12 }));
		setMusicWave(wave);
	},
	death(): void { noise(1.2, { freq: 150, gain: 0.5, q: 0.5 }); tone(220, 1.2, { type: 'sawtooth', gain: 0.15, slideTo: 30 }); },
	victory(): void {
		[1, 1.25, 1.5, 2, 2.5, 3, 4].forEach((r, i) => tone(220 * r, 1.4, { type: 'triangle', gain: 0.1, delay: i * 0.15 }));
	},
	music: { start: setMusicWave, stop: stopMusic }
};
