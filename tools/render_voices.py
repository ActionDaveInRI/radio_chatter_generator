"""Master Smart Voice Workshop WAVs into seekable, game-ready radio banks."""
from argparse import ArgumentParser
from array import array
from collections import defaultdict
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path
from random import Random
import shutil
import subprocess
import sys
import tempfile
import wave
from zipfile import ZipFile

from voice_script import PACKS, audition, choose, takes

RATE = 24000
MIX = ("highpass=f=125:p=1,lowpass=f=7200:p=1,"
       "acompressor=threshold=0.15:ratio=1.7:attack=8:release=100")
ROOT = PACKS.parents[1]

def collect(sources, expected):
    """Accept named PCM masters or verified WAV batches exported by Smart Voice Workshop."""
    found = {}
    def add(ident, raw):
        if ident in expected:
            if ident in found and raw != found[ident]:
                raise ValueError(f"Two distinct recordings for {ident}. Select one take.")
            found[ident] = raw
    def read_export(archive, file):
        manifest = json.loads(archive.read("dialogue.json"))
        if manifest.get("app") != "Smart Voice Workshop" or manifest.get("format") != "wav":
            raise ValueError(f"Expected a Smart Voice Workshop WAV export: {file}")
        for item in manifest["lines"]:
            spec = expected.get(item["id"])
            if spec is None:
                continue
            for field in ("text", "voice", "engine", "instruct", "seed"):
                if item.get(field) != spec[field]:
                    raise ValueError(f"Stale {field} in recording {item['id']} in {file}")
            raw = archive.read(item["file"])
            if sha256(raw).hexdigest() != item["sha256"]:
                raise ValueError(f"Damaged take in {file}: {item['id']}")
            add(item["id"], raw)
    for source in sources:
        if not source.exists():
            raise FileNotFoundError(source)
        files = sorted(source.rglob("*")) if source.is_dir() else [source]
        for file in files:
            if file.suffix.lower() == ".zip":
                with ZipFile(file) as archive:
                    if "dialogue.json" in archive.namelist():
                        read_export(archive, file)
                    else:
                        for name in archive.namelist():
                            p = Path(name)
                            if p.suffix == ".wav" and p.stem in expected:
                                add(p.stem, archive.read(name))
            elif file.suffix.lower() == ".wav" and file.stem in expected:
                add(file.stem, file.read_bytes())
    missing = sorted(expected.keys() - found.keys())
    if missing:
        raise ValueError(f"Missing {len(missing)} takes, starting with {', '.join(missing[:4])}")
    return found

def little_endian(pcm):
    data = array("h", pcm)
    if sys.byteorder != "little":
        data.byteswap()
    return data.tobytes()

