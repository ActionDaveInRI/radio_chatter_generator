# Radio Chatter

A two-way radio for browser games and a standalone receiver for listening to an orbital salvage crew or a coastal flight test. The desk simulates a working shift. In a game, your simulation owns the facts and sends them to the receiver.

[Open the receiver](https://actiondaveinri.github.io/radio_chatter_generator/) · [Play the docking trial](https://actiondaveinri.github.io/radio_chatter_generator/examples/berth.html) · [Download the game kit](https://actiondaveinri.github.io/radio_chatter_generator/radio-chatter-kit.zip) · [Original experiments](https://actiondaveinri.github.io/radio_chatter_generator/versions/)

## Run it

Serve the project directory with any static server, for example `python3 -m http.server 8000`. Open `http://localhost:8000/` and press **Open receiver**. **Loose cargo** and **Hot drive** start specific situations. Changing the sightline and triggering the same situation again holds its cargo or drive side and incident sequence steady for comparison. **Automatic traffic** starts further work when the current job finishes. **Pace** adjusts the gaps between world events.

The kit includes the desk, docking trial, source, dialogue and voice assets. After downloading, it runs on localhost offline. A game only needs `radio/` and its chosen pack and voice banks.

## Give your game a radio

Load the pack before enabling your game's start or sound button. Call `start()` in that button's click handler. The first send can happen immediately after the call. One receiver serializes speech for one channel.

```js
import { Radio } from './radio/radio.js';

const radio = await Radio.load('./radio/packs/quay.radio.json');
startButton.addEventListener('click', () => radio.start());
radio.addEventListener('transmission', ({ detail }) => {
  showSubtitle(detail.speaker, detail.text);
});

function onLineBreak(objectName) {
  return radio.send({
    v: 1, event: 'tow.lost', thread: 'tow-23',
    data: { cargo: objectName }, witnesses: ['deck'], cue: true
  });
}

function onCargoSecured() {
  return radio.send({
    v: 1, event: 'tow.secured', thread: 'tow-23', witnesses: ['deck']
  });
}
```

The same packet travels on an in-process event bus. Connect once and release it when the game scene unloads.

```js
const unbind = radio.connect(gameEvents);
gameEvents.dispatchEvent(new CustomEvent('radio:event', { detail: packet }));
unbind();
radio.dispose();
```

A game with its own mixer can pass `{ context, destination, volume: 0.7 }` as the second argument to `Radio.load`. Packed audio routes to that node. `radio.setVolume(0…1)` controls the radio. `radio.stop()` cancels playback and clears queued calls and incident memory. `start()` can reopen it. `radio.forget(thread)` retires an incident. `dispose()` releases owned resources and event-bus listeners. A supplied audio context belongs to the game.

## Event envelope, version 1

| Field | Meaning |
| --- | --- |
| `v` | Integer `1`. |
| `event` | A fact defined in the selected pack, for example `tow.lost`. |
| `thread` | Stable incident or job ID, up to 100 characters. Use a new ID for an unrelated job. |
| `data` | Optional flat map of strings or finite numbers. Fields carry forward within the thread. Each event lists its required fields. |
| `witnesses` | Optional array of IDs from the event's two-person crew. The first role operates or decides, the second observes or supports. Defaults to the second role. An empty array means neither has direct evidence. |
| `cue` | Optional boolean. The operator has an indirect clue, such as slack on the winch, and can ask about it. |
| `busy` | Optional boolean. A busy channel favors shorter exchanges. |

`send()` returns `{accepted, reason, id?}`. Unknown versions, malformed packets and missing data return a reason. A meaningful silence returns `accepted: true, reason: "quiet"`. Repeating an observation while its exchange is in progress returns `"pending"`. Resend the same fact and thread with a new witness when a previously hidden object becomes visible.

The receiver emits `transmission` with `speaker`, `who`, `text`, `thread`, `event`, `move`, `channel`, `priority`, `mode` and exchange `id`. Use `lineend` for subtitle timing during playback and clear your own display on scene teardown. `settled` reports the disposition of an exchange, including `complete`, `quiet`, `awaiting-witness`, `yielded`, `superseded`, `expired` and `stopped`. An urgent event can take the channel at the next turn boundary. A newer fact on the same thread supersedes queued commentary about the old fact. The queue holds up to 12 exchanges, with a 20-second start deadline or 40 seconds for urgent traffic. The receiver keeps up to 96 active threads.

## Where the variation comes from

A loose tow changes a fact in the world. If the deckhand sees it and the pilot feels the winch unload, the pilot asks. If only the deckhand has any clue, the deckhand calls first. If neither can see it, the pilot can ask into silence. A later sighting can answer the original question. When both already know a routine fact, there may be no reason to take the channel. Finishing a spoken report updates shared knowledge, so an interrupted exchange cannot teach the crew a reply that never aired.

The desk also carries physical consequences between jobs. A recovered pump housing can occupy the next tug's berth. A drive with a lingering fault can end a later test when the same side runs hot again. In the embedded receiver the host game supplies these transitions. Per-speaker wording and prior-event callbacks give the cast its voice. The authored vocabulary is finite. No transcript lookup is involved.

## Starter events

| Pack | Event | Required data |
| --- | --- | --- |
| Cinder Quay | `tow.lost`, `tow.missed`, `tow.secured` | `cargo` |
| Cinder Quay | `traffic.inbound`, `berth.held`, `berth.clear`, `ship.docked`, `approach.fast` | `berth` |
| Cinder Quay | `berth.cargo_hold` | `berth`, `cargo` |
| South Strait | `drive.hot`, `drive.lingers`, `drive.cool`, `flight.recalled` | `side` |
| South Strait | `visual.lost`, `visual.hint`, `visual.back` | `mark` |

The starter packs include prerecorded values for cargo (cable drum, pump housing, survey buoy), berths (two, four, six), drive sides (left, right) and landmarks (yellow crane, ferry slip, sea wall). Arbitrary values are accepted. A spoken line without a matching take tries an available local English device voice, then displays a timed caption. Device speech uses the system's speech output. Pass `{nativeSpeech:false}` to keep audio entirely in the game mixer. The desk labels the active output.

## Author another channel

Copy a `*.radio.json` file. Set `format` to `radio-chatter-pack/1`, define the cast in `speakers`, and add event entries. Each event defines a two-role `crew`, required `fields`, `priority` (0–2), a `shared` policy (`quiet` or `coordinate`) and phrase alternatives per conversational move. The operator voices `ask`, `commit`, `own` and `shared`. The observer voices `report`, `answer` and `ack`. Put field names inside braces. Optional `after` entries replace moves when a specific fact immediately preceded this one on the same thread. `slots` enumerates values to pre-voice. `scenarios` drives the standalone desk. The docking example uses only real game events.

To use new text right away, omit `audio` or let unmatched text use the fallback. To generate MP3 takes, set `audio.index` to a local clip index filename and run `python3 tools/render_voices.py quay` with the new pack ID in place of `quay`. Rendering uses the CMU Flite voices distributed with an FFmpeg build containing `flite` and `libmp3lame`. An index maps each MP3 bank to its `speaker|rendered text` entries, each holding a start time and duration in seconds. Studio recordings can use the same index. The player fetches banks on demand and caches two decoded banks.

Run `node --test tests/*.test.mjs` for the incident, scheduling and pack checks. Run `python3 tools/package_kit.py` to refresh the downloadable kit after editing the project.
