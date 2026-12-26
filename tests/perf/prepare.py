"""Create deterministic offline speech fixtures for the real-time matrix."""

import json
import pathlib
import wave

import numpy as np
from scipy.signal import lfilter

P = pathlib.Path(".work/qa")
src = P / "varied"
dst = P / "runs"
dst.mkdir(exist_ok=True)
cases = json.loads(
    pathlib.Path(__file__).with_name("scenarios.json").read_text(encoding="utf8")
)
entries = json.loads((src / "index.json").read_text(encoding="utf8"))
if len(entries) != 240:
    raise RuntimeError(
        "Expected 40 utterances in two voices and three rates. Check installed Windows voices."
    )
rng = np.random.default_rng(71211)


def audio(name):
    with wave.open(str(src / (name + ".wav"))) as w:
        s = (
            np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float64)
            / 32768
        )
    valid = np.where(abs(s) > 0.006)[0]
    return s[max(0, valid[0] - 1024) : min(len(s), valid[-1] + 1024)]


def generate(name, entries, environment):
    path = dst / (name + ".wav")
    marks = []
    n = 0
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))

        def add(samples, noise):
            nonlocal n
            if noise > 0:
                f = rng.normal(0, noise, len(samples))
                pink = lfilter([0.22], [1, -0.965], f)
                samples = (
                    samples
                    + pink
                    + 0.25 * f
                    + np.sin((np.arange(len(f)) + n) * (2 * np.pi * 60 / 16000)) * noise
                )
            out.writeframes((np.clip(samples, -1, 1) * 32766).astype("<i2").tobytes())
            n += len(samples)

        noise = {
            "clear": 0.0,
            "indoor": 0.00165,
            "quiet": 0.00085,
            "far": 0.002,
            "fast": 0.0008,
        }[environment]
        add(np.zeros(16000 * 8), noise)
        for i, sample in enumerate(entries):
            source = audio(sample["name"])
            gain = {
                "clear": 1.0,
                "indoor": 0.65,
                "quiet": 0.26,
                "far": 0.45,
                "fast": 1,
            }[environment]
            s = source * gain
            if environment in ("indoor", "far"):
                response = np.zeros(3200)
                response[0] = 1
                for delta, weight in [
                    (310, 0.17),
                    (611, 0.09),
                    (780, 0.04),
                    (1256, 0.065),
                    (2500, 0.03),
                ]:
                    response[delta] = weight * (1.9 if environment == "far" else 1.0)
                from scipy.signal import fftconvolve

                s = fftconvolve(s, response)
            start = n / 16
            add(s, noise)
            end = start + len(source) / 16 - 64
            gap = 1750 if environment != "fast" else 930
            add(np.zeros(16 * gap), noise)
            if (i + 1) % 10 == 0:
                extra = np.zeros(16000 * 4)
                if environment != "clear":
                    for t in range(2900, 45000, 5700):
                        extra[t : t + 500] += rng.normal(0, 0.045, 500) * np.exp(
                            -np.arange(500) / 100
                        )
                add(extra, noise)
            marks.append(
                {
                    "i": sample["i"],
                    "voice": sample["voice"],
                    "rate": sample["rate"],
                    "request": sample["transcript"],
                    "start": round(start),
                    "end": round(end),
                    "expect": cases[sample["i"]][1],
                }
            )
        add(np.zeros(16000 * 5), noise)
    (dst / (name + ".json")).write_text(
        json.dumps(
            {"ms": n / 16, "marks": marks, "mode": environment}, ensure_ascii=False
        ),
        encoding="utf8",
    )
    print(name, "samples", len(marks), "s", round(n / 16000))


for key in ("clear", "indoor", "quiet", "far", "fast"):
    generate(key, entries, key)
generate("pilot", entries[:6] + [entries[i] for i in (21, 23, 26, 31)], "clear")
