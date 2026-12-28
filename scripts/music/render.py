#!/usr/bin/env python3
# /// script
# dependencies = ["numpy"]
# ///
"""Render the game's soundtrack through Arizona Iced, offline: no sound plays.

Six layers of one 16 s loop (8 bars, 120 bpm, A minor: Am F C G). The game
starts them together and fades them with the action (src/lib/audio/mix.ts).
Needs the ArizonaIcedRender build and the Lantern and Cactus presets.
"""
import json, os, subprocess, sys, tempfile, wave
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
OUT = HERE.parent.parent / 'src/lib/audio/stems'
ARIZONA = Path(os.environ.get('ARIZONA', Path.home() / '_Projects/Arizona/Arizona-Iced-VST'))
KIT = str(ARIZONA / 'Resources/Kits/lantern-909/kit.json')

RATE, BPM, LOOP = 44100, 120, 16.0
BEAT = 60 / BPM
S16 = BEAT / 4
MARGIN = 0.5  # audio kept either side of the loop, so encoder padding never shows

CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]  # Am F C G, two bars each


def chord(bar):
    return CHORDS[(bar // 2) % 4]


def note(bar, step, midi, length, vel):
    return {'t': round((bar * 16 + step) * S16, 6), 'dur': round(length * S16 * 0.95, 6), 'note': midi, 'vel': vel}


def pad():
    return [note(b, 0, m, 32, 70) for b in range(0, 8, 2) for m in chord(b)]


def bass():
    return [note(b, s, chord(b)[0] - 24, 2, 96 if s % 8 == 0 else 74) for b in range(8) for s in (0, 6, 8, 14)]


def arp():
    order = [0, 1, 2, 3, 2, 1, 0, 2]
    out = []
    for b in range(8):
        tones = chord(b) + [chord(b)[0] + 12]
        out += [note(b, s, tones[order[s % 8]] + 12, 1, 88 if s % 4 == 0 else 62) for s in range(16)]
    return out


def drive():
    out = []
    for b in range(8):
        root = chord(b)[0] - 24
        out += [note(b, s, root + (12 if s % 4 == 2 else 0), 1, 108 if s % 4 == 0 else 84) for s in range(16)]
    return out


# A call over two bars and an answer, then the same shape a step higher.
TUNE = [
    [(0, 76, 6), (6, 74, 2), (8, 72, 4), (12, 69, 4)], [(0, 71, 2), (2, 72, 2), (4, 76, 12)],
    [(0, 77, 6), (6, 76, 2), (8, 72, 8)], [(0, 74, 4), (4, 72, 4), (8, 69, 8)],
    [(0, 79, 6), (6, 76, 2), (8, 72, 4), (12, 76, 4)], [(0, 79, 2), (2, 81, 2), (4, 79, 12)],
    [(0, 83, 6), (6, 81, 2), (8, 79, 8)], [(0, 74, 4), (4, 79, 4), (8, 76, 4), (12, 74, 4)],
]


def lead():
    return [note(b, s, m, n, 96) for b, line in enumerate(TUNE) for s, m, n in line]


def shimmer():
    out = []
    for b in range(8):
        tones = chord(b)
        out += [note(b, s, tones[(s // 2) % 3] + 24 + (12 if s % 6 >= 4 else 0), 1, 70) for s in range(0, 16, 2)]
    return out


def drum(pattern):
    """MIDI notes of the kit: pads follow the General MIDI drum map."""
    keys = {'kick': 36, 'snare': 38, 'clap': 39, 'hat': 42, 'ohat': 46}
    out = []
    for b in range(8):
        for name, steps in pattern.items():
            for s in steps:
                vel = 80 if name == 'hat' and s % 4 else 110
                out.append(note(b, s, keys[name], 1, vel))
    return out


VERB = {'name': 'verb', 'kind': 'reverb', 'reverb': {'rt60': 2.2, 'length_s': 3.0, 'predelay_ms': 18, 'hp': 200, 'lp': 7500, 'seed': 2}}
ECHO = {'name': 'echo', 'kind': 'delay', 'delay': {'note': '1/8.', 'feedback': 0.38, 'hp': 300, 'lp': 5000}}


def synth(name, preset, notes, rms, sends=(), **mix):
    return {'name': name, 'preset': preset, 'notes': notes,
            'mix': {'target_rms': rms, 'sends': [{'bus': b, 'level': v} for b, v in sends], **mix}}


LAYERS = {
    'base': [synth('pad', 'Lantern Pad', pad(), -22, [('verb', 0.3)], hp=120),
             synth('bass', 'Lantern Bass', bass(), -19, lp=2500)],
    'arp': [synth('arp', 'Lantern Arp', arp(), -24, [('echo', 0.35), ('verb', 0.25)], hp=220)],
    'drums': [{'name': 'kit', 'kit': KIT, 'seed': 1, 'mix': {'peak_db': -3},
               'notes': drum({'kick': (0, 4, 8, 12), 'snare': (4, 12), 'clap': (12,), 'hat': range(0, 16, 2), 'ohat': (14,)})}],
    'drive': [synth('drive', 'Lantern Bass', drive(), -18, hp=40, lp=4200)],
    'lead': [synth('lead', 'Cactus Lead', lead(), -20, [('echo', 0.3), ('verb', 0.25)], hp=250)],
    'shimmer': [synth('shimmer', 'Lantern Arp', shimmer(), -24, [('echo', 0.45), ('verb', 0.4)], hp=600)],
}


def repeat(notes, times):
    return [{**n, 't': round(n['t'] + i * LOOP, 6)} for i in range(times) for n in notes]


def render(layer, tracks, work):
    session = {
        'format': 'arizona-session/1', 'name': layer, 'sample_rate': RATE, 'block': 512,
        # Three times round, keeping the second: its start already carries the tails of the first.
        'start': 0, 'length': LOOP * 3, 'tail': 0,
        'tempo': [{'beat': 0, 'bpm': BPM}], 'meter': [{'beat': 0, 'num': 4, 'den': 4}],
        'tracks': [{**t, 'notes': repeat(t['notes'], 3)} for t in tracks],
        'buses': [VERB, ECHO],
        'master': {'hp': 24, 'gain_db': 0, 'true_peak': -1},
    }
    path = work / f'{layer}.session.json'
    path.write_text(json.dumps(session))
    wav = work / f'{layer}.wav'
    subprocess.run([str(ARIZONA / 'build/ArizonaIcedRender'), '--session', str(path), '--out', str(wav)],
                   check=True, stdout=subprocess.DEVNULL)
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(wav), '-f', 'f32le', '-ac', '2', '-ar', str(RATE), '-'],
                         check=True, capture_output=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2)


def seamless(x):
    """Cut the second pass and fade its last 50 ms into what led up to it."""
    n, f = int(LOOP * RATE), int(0.05 * RATE)
    loop = x[n:2 * n].copy()
    t = np.linspace(0, np.pi / 2, f)[:, None]
    loop[-f:] = loop[-f:] * np.cos(t) + x[n - f:n] * np.sin(t)
    m = int(MARGIN * RATE)
    return np.concatenate([loop[-m:], loop, loop[:m]])


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=Path.home() / '.tmp') as d:
        work = Path(d)
        for layer, tracks in LAYERS.items():
            x = seamless(render(layer, tracks, work))
            subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 'f32le', '-ac', '2', '-ar', str(RATE), '-i', '-',
                            '-b:a', '112k', str(OUT / f'{layer}.mp3')], input=x.astype(np.float32).tobytes(), check=True)
            rms = 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)
            print(f'{layer:8} rms {rms:6.1f} dB  peak {20 * np.log10(np.abs(x).max() + 1e-9):6.1f} dB')


if __name__ == '__main__':
    main()
