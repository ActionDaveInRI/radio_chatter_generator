"""Rebuild bundled radio voice atlases with Python 3 and FFmpeg (flite + libmp3lame)."""
import argparse
import array
import itertools
import json
import math
from pathlib import Path
import random
import re
import subprocess
import sys
import tempfile

RATE = 22050
FOLDER = Path(__file__).resolve().parents[1] / "radio" / "packs"
OWNER_MOVES = {"ask", "commit", "own", "shared"}

def all_lines(pack, beat):
    for moves in (beat["moves"], *beat.get("after", {}).values()):
        for move, alternatives in moves.items():
            who = beat["crew"][0 if move in OWNER_MOVES else 1]
            for template in alternatives:
                names = list(dict.fromkeys(re.findall(r"{(\w+)}", template)))
                for values in itertools.product(*(pack["slots"][name] for name in names)):
                    yield who, template.format(**dict(zip(names, values)))

def samples(raw):
    result = array.array("h")
    result.frombytes(raw)
    if sys.byteorder == "big":
        result.byteswap()
    return result

def render_bank(pack, event, beat, folder):
    out = array.array("h")
    clips = {}
    for who, text in dict.fromkeys(all_lines(pack, beat)):
        voice = pack["speakers"][who]["voice"]
        spoken = re.sub(r"\bQuay\b", "Key", text)
        (folder / "line.txt").write_text(spoken, encoding="utf-8")
        chain = (f"flite=textfile=line.txt:voice={voice},highpass=f=215,lowpass=f=3600,"
                 "acompressor=threshold=0.10:ratio=2.2:attack=5:release=65,"
                 "equalizer=f=1550:t=q:w=0.85:g=1.4")
        raw = subprocess.check_output(["ffmpeg","-nostdin","-loglevel","error","-f","lavfi","-i",chain,
                                       "-ar",str(RATE),"-ac","1","-f","s16le","-"], cwd=folder)
        data = samples(raw)
        first = max(0, next((i for i,x in enumerate(data) if abs(x)>170),0)-250)
        last = min(len(data),len(data)-next((i for i,x in enumerate(reversed(data)) if abs(x)>170),0)+800)
        data = data[first:last]
        if not data or max(map(abs,data)) < 300:
            raise ValueError(f"Silent synthesis: {text}")
        level = math.sqrt(sum(x*x for x in data)/len(data))
        gain = min(4.0, 4400 / max(1,level), 29500/max(map(abs,data)))
        rng = random.Random(who+text)
        def squelch(length, peak):
            previous = 0
            for i in range(length):
                n = rng.uniform(-1,1)
                yield int((n-previous)*peak*math.exp(-4*i/length))
                previous = n
        start = len(out)
        out.extend(squelch(int(.032*RATE),600))
        out.extend(int(gain*x) for x in data)
        out.extend(squelch(int(.065*RATE),1050))
        clips[who+"|"+text] = [round(start/RATE,5),round((len(out)-start)/RATE,5)]
        out.extend([0]*int(.09*RATE))
    if sys.byteorder == "big":
        out.byteswap()
    path = "takes/" + pack["id"] + "-" + event.replace(".", "-") + ".mp3"
    (FOLDER / "takes").mkdir(exist_ok=True)
    subprocess.run(["ffmpeg","-nostdin","-y","-loglevel","error","-f","s16le","-ar",str(RATE),"-ac","1",
                    "-i","pipe:0","-c:a","libmp3lame","-b:a","40k",str(FOLDER/path)],input=out.tobytes(),check=True)
    return path, clips

def render(pack, folder):
    index = dict(render_bank(pack, event, beat, folder) for event, beat in pack["events"].items())
    (FOLDER/pack["audio"]["index"]).write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":"))+"\n")
    print(f'{pack["title"]}: {sum(map(len, index.values()))} takes across {len(index)} banks', flush=True)

if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packs",nargs="*",help="Pack IDs; default is all.")
    ids=parser.parse_args().packs
    files=[FOLDER/(name+".radio.json") for name in ids] if ids else sorted(FOLDER.glob("*.radio.json"))
    with tempfile.TemporaryDirectory() as temp:
        for file in files:
            render(json.loads(file.read_text()), Path(temp))
