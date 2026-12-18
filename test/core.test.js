const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { parseAsd, secondsToBeats, segmentsFromHits, segmentsFromNotes } = require("../src/core.js");

// Bytes laid out as Live writes them around the marker list.
function fakeAsd(hits) {
    const b = Buffer.alloc(40 + 4 + 8 * hits.length + 4 + 11);
    b.writeUInt32LE(hits.length, 40);
    hits.forEach(([p, s], i) => {
        b.writeUInt32LE(p, 44 + 4 * i);
        b.writeFloatLE(s, 44 + 4 * hits.length + 4 * i);
    });
    b.writeFloatLE(0.3, 44 + 8 * hits.length);
    return Buffer.concat([b, Buffer.from("OnsetEvent"), Buffer.alloc(30)]);
}

test("reads positions and strengths", () => {
    const got = parseAsd(fakeAsd([[2, 0], [22084, 1], [42681, 0.5]]));
    assert.deepStrictEqual(got, [{ pos: 2, strength: 0 }, { pos: 22084, strength: 1 }, { pos: 42681, strength: 0.5 }]);
});

test("a file without the list gives null", () => {
    assert.strictEqual(parseAsd(Buffer.alloc(200)), null);
    assert.strictEqual(parseAsd(Buffer.alloc(0)), null);
});

const SHAKER = "/Users/Shared/Music/Samples Organized/Loops/Shaker/Metronome/";
for (const [name, count] of [["16th", 32], ["8th", 16], ["4th", 8]]) {
    const file = SHAKER + name + ".wav.asd";
    test(`Live's own file: ${name} shaker has ${count} hits, one per step`, { skip: !fs.existsSync(file) }, () => {
        const hits = parseAsd(fs.readFileSync(file));
        assert.strictEqual(hits.length, count);
        const markers = [{ beat_time: 0, sample_time: 0 }, { beat_time: 8, sample_time: 4.8 }, { beat_time: 8.03125, sample_time: 4.81875 }];
        hits.forEach((h, i) => {
            // Played by hand: 16th 17 is 58 ms late in the audio too. So each hit
            // must be nearest its own step, not exactly on it.
            const step = 8 / count;
            assert.strictEqual(Math.round(secondsToBeats(markers, h.pos / 48000) / step), i);
        });
    });
}

test("warp: between, before and after markers", () => {
    const m = [{ beat_time: 0, sample_time: 1 }, { beat_time: 4, sample_time: 3 }, { beat_time: 5, sample_time: 4 }];
    assert.strictEqual(secondsToBeats(m, 2), 2);
    assert.strictEqual(secondsToBeats(m, 0), -2);
    assert.strictEqual(secondsToBeats(m, 3.5), 4.5);
    assert.strictEqual(secondsToBeats(m, 6), 7);
});

test("hits run to the next hit, and around the loop", () => {
    const beats = [0.1, 1, 3, 9];
    assert.deepStrictEqual(segmentsFromHits(beats, { start: 0, end: 4, looping: true }), [[0.1, 1], [1, 3], [3, 4.1]]);
    assert.deepStrictEqual(segmentsFromHits(beats, { start: 0, end: 4, looping: false }), [[0.1, 1], [1, 3], [3, 4]]);
});

test("notes keep their length; chords merge; overlaps are cut; mutes are skipped", () => {
    const n = (start_time, duration, mute) => ({ start_time, duration, mute: mute || 0 });
    const region = { start: 0, end: 4, looping: true };
    assert.deepStrictEqual(segmentsFromNotes([n(0, 0.5), n(1, 0.25)], region), [[0, 0.5], [1, 1.25]]);
    assert.deepStrictEqual(segmentsFromNotes([n(0, 1), n(0.01, 2)], region), [[0, 2.01]]);
    assert.deepStrictEqual(segmentsFromNotes([n(0, 3), n(1, 0.5)], region), [[0, 1], [1, 1.5]]);
    assert.deepStrictEqual(segmentsFromNotes([n(0, 1, 1), n(3.5, 2)], region), [[3.5, 4]]);
});
