#!/usr/bin/env python3
"""Read the timing out of Live's groove files into src/grooves.json.

  python3 tools/grooves.py     after adding a groove to the User Library

Live's API gives a clip's groove a name and amounts but not its pattern, so the
device looks the pattern up by file name. Patterns are [length in beats, note
starts...]. Core Library files come as plain XML, gzipped XML, or Ableton's binary.
"""
import gzip
import json
import os
import re
import struct
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE = Path("/Applications/Ableton Live 13 Beta.app/Contents/App-Resources/Core Library/Utilities/Grooves")
NOTE = b"\x0dMidiNoteEvent"
RECORD = 25  # time f64, duration f64, velocity f32, off velocity f32, enabled u8


def user_library():
    """Where Live says the User Library is (it can be moved), newest version first."""
    override = os.environ.get("ABLETON_USER_LIBRARY")
    if override:
        return Path(override)
    prefs = Path.home() / "Library/Preferences/Ableton"
    for cfg in sorted(prefs.glob("Live */Library.cfg"), key=lambda p: p.stat().st_mtime, reverse=True):
        block = re.search(r"<UserLibrary>.*?</UserLibrary>", cfg.read_text(errors="replace"), re.S)
        if block:
            name = re.search(r'<ProjectName Value="([^"]*)"', block[0])[1]
            return Path(re.search(r'<ProjectPath Value="([^"]*)"', block[0])[1]) / name
    raise SystemExit("No Library.cfg names the User Library; set ABLETON_USER_LIBRARY")


def whole_length(times):
    """The binary files' length, from their notes: the next 1, 2, 4... beats up."""
    length = 1
    while length <= max(times) + 0.01:
        length *= 2
    return length


def read_binary(data):
    times, at = [], data.find(NOTE)
    while at >= 0:
        count = struct.unpack_from("<I", data, at - 6)[0]
        start = at + len(NOTE)
        if 0 < count < 1000 and start + count * RECORD <= len(data):
            rows = [struct.unpack_from("<dd", data, start + k * RECORD) for k in range(count)]
            if all(-1 <= t < 256 and 0 < d <= 16 for t, d in rows):
                times += [t for t, _ in rows]
        at = data.find(NOTE, at + 1)
    return (whole_length(times), times) if times else None


def read(path):
    data = path.read_bytes()
    if data[:4] == b"\xab\x1e\x56\x78":
        return read_binary(data)
    root = ET.fromstring(gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data)
    clip = root.find(".//Groove//MidiClip")
    if clip is None:
        return None
    times = [float(n.get("Time")) for n in clip.iter("MidiNoteEvent")]
    length = float(clip.find("Loop/LoopEnd").get("Value")) - float(clip.find("Loop/LoopStart").get("Value"))
    return (length, times) if times else None


def table(folder):
    out, unread = {}, []
    for path in sorted(folder.rglob("*.agr")):
        found = read(path)
        if found:
            out[path.stem] = [found[0]] + sorted({round(t, 4) for t in found[1]})
        else:
            unread.append(path.name)
    print(f"{folder}: {len(out)} read, could not read {unread}")
    return out


if __name__ == "__main__":
    grooves = {"core": table(CORE), "user": table(user_library() / "Grooves")}
    vamp = ROOT.parent / "vamp/Vamp Devices/Grooves"
    if vamp.is_dir():
        grooves["user"].update(table(vamp))
    (ROOT / "src/grooves.json").write_text(json.dumps(grooves, separators=(",", ":"), sort_keys=True) + "\n")
