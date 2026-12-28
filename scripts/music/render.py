#!/usr/bin/env python3
# /// script
# dependencies = ["numpy"]
# ///
"""Render the game's soundtrack through Arizona Iced, offline: no sound plays.

    uv run render.py [layer ...]      WORK=dir keeps the wavs, for mixing.py

Six layers of one 32 s loop (16 bars, 120 bpm, A minor). The game starts them
together and fades them with the action (src/lib/audio/mix.ts), so each layer is
a small arrangement that holds up alone and leaves room for the rest.

Synths are Arizona presets. The strings, horns, harp, piano, glockenspiel and
timpani are recordings from VSCO 2 Community Edition (CC0), played by Arizona's
sampler. Everything sits in one hall. Needs the ArizonaIcedRender build.
"""
import json, os, re, subprocess, sys, tempfile, wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
OUT = HERE.parent.parent / 'src/lib/audio/stems'
HOME = Path(os.environ.get('ARIZONA', Path.home() / '_Projects/Arizona'))
ARIZONA, VSCO = HOME / 'Arizona-Iced-VST', HOME / 'instruments/VSCO-2-CE'
KIT = str(ARIZONA / 'Resources/Kits/lantern-909/kit.json')

RATE, BPM, BARS = 44100, 120, 16
S16 = 60 / BPM / 4
LOOP = BARS * 16 * S16
LEVEL = 0.62  # leaves room for the game's own sounds
MARGIN = 0.5  # audio kept either side of the loop, so encoder padding never shows

# ─── The piece ──────────────────────────────────────────────────────
# Eight chords, two bars each: Am9 Fmaj9 C/E G6/9 | Dm9 Em7 Fmaj9 E7sus-E7.
# Each is written as parts, low to high, so that every line moves by small steps:
# bass, cellos (2), violas (2), violins (2).
CHORDS = [
    (33, (45, 52), (60, 64), (67, 71)),
    (29, (41, 48), (57, 64), (67, 72)),
    (28, (40, 52), (55, 62), (67, 72)),
    (31, (43, 50), (59, 64), (69, 74)),
    (26, (38, 50), (57, 60), (65, 76)),
    (28, (40, 47), (55, 62), (67, 74)),
    (29, (41, 48), (57, 64), (67, 76)),
    (28, (40, 52), (57, 62), (64, 71)),
]


