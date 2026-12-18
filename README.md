# Clip Envelope

A Max for Live audio effect that shapes the volume of whatever Session clip is
playing on its track, restarting on every note (MIDI clips) or transient (audio
clips).

- **Release**: how much of each note is left. 100% leaves it whole; 50% holds it
  for half its length and fades it out over the other half; 5%, the lowest, is
  a short blip.
- **Attack**: how slowly each note rises. 0% is instant; 100% rises until the
  release starts.

A transient's length is the gap to the next one. Attack 0% with Release 100%
leaves the sound alone. The volume crosses to each note's opening level in the
5 ms before it, so changing notes doesn't click.

`Clip Envelope Exponential` is the same device with analog-style curves instead of
straight lines: the attack rises fast and rounds off near the top, the release
falls fast and tails off.

`Clip Envelope Click Test` uses the same engine to click on every note or
transient, for checking the timing by ear.

## Where the transients come from

Live's API doesn't offer them, so the device reads the `.asd` analysis file Live
saves beside the sample (layout in `src/core.js`). It is undocumented, so a Live
update could break it.

## Grooves

A clip's groove moves the envelope with it: quantize, timing and the global groove
amount. Live's API doesn't share a groove's pattern, so the device carries a table
of every Core Library and User Library groove and finds the clip's by name. After
saving a new groove, run `python3 tools/grooves.py` and rebuild. A groove it can't
find shows as "unknown groove" and is only quantized. Random isn't followed.

## Limits

- Session clips only, and audio clips need Warp on and an `.asd`. Otherwise the
  sound passes through and the device says why.
- It finds a launched clip within about 30 ms, so a hit right on the launch can
  be missed the first time round.

## Build and test

    node --test
    python3 tools/build.py

`src/core.js` is the file reading and beat maths, `src/engine.genexpr` the
per-sample envelope, `src/device.js` the part that talks to Live.
`tools/build.py --measure DIR` builds a device that records the track, the click
and the gain to one file.
