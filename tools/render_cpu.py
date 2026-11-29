"""Render a directed cast audition or one production batch using speech.cpp."""
from argparse import ArgumentParser
from pathlib import Path
import subprocess
import wave

from voice_script import audition, jobs, pickups, takes

def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("speech", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--batch", type=int, default=0, help="0 for audition; positive for production batches, negative for pickups")
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()
    rows = takes()
    batches = list(jobs(rows))
    selected = list(jobs(pickups(rows), max_lines=8)) if args.batch < 0 else batches
    if abs(args.batch) > len(selected):
        parser.error("batch out of range")
    lines = selected[abs(args.batch) - 1]["lines"] if args.batch else [r[-1] for r in audition(rows)]
    args.output.mkdir(parents=True, exist_ok=True)
    for nr, line in enumerate(lines, 1):
        path = args.output / (line["id"] + ".wav")
        print(f'{nr}/{len(lines)} {line["voice"]}   {line["text"]}', flush=True)
        subprocess.run([str(args.speech.resolve()), "tts", str(args.model.resolve()),
                        "--voice", line["voice"].lower(), "--language", "en", "--instructions", line["instruct"],
                        "--seed", str(line["seed"]), "--threads", str(args.threads), "--max-seconds", "18",
                        "-o", str(path), line["text"]], check=True, timeout=600)
        with wave.open(str(path)) as wav:
            duration = wav.getnframes() / wav.getframerate()
            if wav.getnchannels() != 1 or wav.getframerate() != 24000 or not .3 < duration < 17.9:
                raise ValueError(f"Unexpected take {line['id']}: {duration:.2f}s")

if __name__ == "__main__":
    main()
