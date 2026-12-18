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
        const mix = (a, b, x) => a + (b - a) * x;
        const peek = (b, i, c) => Math.fround(b[i][c]);
        let ${locals.join(",")};
        ${body.replace(/\b[a-z]+\b/g, v => (v in state ? `s.${v}` : v))}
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
    let steepest = 0;
    for (let k = 1; k < gain.length; k++) steepest = Math.max(steepest, Math.abs(gain[k] - gain[k - 1]));
    return { clicks, steepest, at: beat => gain[Math.round((beat - from) / BEATS_PER_SAMPLE)] };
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

const MS = 100 / 60000; // beats in a millisecond
const FASTEST = 1 / (3 * SR / 1000) + 1e-9; // per sample: a full swing in 3 ms

test("release 50%: whole for half the hit, gone by its end", () => {
    const out = play(engine(HITS, { ...LOOP, release: 50 }), 1552, 1556);
    const keep = 0.5; // of the 2-beat hit at beat 1
    near(out.at(1553 + 2 * keep * 0.9), 1, 0.001, "while kept");
    near(out.at(1553 + 2 * keep * 1.5), 0.5, 0.01, "halfway down");
    near(out.at(1555 - 6 * MS), 0, 0.02, "at the end");
});

test("release 5%, the lowest: a short blip, then silence", () => {
    const out = play(engine(HITS, { ...LOOP, release: 5 }), 1552, 1556);
    near(out.at(1553.05), 1, 0.001, "the blip");
    near(out.at(1553.5), 0, 0.001, "after it");
});

test("more release always leaves more of the note, up to all of it", () => {
    let last = 0;
    for (const release of [5, 25, 50, 75, 99, 100]) {
        const out = play(engine(HITS, { ...LOOP, release }), 1552, 1556);
        let sum = 0;
        for (let b = 0; b < 400; b++) sum += out.at(1552 + b / 100);
        assert.ok(sum > last, `release ${release}: ${sum} after ${last}`);
        last = sum;
    }
    assert.strictEqual(last, 400);
});

test("attack is a share of the part before the release", () => {
    const whole = play(engine(HITS, { ...LOOP, attack: 50 }), 1552, 1556);
    near(whole.at(1553.5), 0.5, 0.01, "halfway up a 50% attack on a whole 2-beat hit");
    const short = play(engine(HITS, { ...LOOP, attack: 100, release: 5 }), 1552, 1556);
    near(short.at(1553.1), 1, 0.01, "still reaches full volume at the shortest release");
});

test("attack 0%, release 100% leaves the sound alone, notes' tails included", () => {
    for (const segments of [HITS, [[0, 1], [2, 3]]]) {
        const out = play(engine(segments, LOOP), 1552, 1560);
        for (let i = 0; i < 800; i++) assert.strictEqual(out.at(1552 + i / 100), 1);
        assert.strictEqual(out.steepest, 0);
    }
});

test("no jumps anywhere, at any setting, through the loop point", () => {
    for (const attack of [0, 1, 50, 100]) for (const release of [5, 6, 50, 99, 100]) {
        const { steepest } = play(engine(HITS, { ...LOOP, attack, release }), 1552, 1560);
        assert.ok(steepest <= FASTEST, `attack ${attack} release ${release}: ${steepest}`);
    }
});

test("the crossover is over by the time the next note starts", () => {
    for (const beat of [1553, 1555, 1556.1, 1557]) {
        near(play(engine(HITS, { ...LOOP, release: 5 }), 1552, 1558).at(beat), 1, 0.01, `full volume at ${beat}`);
        near(play(engine(HITS, { ...LOOP, attack: 50 }), 1552, 1558).at(beat), 0, 0.01, `silent at ${beat}`);
    }
});

test("no clip, or a stopped transport, passes sound through", () => {
    assert.strictEqual(play(engine(HITS, { ...LOOP, release: 5, active: 0 }), 1552, 1553).at(1552.9), 1);
    assert.strictEqual(engine(HITS, { ...LOOP, release: 5 })(1552.9, 0).gain, 1);
});

test("exponential release: same start and end as the straight one, lower between", () => {
    const at = (curve, beat) => play(engine(HITS, { ...LOOP, release: 50, curve }), 1552, 1556).at(beat);
    near(at(3, 1553.9), 1, 0.001, "while kept");
    near(20 * Math.log10(at(3, 1554.5)), -14.8, 0.2, "dB halfway down");
    near(20 * Math.log10(at(0, 1554.5)), -6, 0.1, "dB halfway down, straight");
    near(at(3, 1555 - 6 * MS), 0, 0.01, "at the end");
});

test("exponential release: no jumps, and transparent at 100%", () => {
    for (const attack of [0, 50, 100]) for (const release of [5, 50, 99]) {
        const { steepest } = play(engine(HITS, { ...LOOP, attack, release, curve: 3 }), 1552, 1560);
        assert.ok(steepest <= FASTEST, `attack ${attack} release ${release}: ${steepest}`);
    }
    assert.strictEqual(play(engine(HITS, { ...LOOP, curve: 3 }), 1552, 1556).steepest, 0);
});

test("rounded attack: ahead of the straight one halfway, full at the same moment", () => {
    const at = (curve, beat) => play(engine(HITS, { ...LOOP, attack: 50, curve }), 1552, 1556).at(beat);
    near(at(3, 1553.5), 0.68, 0.01, "halfway up");
    near(at(0, 1553.5), 0.5, 0.01, "halfway up, straight");
    near(at(3, 1553.98), 0.99, 0.01, "just before the top");
    near(at(3, 1554.01), 1, 0.001, "at the top");
    near(at(3, 1553), 0, 0.01, "silent as the note starts");
});