def chord(bar):
    return CHORDS[bar // 2]


def voices(bar):
    """The chord's notes above the bass. The last bar turns its A to G sharp."""
    _, c, va, vn = chord(bar)
    notes = [*c, *va, *vn]
    return [56 if bar == 15 and n == 57 else n for n in notes]


def triad(bar, low):
    """Every chord tone from `low` up, for the parts that run over the harmony."""
    names = {n % 12 for n in voices(bar)}
    return [n for n in range(low, low + 25) if n % 12 in names]


def note(bar, step, midi, length, vel):
    return {'t': round((bar * 16 + step) * S16, 6), 'dur': round(length * S16 * 0.97, 6), 'note': midi, 'vel': int(vel)}


def held(part, vel):
    """One string part, bowed again at every chord: the recordings last about 6 s."""
    out, now = [], None
    for bar in range(BARS):
        n = part(bar)
        if now and now['note'] == n and bar % 2:
            now['dur'] += 16 * S16
        else:
            now = note(bar, 0, n, 16.6, vel + (6 if bar % 8 >= 4 else 0))
            out.append(now)
    return out


def bass():
    return [note(b, s, chord(b)[0] + up, n, v) for b in range(BARS)
            for s, up, n, v in ((0, 0, 5, 100), (6, 0, 2, 74), (8, 0, 5, 90), (14, 12 if b % 2 else 7, 2, 70))]


def piano():
    """Wide, slow chords, with an answer in the gap the tune leaves."""
    out = []
    for b in range(BARS):
        v = voices(b)
        if b % 2 == 0:
            out += [note(b, i * 0.12, n, 14, 58 - i * 2) for i, n in enumerate([v[0], v[1], v[2], v[4], v[5]])]
        else:
            top = triad(b, 72)
            out += [note(b, s, top[k], 5, 54) for s, k in ((8, 2), (10, 1), (12, 3))]
    return out


def harp():
    out = []
    for b in range(BARS):
        tones = triad(b, 52)
        order = [0, 2, 4, 6, 8, 6, 4, 2] if b % 2 == 0 else [1, 3, 5, 7, 9, 7, 5, 3]
        out += [note(b, s * 2, tones[min(k, len(tones) - 1)], 4, 84 if s % 4 == 0 else 64) for s, k in enumerate(order)]
    return out


def arp():
    """Sixteenths in threes against the beat, so the pattern takes three bars to come round."""
    out = []
    for i in range(BARS * 16):
        b, s = divmod(i, 16)
        tones = triad(b, 64)
        out.append(note(b, s, tones[[0, 3, 5][i % 3] + (1 if i % 32 >= 24 else 0)], 1, 92 if i % 3 == 0 else 60))
    return out


def pizz():
    return [note(b, s, triad(b, 48)[k], 2, v) for b in range(BARS) for s, k, v in ((3, 2, 64), (6, 4, 78), (11, 3, 62), (14, 5, 74))]


def drive():
    out = []
    for b in range(BARS):
        root = chord(b)[0] + (12 if chord(b)[0] < 28 else 0)
        out += [note(b, s, root + (12 if s % 8 in (3, 6) else 0), 1, 112 if s % 4 == 0 else 84) for s in range(16)]
    return out


def ostinato(low, picks):
    """Short bows on every sixteenth, leaning on 1, the "and" of 2, and 4."""
    out = []
    for b in range(BARS):
        tones = triad(b, low)
        out += [note(b, s, tones[picks[s % len(picks)]], 1, 118 if s in (0, 6, 12) else 82) for s in range(16)]
    return out


# A call over two bars and an answer; the second half climbs to the top of the loop.
TUNE = [
    [(0, 76, 6), (6, 74, 2), (8, 72, 4), (12, 71, 4)], [(0, 72, 4), (4, 69, 12)],
    [(0, 72, 6), (6, 74, 2), (8, 76, 8)], [(0, 79, 4), (4, 76, 4), (8, 72, 8)],
    [(0, 79, 6), (6, 81, 2), (8, 79, 4), (12, 76, 4)], [(0, 74, 4), (4, 72, 4), (8, 67, 8)],
    [(0, 71, 6), (6, 72, 2), (8, 74, 8)], [(0, 74, 4), (4, 76, 4), (8, 71, 8)],
    [(0, 77, 6), (6, 76, 2), (8, 74, 4), (12, 72, 4)], [(0, 74, 4), (4, 69, 12)],
    [(0, 79, 6), (6, 76, 2), (8, 74, 4), (12, 71, 4)], [(0, 74, 4), (4, 76, 12)],
    [(0, 81, 6), (6, 79, 2), (8, 76, 4), (12, 72, 4)], [(0, 76, 4), (4, 81, 12)],
    [(0, 83, 8), (8, 81, 8)], [(0, 80, 8), (8, 76, 4), (12, 74, 4)],
]


def tune(shift=0, vel=96, harmony=False):
    out = []
    for b, line in enumerate(TUNE):
        for s, m, n in line:
            if harmony:  # the next chord tone at least a third below
                m = max(t for t in triad(b, 52) if t <= m - 3)
            out.append(note(b, s, m + shift, n * 1.06, vel + (5 if s == 0 else 0)))
    return out


def shimmer():
    out = []
    for b in range(BARS):
        tones = triad(b, 72)
        out += [note(b, s, tones[k], 2, 86 if s == 0 else 62) for s, k in ((0, 5), (3, 3), (6, 4), (8, 2), (11, 6), (14, 4))]
    return out


def hits(*pairs):
    """[(steps, velocity), ...] in every bar, on one pad."""
    return lambda key, bars=range(BARS): [note(b, s, key, 1, v) for b in bars for steps, v in pairs for s in steps]


KICK = hits(((0, 8), 118), ((4, 12), 112), ((14,), 70))(36)
SNARE = hits(((4, 12), 112), ((15,), 44))(38)
HATS = hits(((0, 4, 8, 12), 74), ((2, 6, 10, 14), 104), ((1, 3, 5, 7, 9, 11, 13, 15), 46))(42)
FILL = [note(b, s, 45, 1, v) for b in (7, 15) for s, v in ((8, 84), (10, 92), (11, 84), (12, 104), (14, 112))]

# ─── The sound ──────────────────────────────────────────────────────
FX_OFF = {f'fx_{n}_bypass': 1 for n in ('dist chorus delay reverb ensemble eq ott comp limiter phaser flanger '
                                       'widener gate ringmod convolver glitch ruin').split()}


def sampled(name, sfz, vel, notes, attack=5, release=600, **mix):
    """A recorded instrument: the zones that `vel` picks in the VSCO map."""
    text = (VSCO / f'{sfz}.sfz').read_text(errors='ignore').replace('\r', '\n')
    folder = VSCO / re.search(r'default_path=(.*)', text).group(1).strip().replace('\\', '/')
    zones, seen = [], set()
    for region in text.split('<region>')[1:]:
        d = dict(re.findall(r'(\w+)=([^\n]*?)\s*(?=\n|$)', region))
        keys = int(d['lokey']), int(d['hikey'])
        if int(d.get('lovel', 0)) <= vel <= int(d.get('hivel', 127)) and keys not in seen:
            seen.add(keys)
            zones.append({'path': str(trimmed(folder / d['sample'].replace('\\', '/'))), 'root': int(d['pitch_keycenter']),
                          'lo': keys[0], 'hi': keys[1], 'loop_start': 0, 'loop_end': 0})
    # The outer zones stretch, so that no written note is ever silent.
    min(zones, key=lambda z: z['lo'])['lo'] = 0
    max(zones, key=lambda z: z['hi'])['hi'] = 127
    params = {**FX_OFF, 'synth_osc1_level': 0, 'synth_osc2_level': 0, 'synth_osc3_level': 0, 'synth_sub_level': 0,
              'synth_noise_level': 0, 'sampler_level': 1, 'sampler_attack': attack, 'sampler_release': release}
    return {'name': name, 'preset': 'Init', 'params': params, 'samples': zones, 'notes': notes,
            'humanise': {'timing_ms': 7, 'velocity': 5, 'seed': len(name) * 7 + vel}, 'mix': strip(mix)}


def trimmed(path):
    """The recording from its first sound, so that short notes land on the beat."""
    out = SAMPLES / f'{path.parent.name}-{path.name}'.replace(' ', '_').replace('#', 's')
    if not out.exists():
        x = decode(path)
        level = np.abs(x).max(1)
        start = max(0, int(np.argmax(level > level.max() * 0.03)) - 200)
        x = x[start:start + 16 * RATE] / level.max() * 0.7
        x[:100] *= np.linspace(0, 1, 100)[:, None]
        part = out.with_suffix(f'.{os.getpid()}')
        with wave.open(str(part), 'wb') as w:
            w.setnchannels(2); w.setsampwidth(2); w.setframerate(RATE)
            w.writeframes((x * 32767).astype('<i2').tobytes())
        part.rename(out)
    return out


def swell(track):
    """Leans in towards the top of the tune and settles before the loop comes round."""
    track['automation'] = [{'target': 'mix.gain_db', 'points': [
        [round(i * LOOP + bar * 2, 3), db] for i in range(2) for bar, db in ((0, -1.5), (4, 0), (8, -1), (13, 2), (15.5, -1.5))]}]
    return track


def synth(name, preset, notes, params=None, **mix):
    return {'name': name, 'preset': preset, 'params': params or {}, 'notes': notes, 'mix': strip(mix)}


def pad_kit(name, notes, seed=1, **mix):
    return {'name': name, 'kit': KIT, 'seed': seed, 'params': FX_OFF, 'notes': notes, 'mix': strip(mix)}


def strip(mix):
    """`rms`, `hall`, `echo` and `duck` are short for the session's own words."""
    m = dict(mix)
    if 'rms' in m:
        m['target_rms'] = m.pop('rms')
    m['sends'] = [{'bus': b, 'level': m.pop(b)} for b in ('hall', 'echo') if b in m]
    if 'duck' in m:
        m['sidechain'] = {'key': 'key', 'depth_db': m.pop('duck'), 'attack_ms': 3, 'release_ms': 190}
    return m


def bell(freq, gain, q=0.8):
    return {'type': 'bell', 'freq': freq, 'gain_db': gain, 'q': q}


CHORUS = {'mix': 0.7, 'depth_ms': 3, 'rate_hz': 0.23, 'base_ms': 12}
HALL = {'name': 'hall', 'kind': 'reverb',
        'reverb': {'rt60': 3.2, 'length_s': 4.5, 'predelay_ms': 24, 'hp': 160, 'lp': 7800, 'early': 0.3, 'room_m': 26, 'seed': 5}}
ECHO = {'name': 'echo', 'kind': 'delay', 'delay': {'note': '1/8.', 'feedback': 0.42, 'hp': 350, 'lp': 5200}}
# Heard only by the ducking: the other layers breathe with the kick.
KEY = {'name': 'key', 'kit': KIT, 'seed': 1, 'params': FX_OFF, 'notes': [n for n in KICK if n['vel'] > 90], 'mix': {'gain_db': -120}}


def layers():
    return {
        'base': [
            sampled('basses', 'ContrabassSusVB', 100, held(lambda b: max(28, chord(b)[0]), 84), 60, 700, rms=-24, hall=0.2, pan=0.12, lp=2400),
            swell(sampled('cellos-1', 'CelloEnsSusVib', 100, held(lambda b: voices(b)[0], 84), 90, 800, rms=-24, hall=0.22, pan=0.3)),
            swell(sampled('cellos-2', 'CelloEnsSusVib', 100, held(lambda b: voices(b)[1], 80), 90, 800, rms=-25, hall=0.22, pan=0.42)),
            swell(sampled('violas-1', 'ViolaEnsSusVib', 100, held(lambda b: voices(b)[2], 78), 120, 900, rms=-25, hall=0.26, pan=0.1)),
            swell(sampled('violas-2', 'ViolaEnsSusVib', 100, held(lambda b: voices(b)[3], 78), 120, 900, rms=-26, hall=0.26, pan=-0.1)),
            swell(sampled('violins-2', 'ViolinEnsSusVib', 100, held(lambda b: voices(b)[4], 74), 140, 1000, rms=-26, hall=0.3, pan=-0.28)),
            swell(sampled('violins-1', 'ViolinEnsSusVib', 100, held(lambda b: voices(b)[5], 76), 140, 1000, rms=-26, hall=0.3, pan=-0.45)),
            synth('pad', 'Lantern Pad', [n for b in range(0, BARS, 2) for n in (note(b, 0, m, 32, 70) for m in voices(b)[1:5])],
                  rms=-25, hp=150, chorus=CHORUS, duck=4, hall=0.3, width={'side_db': 2.5, 'mono_below_hz': 200}),
            synth('sub', 'Lantern Bass', bass(), rms=-20, hp=30, lp=1400, duck=5, eq=[bell(75, 2, 1.1), bell(300, -2)],
                  saturation={'drive': 2.2, 'mix': 0.35}),
            sampled('piano', 'UprightPiano', 90, piano(), 1, 1500, rms=-25, hp=110, hall=0.35, echo=0.12, eq=[bell(2600, 1.5)]),
        ],
        'arp': [
            sampled('harp', 'Harp', 90, harp(), 1, 1800, rms=-23, pan=-0.35, hall=0.4, echo=0.12, hp=120),
            synth('arp', 'Lantern Arp', arp(), rms=-26, pan=0.3, hp=300, duck=4, echo=0.4, hall=0.25, chorus=CHORUS, eq=[bell(3200, 1.5)]),
            sampled('pizz', 'ViolaEnsPizz', 100, pizz(), 1, 400, rms=-27, pan=0.15, hall=0.4, hp=140),
        ],
        'drums': [
            pad_kit('kick', KICK, peak_db=-5, eq=[bell(58, 2, 1.2), bell(320, -3)], saturation={'drive': 2, 'mix': 0.3}),
            pad_kit('boom', [{**n, 'note': 37} for n in KICK if n['vel'] > 115], peak_db=-11, lp=160),
            pad_kit('snare', SNARE, peak_db=-6, hp=140, hall=0.12, eq=[bell(210, 2, 1.4), bell(6000, 2.5)],
                    gated_verb={'mix': 0.45, 'gate_ms': 240, 'length_s': 0.36, 'hp': 180, 'lp': 9000, 'seed': 4}),
            pad_kit('clap', hits(((12,), 100))(39), 2, peak_db=-10, hp=400, hall=0.25),
            pad_kit('hats', HATS, 3, peak_db=-14, hp=4500, lp=14000, hall=0.08),
            pad_kit('ride', hits(((0, 4, 8, 12), 70))(51, range(8, 16)), 4, peak_db=-13, hp=2500, hall=0.1),
            pad_kit('toms', FILL, 5, peak_db=-10, hall=0.25),
            pad_kit('crash', [note(0, 0, 49, 8, 96), note(8, 0, 49, 8, 80)], 6, peak_db=-9, hp=700, hall=0.2),
            sampled('timpani', 'Timpani', 100, [note(b, s, 45 if b < 8 else 40, 8, v) for b in (0, 8) for s, v in ((0, 110),)]
                    + [note(b, 12 + k * 0.5, 40, 1, 60 + k * 6) for b in (7, 15) for k in range(8)], 1, 900, peak_db=-12, hall=0.35),
        ],
        'drive': [
            synth('growl', 'Lantern Bass', drive(), rms=-19, hp=36, lp=3600, duck=6, eq=[bell(90, 1.5, 1.2), bell(1400, 2)],
                  saturation={'drive': 3.2, 'mix': 0.5}),
            synth('reese', 'Reese', held(lambda b: chord(b)[0] + 12, 90), rms=-25, hp=110, lp=1800, duck=7, width={'side_db': 3, 'mono_below_hz': 180}),
            sampled('cello-bows', 'CelloEnsSpic', 100, ostinato(45, [0, 0, 2, 0, 0, 3, 2, 0]), 1, 260, rms=-23, pan=0.35, hall=0.3, hp=90),
            sampled('viola-bows', 'ViolaEnsSpic', 100, ostinato(57, [0, 2, 0, 3, 0, 2, 4, 2]), 1, 260, rms=-24, pan=-0.3, hall=0.3, hp=150),
        ],
        'lead': [
            sampled('horns', 'FHornSus', 100, tune(-12, 92), 25, 500, rms=-21, pan=0.15, hall=0.26, hp=90),
            sampled('horns-2', 'FHornSus', 60, tune(-12, 80, harmony=True), 30, 500, rms=-25, pan=0.4, hall=0.32, hp=90),
            sampled('tune-violins', 'ViolinEnsSusVib', 100, tune(0, 90), 40, 600, rms=-23, pan=-0.3, hall=0.28, hp=180, eq=[bell(3400, 2)]),
            synth('glow', 'Cactus Lead', tune(0, 84), rms=-26, hp=260, lp=5200, echo=0.35, hall=0.3, chorus=CHORUS),
        ],
        'shimmer': [
            sampled('glock', 'Glockenspiel', 90, shimmer(), 1, 2500, rms=-27, pan=0.25, echo=0.35, hall=0.35, hp=500),
            sampled('high-harp', 'Harp', 90, [{**n, 'note': n['note'] - 12, 't': round(n['t'] + S16, 6)} for n in shimmer()], 1, 1800, rms=-26, pan=-0.35, echo=0.3, hall=0.45, hp=300),
            sampled('tremolo', 'ViolinEnsTrem', 40, held(lambda b: voices(b)[5] + (12 if voices(b)[5] < 73 else 0), 70), 200, 1200, rms=-28, pan=-0.1, hall=0.5, hp=400),
            synth('air', 'Lantern Arp', shimmer(), rms=-29, hp=900, echo=0.4, hall=0.45, chorus=CHORUS),
        ],
    }


# ─── Rendering ──────────────────────────────────────────────────────
def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-f', 'f32le', '-ac', '2', '-ar', str(RATE), '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, '<f4').reshape(-1, 2)