def read_take(raw, ffmpeg, spec):
    with wave.open(BytesIO(raw)) as wav:
        if (wav.getnchannels(), wav.getframerate(), wav.getsampwidth()) != (1, RATE, 2):
            raise ValueError(f"{spec['id']} requires mono 24 kHz PCM16")
        limit = max(24, len(spec["text"]) / 6 + 12)
        if not .25 * RATE < wav.getnframes() < limit * RATE:
            raise ValueError(f"Unexpected raw duration for {spec['id']}")
    result = subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "1",
                             "-filter_threads", "1", "-i", "pipe:0", "-af", MIX, "-f", "s16le", "-"],
                            input=raw, stdout=subprocess.PIPE, check=True)
    data = array("h")
    data.frombytes(result.stdout)
    if sys.byteorder != "little":
        data.byteswap()
    # Find voiced regions in 10 ms blocks, leaving room for quiet consonants and breath.
    step = RATE // 100
    energy = [math.sqrt(sum(x*x for x in data[i:i+step]) / len(data[i:i+step]))
              for i in range(0, len(data), step)]
    peak = max(energy, default=0)
    gate = max(24, peak * .012)
    active = [i for i, level in enumerate(energy) if level > gate]
    if not active or peak < 100:
        raise ValueError(f"Silent recording for {spec['id']}")
    start = max(0, (active[0] - 5) * step)
    end = min(len(data), (active[-1] + 9) * step)
    data = data[start:end]
    level = sorted(energy[i] for i in active)[int(.7 * (len(active)-1))]
    gain = min(3.2, 4400 / max(1, level), 28900 / max(map(abs, data)))
    out = array("h", (round(x*gain) for x in data))
    fade = min(96, len(out)//2)
    for i in range(fade):
        out[i] = round(out[i]*i/fade)
        out[-i-1] = round(out[-i-1]*i/fade)
    # A brief handset edge leaves the voice and the silence between replies intact.
    rng = Random(spec["id"])
    def click(ms, amplitude):
        n = round(ms * RATE / 1000)
        prev = 0.
        vals = array("h")
        for i in range(n):
            sample = rng.uniform(-1, 1)
            vals.append(round((sample-prev) * amplitude * math.exp(-5*i/n)))
            prev = sample
        return vals
    return click(12, 180) + out + click(28, 330)

def encode(path, pcm, ffmpeg):
    subprocess.run([ffmpeg, "-nostdin", "-y", "-loglevel", "error", "-f", "s16le", "-ar", str(RATE),
                    "-ac", "1", "-i", "pipe:0", "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", "80k",
                    str(path)], input=little_endian(pcm), check=True)

def build(rows, sources, destination, only_audition, ffmpeg):
    scene = audition(rows, required=only_audition)
    chosen = scene if only_audition else rows
    expected = {r[-1]["id"]: r[-1] for r in chosen}
    raw = collect(sources, expected)
    groups = defaultdict(list)
    for row in chosen:
        groups[row[:2]].append(row)
    banks = defaultdict(dict)
    scene_pcm = {}
    audition_ids = {r[-1]["id"] for r in scene}
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        stage = Path(temp)
        for (pack, event), group in groups.items():
            joined = array("h")
            index = {}
            for _, _, who, text, spec in group:
                pcm = read_take(raw[spec["id"]], ffmpeg, spec)
                if spec["id"] in audition_ids:
                    scene_pcm[spec["id"]] = pcm
                if not only_audition:
                    index[who + "|" + text] = [round(len(joined)/RATE, 6), round(len(pcm)/RATE, 6)]
                    joined.extend(pcm)
                    joined.extend([0] * round(.09 * RATE))
            if not only_audition:
                temporary = stage / "bank.mp3"
                encode(temporary, joined, ffmpeg)
                digest = sha256(temporary.read_bytes()).hexdigest()[:12]
                name = f"{pack}-{event.replace('.', '-')}-{digest}.mp3"
                bank = stage / "radio" / "packs" / "takes" / "studio" / name
                bank.parent.mkdir(parents=True, exist_ok=True)
                temporary.replace(bank)
                banks[pack]["takes/studio/" + name] = index
        for pack, index in banks.items():
            definition = json.loads((PACKS / (pack + ".radio.json")).read_text(encoding="utf-8"))
            (stage / "radio" / "packs" / definition["audio"]["index"]).write_text(
                json.dumps(index, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        reel = array("h")
        for i, row in enumerate(scene):
            if i:
                # The first scene goes from berth traffic to a loose tow; the second cuts to flight test.
                gap = .88 if i in (2, 4) else .28
                reel.extend([0] * round(gap * RATE))
            reel.extend(scene_pcm[row[-1]["id"]])
        if reel:
            encode(stage / "cast-audition.mp3", reel, ffmpeg)
        files = [p for p in stage.rglob("*") if p.is_file()]
        # Move content-addressed banks before the indices that reference them. A failed render publishes nothing.
        for file in sorted(files, key=lambda p: p.suffix == ".json"):
            final = destination / file.relative_to(stage)
            final.parent.mkdir(parents=True, exist_ok=True)
            file.replace(final)
    print(f"Mastered {len(chosen)} takes and {len(banks)} channel indices.")
    if reel:
        print(f"Cast audition runs {len(reel)/RATE:.1f}s.")

def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("sources", type=Path, nargs="+", help="Recorded WAV folder(s) or studio export ZIP(s)")
    parser.add_argument("--output", type=Path, default=ROOT)
    parser.add_argument("--pack", action="append", help="Build only this pack; repeat to select several")
    parser.add_argument("--audition", action="store_true", help="Master the seven-line preview only")
    parser.add_argument("--ffmpeg", default=shutil.which("ffmpeg") or "ffmpeg")
    args = parser.parse_args()
    build(choose(takes(), args.pack), args.sources, args.output, args.audition, args.ffmpeg)

if __name__ == "__main__":
    main()
