#!/usr/bin/env python3
"""Build the devices from src/.

  python3 tools/build.py            dist/: Clip Envelope, Clip Envelope Exponential, Clip Envelope Click Test
  python3 tools/build.py --measure DIR   DIR/Clip Envelope Measure.amxd: its Measure switch
                                    records track / click / gain to DIR/measure.wav
"""
import json
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src"
AUDIO_EFFECT = b"aaaa"
VERSION = {"major": 9, "minor": 2, "revision": 0, "architecture": "x64", "modernui": 1}
WIDTH = 124.0
EXPONENTIAL = 3  # halfway: the release is 15 dB down (straight: 6), the attack at 68% (straight: 50%)


class Patch:
    def __init__(self):
        self.boxes, self.lines = [], []

    def add(self, maxclass, ins, outs, **attrs):
        key = f"obj-{len(self.boxes) + 1}"
        n = len(self.boxes)
        self.boxes.append({"box": {
            "id": key, "maxclass": maxclass, "numinlets": ins, "numoutlets": len(outs),
            "outlettype": outs, "patching_rect": [20.0 + 200 * (n % 5), 20.0 + 60 * (n // 5), 160.0, 22.0], **attrs}})
        return key

    def obj(self, text, ins, outs, **attrs):
        return self.add("newobj", ins, outs, text=text, **attrs)

    def msg(self, text):
        return self.add("message", 2, [""], text=text)

    def wire(self, src, outlet, dst, inlet=0):
        self.lines.append({"patchline": {"source": [src, outlet], "destination": [dst, inlet]}})


def gen_patcher(curve):
    p = Patch()
    source = (SRC / "engine.genexpr").read_text()
    assert "Param curve(0);" in source
    source = source.replace("Param curve(0);", f"Param curve({curve});")
    ins = [p.obj(f"in {i}", 0, [""]) for i in (1, 2, 3)]
    code = p.add("codebox", 3, ["", ""], code=source.replace("\n", "\r\n"),
                 fontface=0, fontname="<Monospaced>", fontsize=12.0)
    outs = [p.obj(f"out {i}", 1, []) for i in (1, 2)]
    for i, o in enumerate(ins):
        p.wire(o, 0, code, i)
    for i, o in enumerate(outs):
        p.wire(code, i, o)
    return {"fileversion": 1, "appversion": VERSION, "classnamespace": "dsp.gen",
            "rect": [100.0, 100.0, 900.0, 700.0], "boxes": p.boxes, "lines": p.lines}


def script(log_path):
    core = (SRC / "core.js").read_text()
    core = core[:core.index('if (typeof module')]
    grooves = "const GROOVES = " + (SRC / "grooves.json").read_text().strip() + ";\n"
    return core + "\n" + grooves + (SRC / "device.js").read_text().replace("%LOG_PATH%", log_path)


def param(name, short, kind, low, top, initial, unit, hint, **more):
    return {"parameter_enable": 1, "varname": name, "annotation": hint, "saved_attribute_attributes": {"valueof": {
        "parameter_longname": name, "parameter_shortname": short, "parameter_type": kind, "parameter_mmin": low,
        "parameter_mmax": top, "parameter_initial": [initial], "parameter_initial_enable": 1,
        "parameter_unitstyle": unit, "parameter_modmode": 0, **more}}}


def device(kind, measure_dir=None, curve=0):
    p = Patch()
    js = p.add("v8.codebox", 1, ["", ""], code=script(f"{measure_dir}/log.txt" if measure_dir else ""),
               filename="none", fontface=0, fontname="<Monospaced>", fontsize=12.0,
               saved_object_attributes={"parameter_enable": 0})
    gen = p.obj("gen~", 3, ["signal", "signal"], patcher=gen_patcher(curve))
    ready, start = p.obj("live.thisdevice", 1, ["bang", "int", "int"]), p.msg("init ---segs")
    p.obj("buffer~ ---segs 200 2", 1, ["float", "bang"])
    p.wire(ready, 0, start)
    p.wire(start, 0, js)
    p.wire(js, 0, gen)

    sync = p.obj("plugsync~", 1, ["int", "int", "int", "float", "list", "float", "float", "int", "int"])
    phase = p.obj("plugphasor~", 1, ["signal", ""])
    beats, running = p.obj("sig~", 1, ["signal"]), p.obj("sig~", 1, ["signal"])
    p.wire(phase, 0, gen, 0)
    p.wire(sync, 6, beats)
    p.wire(beats, 0, gen, 1)
    p.wire(sync, 0, running)
    p.wire(running, 0, gen, 2)

    line = p.add("live.comment", 1, [], text="No clip playing", fontsize=9.5, textjustification=1,
                 presentation=1, presentation_rect=[2.0, 146.0, WIDTH - 4, 18.0])
    p.wire(js, 1, line)

    plug_in, plug_out = p.obj("plugin~", 2, ["signal", "signal"]), p.obj("plugout~", 2, ["signal", "signal"])

    def dial(name, low, initial, left, hint):
        return p.add("live.dial", 1, ["", "float"], presentation=1, presentation_rect=[left, 50.0, 44.0, 48.0],
                     **param(name, name, 0, low, 100.0, initial, 5, hint))

    if kind == "envelope" or kind == "measure":
        for name, low, initial, left, hint in (
                ("Attack", 0.0, 0.0, 14.0, "How slowly each note rises: 0% is instant, 100% rises until the release starts."),
                ("Release", 5.0, 100.0, 66.0, "How much of each note is left: 100% leaves it whole, lower fades it out sooner.")):
            d, to = dial(name, low, initial, left, hint), p.obj(f"prepend {name.lower()}", 1, [""])
            p.wire(d, 0, to)
            p.wire(to, 0, gen)
        for ch in (0, 1):
            vca = p.obj("*~", 2, ["signal"])
            p.wire(plug_in, ch, vca)
            p.wire(gen, 0, vca, 1)
            p.wire(vca, 0, plug_out, ch)
    else:
        d = dial("Click", 0.0, 50.0, 40.0, "Volume of the click on each note or transient.")
        scale, level = p.obj("* 0.01", 2, ["float"]), p.obj("*~ 0.5", 2, ["signal"])
        p.wire(d, 0, scale)
        p.wire(scale, 0, level, 1)
        p.wire(gen, 1, level)
        for ch in (0, 1):
            p.wire(plug_in, ch, plug_out, ch)
            p.wire(level, 0, plug_out, ch)

    if kind == "measure":
        t = p.add("live.toggle", 1, [""], presentation=1, presentation_rect=[54.0, 10.0, 16.0, 16.0],
                  **param("Measure", "Measure", 2, 0, 1, 0, 9, "Records track, click and gain.", parameter_enum=["off", "on"]))
        both, on = p.obj("t i i", 1, ["int", "int"]), p.obj("sel 1", 2, ["bang", ""])
        path, rec = p.msg(f"open {measure_dir}/measure.wav wave"), p.obj("sfrecord~ 3", 3, ["signal"])
        p.wire(t, 0, both)
        p.wire(both, 1, on)
        p.wire(on, 0, path)
        p.wire(path, 0, rec)
        p.wire(both, 0, rec)
        p.wire(plug_in, 0, rec, 0)
        p.wire(gen, 1, rec, 1)
        p.wire(gen, 0, rec, 2)

    return {"patcher": {
        "fileversion": 1, "appversion": VERSION, "classnamespace": "box", "rect": [100.0, 100.0, 1100.0, 700.0],
        "openrect": [0.0, 0.0, WIDTH, 169.0], "openinpresentation": 1, "default_fontsize": 10.0,
        "default_fontname": "Arial Bold", "devicewidth": WIDTH, "description": "", "boxes": p.boxes, "lines": p.lines,
        "latency": 0, "autosave": 0}}


def write(path, doc):
    body = json.dumps(doc, indent="\t").encode() + b"\n\0"
    path.write_bytes(b"ampf" + struct.pack("<I", 4) + AUDIO_EFFECT + b"meta" + struct.pack("<II", 4, 0)
                     + b"ptch" + struct.pack("<I", len(body)) + body)
    print(path)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--measure"]:
        out = Path(sys.argv[2]).resolve()
        write(out / "Clip Envelope Measure.amxd", device("measure", out))
    else:
        (ROOT / "dist").mkdir(exist_ok=True)
        write(ROOT / "dist" / "Clip Envelope.amxd", device("envelope"))
        write(ROOT / "dist" / "Clip Envelope Exponential.amxd", device("envelope", curve=EXPONENTIAL))
        write(ROOT / "dist" / "Clip Envelope Click Test.amxd", device("click"))