def render(layer, tracks, work):
    # Twice round, keeping the second: its start already carries the tails of the first.
    twice = lambda notes: [{**n, 't': round(n['t'] + i * LOOP, 6)} for i in range(2) for n in notes]
    tracks = [{**t, 'notes': twice(t['notes'])} for t in ([KEY] if any('sidechain' in t['mix'] for t in tracks) else []) + tracks]
    session = {
        'format': 'arizona-session/1', 'name': layer, 'sample_rate': RATE, 'block': 512,
        'start': 0, 'length': LOOP * 2 + MARGIN, 'tail': 0,
        'tempo': [{'beat': 0, 'bpm': BPM}], 'meter': [{'beat': 0, 'num': 4, 'den': 4}],
        'tracks': tracks, 'buses': [HALL, ECHO],
        'master': {'hp': 26, 'eq': [{'type': 'high_shelf', 'freq': 6500, 'gain_db': 4.5, 'q': 0.7}], 'saturation': {'drive': 1.6, 'mix': 0.2}, 'gain_db': 0, 'true_peak': -1},
    }
    path, wav = work / f'{layer}.session.json', work / f'{layer}.wav'
    path.write_text(json.dumps(session))
    run = subprocess.run(['nice', str(ARIZONA / 'build/ArizonaIcedRender'), '--session', str(path), '--out', str(wav)], capture_output=True, text=True)
    if run.returncode:
        sys.exit(f'{layer}: {run.stdout[-1500:]}{run.stderr[-1500:]}')
    return decode(wav)


