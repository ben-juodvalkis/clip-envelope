// Runs the script inside the built device against a stand-in for Live.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

function script(file) {
    const data = fs.readFileSync(path.join(__dirname, "../dist", file));
    const body = data.subarray(data.indexOf("ptch") + 8).toString("utf8").replace(/\n\0$/, "");
    return JSON.parse(body).patcher.boxes.find(b => b.box.maxclass === "v8.codebox").box.code;
}

// Values come back the way LiveAPI gives them: always in arrays.
function run(clip, groove) {
    const objects = {
        "live_set": { id: 1, current_song_time: 1553.5, groove_amount: 1 },
        "this_device": { id: 2, type: "MaxDevice", path: '"live_set tracks 1 devices 0"' },
        "live_set tracks 1 devices 0 canonical_parent": { id: 3, type: "Track", path: '"live_set tracks 1"', playing_slot_index: 0 },
        "live_set tracks 1 clip_slots 0 clip": { id: 4, playing_position: 1.5, looping: 1, loop_start: 0, loop_end: 4, start_marker: 0, ...clip },
        "id 5": { id: 5, ...groove },
    };
    const out = { gen: {}, status: ["", ""], buffer: {} };
    class LiveAPI {
        constructor(p) { this.o = objects[p] || { id: 0 }; this.id = String(this.o.id); this.type = this.o.type; this.path = this.o.path || `"${p}"`; }
        get(name) { return name === "groove" ? ["id", 5] : [this.o[name]]; }
        call() { return JSON.stringify({ notes: this.o.notes }); }
    }
    class Buffer { framecount() { return 1000; } poke(ch, i, v) { (out.buffer[i] = out.buffer[i] || [])[ch - 1] = v; } }
    class Task { constructor(fn) { this.fn = fn; } repeat() { this.fn(); } cancel() {} }
    class File { get isopen() { return false; } }
    const outlet = (n, name, value) => { if (n === 0) out.gen[name] = value; else out.status[n - 1] = value; };
    new Function("LiveAPI", "Buffer", "Task", "File", "outlet", script("Clip Envelope Exponential.amxd") + '\ninit("segs");')(LiveAPI, Buffer, Task, File, outlet);
    return out;
}

const NOTES = [{ start_time: 0.02, duration: 0.2, mute: 0 }, { start_time: 0.23, duration: 0.2, mute: 0 }, { start_time: 1, duration: 1, mute: 1 }];

test("MIDI clip: finds the track, the clip and its notes", () => {
    const out = run({ is_midi_clip: 1, has_groove: 0, notes: NOTES });
    assert.deepStrictEqual(out.status, ["2 notes", ""]);
    assert.deepStrictEqual([out.gen.active, out.gen.n, out.gen.shift, out.gen.loopend], [1, 2, 1552, 4]);
    assert.deepStrictEqual(out.buffer[1], [0.23, 0.23 + 0.2]);
});

test("grooved MIDI clip: the envelope starts where the groove puts the notes", () => {
    const groove = { name: "Memphis Studio + Plymouth 1 · User: Swing 16 #b1d38f91", base: 3, quantization_amount: 100, timing_amount: 53.6 };
    const out = run({ is_midi_clip: 1, has_groove: 1, notes: NOTES }, groove);
    assert.deepStrictEqual(out.status, ["2 notes", "groove"]);
    assert.ok(Math.abs(out.buffer[0][0]) < 1e-9);
    assert.ok(Math.abs(out.buffer[1][0] - (0.25 + 0.536 / 12)) < 1e-4);
});

test("audio clips without Warp or saved transients say so and pass sound through", () => {
    const audio = { is_midi_clip: 0, has_groove: 0, file_path: "/x.wav" };
    for (const [warping, status] of [[0, ["Warp", "is off"]], [1, ["No .asd", "file"]]]) {
        const out = run({ ...audio, warping });
        assert.deepStrictEqual([out.status, out.gen.active], [status, 0]);
    }
});
