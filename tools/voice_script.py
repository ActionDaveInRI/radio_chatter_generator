"""Build Smart Voice Workshop jobs from the receiver's actual utterances."""
from argparse import ArgumentParser
from hashlib import sha256
from itertools import product
import json
from pathlib import Path
import re

PACKS = Path(__file__).resolve().parents[1] / "radio" / "packs"
OWNER = {"ask", "commit", "own", "shared"}
ENGINE = "qwen-1.7b"
ACT = {
    "ask": "You genuinely need an answer. Give the question a small lift and leave room for a reply.",
    "report": "Catch your partner's attention, then tell them the single thing you just saw.",
    "answer": "They just asked you a question. Come straight back with what you can see.",
    "commit": "Make the decision out loud. Settle the pitch as you decide what to do.",
    "own": "You've noticed it yourself. Give them the fact, then the next action.",
    "ack": "A quick, familiar acknowledgment. Your partner already understands the situation.",
    "shared": "Both of you can see it. Quietly divide the work between you.",
}
# Two short scenes for comparing delivery across all six roles.
AUDITION = [
    ("quay", "traffic.inbound", "control", "Tug Knuckle, is that you outside number four?"),
    ("quay", "traffic.inbound", "tug", "That's me. Same dent in the bow."),
    ("quay", "tow.lost", "tug", "Latch, my winch just ran light. Can you see the cable drum?"),
    ("quay", "tow.lost", "deck", "There's your cable drum. One yellow strap trailing."),
    ("strait", "drive.hot", "pilot", "Morrow, can you see my left pack? I've got a hot light."),
    ("strait", "drive.hot", "wing", "White vapor on the left. I can see it from here."),
    ("strait", "flight.recalled", "tower", "Leave the last pass for tomorrow. I'll tell the hangar."),
]

def takes(pickups_only=False):
    rows = []
    for path in sorted(PACKS.glob("*.radio.json")):
        pack = json.loads(path.read_text(encoding="utf-8"))
        for event, beat in pack["events"].items():
            seen = set()
            for moves in (beat["moves"], *beat.get("after", {}).values()):
                for move, choices in moves.items():
                    who = beat["crew"][0 if move in OWNER else 1]
                    for template in choices:
                        slots = list(dict.fromkeys(re.findall(r"{(\w+)}", template)))
                        for values in product(*(pack["slots"][key] for key in slots)):
                            text = template.format(**dict(zip(slots, values)))
                            if (who, text) in seen:
                                continue
                            seen.add((who, text))
                            speaker = pack["speakers"][who]
                            voice, character_note = speaker["voice"], speaker["direction"]
                            direction = character_note + " " + ACT[move]
                            if beat["priority"] == 2:
                                direction += " This is time-sensitive. Tighten the pace, keep your voice level."
                            spoken = re.sub(r"\bQuay\b", "Key", text)
                            digest = sha256("\n".join((pack["id"], event, who, text)).encode()).hexdigest()
                            notes = pack.get("audio", {}).get("pickups", {})
                            note = notes.get(who + "|" + text) or notes.get(who + "|" + template, {})
                            if pickups_only and not note:
                                continue
                            if note.get("direction"):
                                direction += " " + note["direction"]
                            if "spoken" in note:
                                spoken = note["spoken"].format(**dict(zip(slots, values)))
                            seed = note.get("seed", int(digest[:8], 16) & 0x7fffffff)
                            spec = dict(id="rc-" + digest[:16], character=who, text=spoken,
                                        engine=ENGINE, voice=voice, instruct=direction,
                                        seed=seed)
                            rows.append((pack["id"], event, who, text, spec))
    return rows

def audition(rows, required=True):
    lookup = {row[:4]: row for row in rows}
    if not all(key in lookup for key in AUDITION):
        if required:
            raise ValueError("The cast reel needs the seven original audition lines across both starter packs.")
        return []
    return [lookup[key] for key in AUDITION]

def pickups(rows):
    chosen = {r[-1]["id"] for r in takes(pickups_only=True)}
    return [r for r in rows if r[-1]["id"] in chosen]

def jobs(rows, max_lines=48):
    lines, characters, number = [], 0, 1
    for row in rows:
        line = row[-1]
        length = len(line["text"])
        if length > 600 or len(line["instruct"]) > 600:
            raise ValueError(f"Smart Voice Workshop accepts up to 600 characters for text and direction: {line['id']}")
        if len(lines) == max_lines or characters + length > 12000:
            yield {"name": f"radio-cast-{number:02d}", "format": "wav", "lines": lines}
            lines, characters, number = [], 0, number + 1
        lines.append(line)
        characters += length
    if lines:
        yield {"name": f"radio-cast-{number:02d}", "format": "wav", "lines": lines}

def choose(rows, ids):
    if not ids:
        return rows
    missing = set(ids) - {r[0] for r in rows}
    if missing:
        raise ValueError(f"Unknown pack: {', '.join(sorted(missing))}")
    return [r for r in rows if r[0] in ids]

def studio_jobs(rows):
    batches = list(jobs(rows))
    scene = audition(rows, required=False)
    if scene:
        batches.append(dict(name="radio-cast-audition", format="wav", lines=[r[-1] for r in scene]))
    for i, batch in enumerate(jobs(pickups(rows), max_lines=8), 1):
        batches.append({**batch, "name": f"radio-cast-pickups-{i:02d}"})
    return batches

def write_jobs(folder, rows):
    folder.mkdir(parents=True, exist_ok=True)
    for job in studio_jobs(rows):
        (folder / (job["name"] + ".json")).write_text(json.dumps(job, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--pack", action="append", help="Limit the session to a pack ID; repeat to select several")
    args = parser.parse_args()
    write_jobs(args.folder, choose(takes(), args.pack))