def seamless(x):
    """Cut the second pass, and fade its last 50 ms into what led up to it."""
    n, f, m = round(LOOP * RATE), int(0.05 * RATE), int(MARGIN * RATE)
    loop = x[n:2 * n].copy()
    t = np.linspace(0, np.pi / 2, f)[:, None]
    loop[-f:] = loop[-f:] * np.cos(t) + x[n - f:n] * np.sin(t)
    return np.concatenate([loop[-m:], loop, loop[:m]])


def main():
    global SAMPLES
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=Path.home() / '.tmp') as d:
        work = Path(os.environ.get('WORK', d))
        SAMPLES = work / 'samples'
        SAMPLES.mkdir(parents=True, exist_ok=True)
        todo = {k: v for k, v in layers().items() if not sys.argv[1:] or k in sys.argv[1:]}

        def one(item):
            layer, tracks = item
            x = seamless(render(layer, tracks, work)) * LEVEL
            subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 'f32le', '-ac', '2', '-ar', str(RATE), '-i', '-',
                            '-b:a', '128k', str(OUT / f'{layer}.mp3')], input=x.astype(np.float32).tobytes(), check=True)
            print(f'{layer:8} rms {20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9):6.1f} dB  peak {20 * np.log10(np.abs(x).max() + 1e-9):6.1f} dB', flush=True)

        with ThreadPoolExecutor(3) as pool:
            list(pool.map(one, todo.items()))


if __name__ == '__main__':
    main()
