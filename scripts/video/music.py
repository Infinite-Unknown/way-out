#!/usr/bin/env python3
"""Original background music for the demo video, synthesised from scratch (no samples, no loops).

Calm, warm and steady: soft pad chords (C - G/B - Am - F), a sparse music-box line and a quiet
sub bass, through a simple synthetic room reverb.

  music.py out.wav --seconds 140
"""
import argparse

import numpy as np
import soundfile as sf

SR = 44100
BPM = 72
BEAT = 60 / BPM
BAR = 4 * BEAT

NOTE = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}


def hz(name, octave):
    return 440.0 * 2 ** ((NOTE[name] + 12 * (octave + 1) - 69) / 12)


# chord per bar: pad voicing, bass note, arpeggio notes
CHORDS = [
    ([("C", 4), ("E", 4), ("G", 4), ("D", 5)], ("C", 2), [("G", 5), ("C", 6), ("E", 6), ("D", 6)]),
    ([("B", 3), ("D", 4), ("G", 4), ("D", 5)], ("G", 2), [("G", 5), ("B", 5), ("D", 6), ("B", 5)]),
    ([("C", 4), ("E", 4), ("A", 4), ("B", 4)], ("A", 2), [("A", 5), ("C", 6), ("E", 6), ("C", 6)]),
    ([("C", 4), ("F", 4), ("A", 4), ("E", 5)], ("F", 2), [("F", 5), ("A", 5), ("C", 6), ("G", 5)]),
]


def env(n, attack, release):
    e = np.ones(n)
    a = min(n, int(attack * SR))
    r = min(n - a, int(release * SR))
    if a:
        e[:a] = np.sin(np.linspace(0, np.pi / 2, a)) ** 2
    if r:
        e[n - r :] *= np.cos(np.linspace(0, np.pi / 2, r)) ** 2
    return e


def pad_note(f, n, rng):
    t = np.arange(n) / SR
    out = np.zeros((n, 2))
    for ch, cents in enumerate((-4, 4)):
        ff = f * 2 ** (cents / 1200)
        ph = rng.uniform(0, 2 * np.pi)
        wobble = 1 + 0.002 * np.sin(2 * np.pi * 0.21 * t + ph)
        s = (
            np.sin(2 * np.pi * ff * wobble * t + ph)
            + 0.35 * np.sin(2 * np.pi * 2 * ff * t + ph)
            + 0.12 * np.sin(2 * np.pi * 3 * ff * t)
        )
        out[:, ch] = s
    return out


def pluck(f, n):
    t = np.arange(n) / SR
    s = np.sin(2 * np.pi * f * t) + 0.25 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t * 9)
    return s * np.exp(-t * 3.2) * np.minimum(1, t / 0.004)


def reverb(x, seconds=2.6, decay=0.55, seed=3):
    rng = np.random.default_rng(seed)
    n = int(seconds * SR)
    t = np.arange(n) / SR
    out = np.zeros_like(x)
    size = 1 << int(np.ceil(np.log2(len(x) + n)))
    for ch in range(2):
        ir = rng.standard_normal(n) * np.exp(-t / decay)
        ir[: int(0.012 * SR)] = 0
        ir /= np.sqrt(np.sum(ir**2))
        y = np.fft.irfft(np.fft.rfft(x[:, ch], size) * np.fft.rfft(ir, size), size)[: len(x)]
        out[:, ch] = y
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--seconds", type=float, default=140)
    a = ap.parse_args()
    rng = np.random.default_rng(2026)
    total = int((a.seconds + 4) * SR)
    mix = np.zeros((total, 2))
    bar_n = int(BAR * SR)
    bars = int(np.ceil(a.seconds / BAR)) + 1
    for b in range(bars):
        pad, bass, arp = CHORDS[b % 4]
        start = b * bar_n
        # pad: overlaps into the next bar so chords breathe into each other
        n = int(bar_n * 1.35)
        n = min(n, total - start)
        if n <= 0:
            break
        e = env(n, 1.1, 1.4)[:, None]
        for name, octv in pad:
            mix[start : start + n] += 0.055 * pad_note(hz(name, octv), n, rng) * e
        # bass, soft sine on the root
        t = np.arange(n) / SR
        mix[start : start + n] += (0.09 * np.sin(2 * np.pi * hz(*bass) * t) * env(n, 0.4, 1.2))[:, None]
        # music-box line: eighth notes, sparse, enters after the first two bars
        if b >= 2:
            for k in range(8):
                if rng.random() < (0.35 if k % 2 else 0.6):
                    note = arp[(k // 2 + b) % len(arp)]
                    s0 = start + int(k * BEAT / 2 * SR)
                    m = min(int(2.2 * SR), total - s0)
                    if m <= 0:
                        continue
                    p = 0.045 * pluck(hz(*note), m)
                    pan = 0.5 + 0.35 * np.sin(k * 1.3 + b)
                    mix[s0 : s0 + m, 0] += p * (1 - pan)
                    mix[s0 : s0 + m, 1] += p * pan
    wet = reverb(mix)
    out = 0.72 * mix + 0.55 * wet
    out = out[: int(a.seconds * SR)]
    out /= np.max(np.abs(out)) + 1e-9
    out *= 0.6
    fade = int(3 * SR)
    out[:fade] *= np.linspace(0, 1, fade)[:, None]
    out[-fade:] *= np.linspace(1, 0, fade)[:, None]
    sf.write(a.out, out.astype(np.float32), SR)
    print(f"wrote {a.out} ({a.seconds:.1f}s)")


if __name__ == "__main__":
    main()
