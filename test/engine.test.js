// Runs src/engine.genexpr itself, as JavaScript, against a simulated song clock.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const SR = 48000;
const BEATS_PER_SAMPLE = 100 / 60 / SR; // 100 BPM

function engine(segments, params) {
    const src = fs.readFileSync(path.join(__dirname, "../src/engine.genexpr"), "utf8").replace(/\/\/.*/g, "");
    const state = {};
    for (const [, kind, list] of src.matchAll(/^(Param|History) (.*);/gm)) {
        for (const [, name, value] of list.matchAll(/(\w+)\(([-\d.]+)\)/g)) state[name] = Number(value);
    }
    const body = src.replace(/^(Buffer|Param|History) .*$/gm, "");
    const locals = [...new Set([...body.matchAll(/(\w+) = /g)].map(m => m[1]))].filter(v => !(v in state));
    const run = new Function("s", "segs", "in1", "in2", "in3", `
        const {floor, ceil, min, max, cos, exp} = Math, TWOPI = 2 * Math.PI, samplerate = ${SR};
        const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
        const wrap = (x, a, b) => a + (((x - a) % (b - a)) + (b - a)) % (b - a);
        const peek = (b, i, c) => Math.fround(b[i][c]);
        let ${locals.join(",")};
        with (s) { ${body} }
        return [out1, out2];`);
    Object.assign(state, { n: segments.length, active: 1 }, params);
    return (beat, running = 1) => {
        // The control-rate beat count lags the audio-rate phase by up to a few ms.
        const coarse = Math.floor(beat / 0.005) * 0.005;
        const [gain, click] = run(state, segments, beat - Math.floor(beat), coarse, running);
        return { gain, click };
    };
}

// Plays from one song beat to another; returns the gain at each sample and when clicks began.
function play(step, from, to) {
    const gain = [], clicks = [];
    for (let k = 0; from + k * BEATS_PER_SAMPLE < to; k++) {
        const beat = from + k * BEATS_PER_SAMPLE;
        const out = step(beat);
        gain.push(out.gain);
        if (out.click === 1) clicks.push(beat);
    }
    return { clicks, at: beat => gain[Math.round((beat - from) / BEATS_PER_SAMPLE)] };
}

function near(actual, expected, tolerance, what) {
    assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual}, expected ${expected}`);
}

const LOOP = { loopstart: 0, loopend: 4, looping: 1, shift: 1552 };
const HITS = [[0.1, 1], [1, 3], [3, 4.1]];

test("one click per hit, on its sample, through two loops", () => {
    const { clicks } = play(engine(HITS, LOOP), 1552, 1560);
    const expected = [0.1, 1, 3, 4.1, 5, 7].map(b => 1552 + b);
    assert.strictEqual(clicks.length, expected.length, String(clicks));
    clicks.forEach((c, i) => near(c, expected[i], 2 * BEATS_PER_SAMPLE, `click ${i}`));
});

test("attack and release are shares of each hit's own length", () => {
    const out = play(engine(HITS, { ...LOOP, attack: 50, release: 25 }), 1552, 1556);
    near(out.at(1552 + 1.5), 0.5, 0.01, "halfway up the attack of the 2-beat hit");
    near(out.at(1552 + 2.25), 1, 0.01, "between attack and release");
    near(out.at(1552 + 2.75), 0.5, 0.01, "halfway down its release");
    near(out.at(1552 + 0.325), 0.5, 0.01, "halfway up the attack of the 0.9-beat hit");
});

test("the last hit's release carries on over the loop point", () => {
    const out = play(engine(HITS, { ...LOOP, release: 100 }), 1552, 1557);
    near(out.at(1556.05), 0.05 / 1.1, 0.01, "just after the loop point");
});

test("both at 0% leaves the sound alone", () => {
    const out = play(engine(HITS, LOOP), 1552, 1556);
    for (let i = 0; i < 400; i++) assert.strictEqual(out.at(1552 + i / 100), 1);
});

test("silent after a note's release, untouched after it when release is 0%", () => {
    const notes = [[0, 1], [2, 3]];
    near(play(engine(notes, { ...LOOP, release: 10 }), 1552, 1554).at(1553.5), 0, 0.001, "gap");
    near(play(engine(notes, LOOP), 1552, 1554).at(1553.5), 1, 0.001, "gap");
});

test("no clip, or a stopped transport, passes sound through", () => {
    assert.strictEqual(play(engine(HITS, { ...LOOP, release: 100, active: 0 }), 1552, 1553).at(1552.9), 1);
    assert.strictEqual(engine(HITS, { ...LOOP, release: 100 })(1552.9, 0).gain, 1);
});
