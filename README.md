# Clip Envelope

A Max for Live audio effect that puts a volume envelope on every note or
transient of the Session clip playing on its track.

- **MIDI clips:** it follows the notes. Put it after the instrument.
- **Audio clips:** it follows the transients Live has saved for the sample.

It reads the clip instead of listening to the sound, so it knows each note's
length and when the next one starts.

## Install

Drag `dist/Clip Envelope Exponential.amxd` onto a track, or copy it into your
User Library under `Presets/Audio Effects/Max Audio Effect`. It needs Max for
Live, and has been used in Live 13 beta (13.0b32).

To update a copy already in a set, delete it from the track and drag the new one
in.

## Controls

| | |
|---|---|
| **Attack** | How slowly each note rises. 0% is instant; 100% rises until the release starts. |
| **Release** | How much of each note is left. 100% leaves it whole; 50% holds it for half its length and fades it out over the other half; 5%, the lowest, is a short blip. |

Both are shares of each note's own length. A transient's length is the gap to the
next one. A chord counts as one note, and a new note cuts off the one before.

Attack 0% with Release 100% leaves the sound alone.

The curves are analog-style: the attack rises fast and rounds off near the top, the
release falls fast and tails off. The volume glides to each note's opening level in
the 5 ms before it, so changing notes doesn't click.

## Status lines

| | |
|---|---|
| `16 notes`, `17 hits` | What it found in the clip |
| `groove` | It is following the clip's groove |
| `groove ?` | It doesn't know that groove's pattern, so it only follows the quantize |
| `No clip` | No Session clip is playing on the track |
| `Warp is off` | The audio clip needs Warp on |
| `No .asd file` | Live hasn't saved transients for that sample |
| `Error see Max` | Something went wrong; the Max window says what |

When it has nothing to follow, the sound passes through unchanged.

## Grooves

The envelope moves with the clip's groove: quantize, timing and the global groove
amount. Live's API doesn't share a groove's pattern, so the device carries a table
of the Core Library and User Library grooves and finds the clip's by name.

After saving a new groove, run `python3 tools/grooves.py` and rebuild.

## Limits

- Session clips only.
- It finds a launched clip within about 30 ms, so a hit right on the launch can be
  missed the first time round.
- A groove's Random amount can't be followed.
- How Live combines a groove's quantize and timing, and how it moves audio clips,
  is assumed, not measured.
- Transients come from Live's `.asd` files, whose format is undocumented. A Live
  update could break that.

## Click test

`dist/Clip Envelope Click Test.amxd` clicks on every note or transient, using the
same engine, to check the timing by ear.

## Build and test

Needs Python 3 and Node; nothing to install.

    python3 tools/build.py
    node --test

| | |
|---|---|
| `src/core.js` | Reads the `.asd`, and works out notes, warping and grooves |
| `src/device.js` | Talks to Live |
| `src/engine.genexpr` | The envelope itself, per sample |
| `src/grooves.json` | The groove patterns, made by `tools/grooves.py` |
| `tools/build.py` | Packs all of it into the devices in `dist/` |

`tools/build.py --measure DIR` builds a device that records the track, the click and
the gain to one file. It has never been run in Live.
