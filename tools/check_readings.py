"""Transcribe a recorded batch and flag missing words, directions and berth numbers."""
from argparse import ArgumentParser
from collections import Counter
from difflib import SequenceMatcher
import json
from pathlib import Path
import re
import subprocess

from voice_script import takes

NEGATIVE = {"no", "not", "never", "nothing", "hasnt", "havent", "hadnt", "isnt", "arent",
            "cant", "wont", "dont", "doesnt", "didnt", "wasnt", "wouldnt", "couldnt", "shouldnt"}

def words(text):
    # Transcription commonly spells call signs, numbers and nautical homophones differently.
    s = text.lower().replace("’", "'").replace("'", "").replace("-", " ")
    aliases = {"2":"two", "4":"four", "6":"six", "berth":"birth", "buoy":"boy", "knuckles":"knuckle",
               "mauro":"morrow", "moro":"morrow", "tomorrows":"tomorrow", "vapour":"vapor", "grey":"gray", "tow":"toe",
               "quay":"key"}
    for spaced in ("flat bed", "sea wall", "deck hand", "break water"):
        s = s.replace(spaced, spaced.replace(" ", ""))
    result = [aliases.get(w, w) for w in re.findall(r"[a-z]+|\d+", s)]
    for i in range(1, len(result)):
        if result[i-1] in {"birth", "number", "dock"}:
            result[i] = {"too": "two", "to": "two", "for": "four"}.get(result[i], result[i])
    return result

def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("speech", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("recordings", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    paths = sorted(args.recordings.glob("rc-*.wav"))
    if not paths:
        parser.error("no recordings")
    specs = {r[-1]["id"]: r[-1] for r in takes()}
    result = subprocess.run([str(args.speech.resolve()), "asr", str(args.model.resolve()), "--language", "en",
                             "--format", "json", "--threads", "4", *map(str, paths)], check=True,
                            stdout=subprocess.PIPE, text=True, timeout=1200)
    reads = {}
    for message in result.stdout.splitlines():
        if not message.strip():
            continue
        row = json.loads(message)
        ident = Path(row["file"]).stem
        ref, heard = specs[ident]["text"], row["text"]
        a, b = words(ref), words(heard)
        # A line about the left pack should not turn into a line about the right one.
        critical = {"left","right","two","four","six"}
        fact_diff = (Counter(w for w in a if w in critical) != Counter(w for w in b if w in critical))
        sign_diff = bool(NEGATIVE.intersection(a)) != bool(NEGATIVE.intersection(b))
        missed_name = a and a[0] in {"morrow","kite","knuckle","latch","key","breakwater"} and a[0] not in b[:2]
        score = SequenceMatcher(None, a, b, autojunk=False).ratio()
        reads[ident] = dict(text=ref, transcript=heard, word_match=round(score,3), check=bool(score < .82 or fact_diff or sign_diff or missed_name))
        if reads[ident]["check"]:
            print(f"{ident}: {ref}  |  heard: {heard}", flush=True)
    if set(reads) != {p.stem for p in paths}:
        raise ValueError("Incomplete transcription results")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(reads, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Transcribed {len(reads)} performances; {sum(r['check'] for r in reads.values())} flagged for review.")

if __name__ == "__main__":
    main()
