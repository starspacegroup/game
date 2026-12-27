/**
 * Procedural sound: every effect is synthesised with WebAudio, so there are no
 * asset files to ship. The context is created lazily on the first user gesture
 * (browsers block audio before one). Mute persists in localStorage; M toggles.
 *
 * Music is a sequenced score that follows the game (see score.ts).
 */

import { notesForStep, tempo, shotMidi, rootMidi, midiHz, type Mood, type Note } from './score';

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
// score.ts says what to play; this schedules it a little ahead of time and
// gives each voice its sound.
let mood: Mood = { wave: 1, threat: 0, align: null, health: 1 };
let timer: ReturnType<typeof setInterval> | null = null;
let step = 0;
let nextAt = 0;
let shots = 0;
let noiseBuffer: AudioBuffer | null = null;
const LOOKAHEAD = 0.2;

function voice(c: AudioContext, at: number, dur: number, peak: number, attack: number, freq: number, type: OscillatorType, cutoff?: number, slideTo?: number): void {
	const o = c.createOscillator();
	const g = c.createGain();
	o.type = type;
	o.frequency.setValueAtTime(freq, at);
	if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, at + dur);
	g.gain.setValueAtTime(0.0001, at);
	g.gain.exponentialRampToValueAtTime(peak, at + attack);
	g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
	if (cutoff) {
		const f = c.createBiquadFilter();
		f.type = 'lowpass';
		f.frequency.value = cutoff;
		o.connect(f).connect(g);
	} else {
		o.connect(g);
	}
	g.connect(musicBus!);
	o.start(at);
	o.stop(at + dur + 0.02);
}

function hiss(c: AudioContext, at: number, dur: number, peak: number, type: BiquadFilterType, freq: number): void {
	if (!noiseBuffer) {
		noiseBuffer = c.createBuffer(1, Math.floor(c.sampleRate * 0.3), c.sampleRate);
		const d = noiseBuffer.getChannelData(0);
		for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
	}
	const src = c.createBufferSource();
	src.buffer = noiseBuffer;
	const f = c.createBiquadFilter();
	f.type = type;
	f.frequency.value = freq;
	const g = c.createGain();
	g.gain.setValueAtTime(peak, at);
	g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
	src.connect(f).connect(g).connect(musicBus!);
	src.start(at);
	src.stop(at + dur);
}

function playNote(c: AudioContext, n: Note, at: number, stepDur: number): void {
	const dur = n.len * stepDur;
	const hz = n.midi ? midiHz(n.midi) : 0;
	switch (n.voice) {
		case 'kick': voice(c, at, 0.18, n.vel * 0.7, 0.004, 130, 'sine', undefined, 42); break;
		case 'heart': voice(c, at, 0.22, n.vel * 0.6, 0.01, 75, 'sine', undefined, 45); break;
		case 'snare': hiss(c, at, 0.14, n.vel * 0.3, 'bandpass', 1800); break;
		case 'hat': hiss(c, at, 0.045, n.vel * 0.2, 'highpass', 7000); break;
		case 'bass': voice(c, at, dur * 0.95, n.vel * 0.28, 0.01, hz, 'sawtooth', 320 + mood.threat * 900); break;
		case 'pad': voice(c, at, dur, n.vel * 0.11, dur * 0.3, hz, 'triangle', 1200); break;
		case 'lead': voice(c, at, dur, n.vel * 0.16, 0.02, hz, 'sine'); break;
		case 'arp': voice(c, at, dur * 1.6, n.vel * 0.12, 0.005, hz, 'square', 2600); break;
	}
}

function schedule(): void {
	const c = ctx;
	if (!c || !musicBus || c.state !== 'running') return;
	// After a stall (hidden tab), carry on from now instead of catching up.
	if (nextAt < c.currentTime) nextAt = c.currentTime + 0.05;
	while (nextAt < c.currentTime + LOOKAHEAD) {
		const stepDur = 60 / tempo(mood) / 4;
		if (!muted) for (const n of notesForStep(step, mood)) playNote(c, n, nextAt, stepDur);
		step++;
		nextAt += stepDur;
	}
}

function startMusic(wave: number): void {
	if (!ensure()) return;
	mood = { ...mood, wave };
	if (!timer) {
		step = 0;
		nextAt = 0;
		timer = setInterval(schedule, 50);
	}
}

function stopMusic(): void {
	if (timer) clearInterval(timer);
	timer = null;
	mood = { wave: 1, threat: 0, align: null, health: 1 };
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
	/** Each shot plays the next note of the chord that is sounding. */
	shoot(): void {
		if (!throttle('shoot', 60)) return;
		const hz = midiHz(shotMidi(mood.wave, step, shots++));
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
		const base = midiHz(rootMidi(wave)) * 4;
		[1, 1.25, 1.5, 2].forEach((r, i) => tone(base * r, 0.6, { type: 'triangle', gain: 0.12, delay: i * 0.12 }));
		startMusic(wave);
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
