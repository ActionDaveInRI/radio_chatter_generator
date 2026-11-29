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
CAST = {
    "tug": ("Aiden", "An experienced tug driver with a dry, low conversational delivery. You know the deckhand well. Let the more casual words run together."),
    "deck": ("Ryan", "A hands-on deckhand talking to a familiar partner. Forward, alert, a little winded from moving. Land the concrete detail and get off the mic."),
    "control": ("Serena", "A harbor dispatcher near the end of shift. Warm, steady middle register. Let the berth number or obstacle carry the weight of the sentence."),
    "pilot": ("Vivian", "A focused test pilot in a cramped cockpit. Light, quick delivery, thinking while speaking. Keep the side and the instrument reading clear."),
    "wing": ("Uncle_Fu", "A seasoned chase pilot with a low, patient speaking voice. You're looking through the canopy as you talk. Give observations room to land."),
    "tower": ("Sohee", "A flight director who knows both pilots by voice. Even pace, quiet authority. Deliver instructions personally, with a clean finish."),
}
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
    ("quay", "traffic.inbound", "control", "Knuckle, is that you outside berth four?"),
    ("quay", "traffic.inbound", "tug", "That's me. Same dent in the bow."),
    ("quay", "tow.lost", "tug", "Latch, my winch just ran light. Can you see the cable drum?"),
    ("quay", "tow.lost", "deck", "There's your cable drum. One yellow strap trailing."),
    ("strait", "drive.hot", "pilot", "Morrow, can you see my left pack? I've got a hot light."),
    ("strait", "drive.hot", "wing", "White vapor on the left. I can see it from here."),
    ("strait", "flight.recalled", "tower", "Leave the last pass for tomorrow. I'll tell the hangar."),
]

def takes():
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
                            voice, character_note = CAST[who]
                            direction = character_note + " " + ACT[move]
                            if beat["priority"] == 2:
                                direction += " This is time-sensitive. Tighten the pace, keep your voice level."
                            spoken = re.sub(r"\bQuay\b", "Key", text)
                            digest = sha256("\n".join((pack["id"], event, who, text)).encode()).hexdigest()
                            spec = dict(id="rc-" + digest[:16], character=who, text=spoken,
                                        engine=ENGINE, voice=voice, instruct=direction,
                                        seed=int(digest[:8], 16) & 0x7fffffff)
                            rows.append((pack["id"], event, who, text, spec))
    return rows

def audition(rows):
    lookup = {row[:4]: row for row in rows}
    return [lookup[key] for key in AUDITION]

def jobs(rows):
    for start in range(0, len(rows), 48):
        yield {"name": f"radio-cast-{start // 48 + 1:02d}", "format": "wav",
               "lines": [row[-1] for row in rows[start:start + 48]]}

def write_jobs(folder):
    folder.mkdir(parents=True, exist_ok=True)
    rows = takes()
    preview = dict(name="radio-cast-audition", format="wav", lines=[r[-1] for r in audition(rows)])
    for job in [preview, *jobs(rows)]:
        (folder / (job["name"] + ".json")).write_text(json.dumps(job, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    write_jobs(parser.parse_args().folder)
