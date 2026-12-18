// Pure logic: no Max or Live calls, so it runs under `node --test`.
// tools/build.py pastes this ahead of device.js inside the device.

const ONSET_LABEL = [0x4f, 0x6e, 0x73, 0x65, 0x74, 0x45, 0x76, 0x65, 0x6e, 0x74]; // "OnsetEvent"
const CHORD_BEATS = 0.03; // notes starting this close together are one chord
const MIN_BEATS = 1e-4;

// Live's transients from an .asd file. The format is undocumented. Measured on
// Live 12 and 13 files: 15 bytes before the last "OnsetEvent" label ends
//   [count u32] [count x sample position u32] [count x strength f32] [f32]
// Returns [{pos, strength}], or null when that layout isn't there.
function parseAsd(bytes) {
    const view = new DataView(Uint8Array.from(bytes).buffer);
    let label = -1;
    for (let i = bytes.length - ONSET_LABEL.length; i >= 0 && label < 0; i--) {
        if (ONSET_LABEL.every((c, k) => bytes[i + k] === c)) label = i;
    }
    const end = label - 15;
    for (let n = 1; end - 4 - 8 * n >= 0; n++) {
        const at = end - 4 - 8 * n;
        if (view.getUint32(at, true) !== n) continue;
        const hits = [];
        let ok = true;
        for (let k = 0; k < n && ok; k++) {
            const pos = view.getUint32(at + 4 + 4 * k, true);
            const strength = view.getFloat32(at + 4 + 4 * n + 4 * k, true);
            ok = strength >= 0 && strength <= 1.001 && (k === 0 || pos > hits[k - 1].pos);
            hits.push({ pos, strength });
        }
        if (ok) return hits;
    }
    return null;
}

// Seconds in the file -> beats in the clip, along the warp markers. Live's last
// marker only sets the tempo after the one before it, so extrapolating is right.
function secondsToBeats(markers, seconds) {
    let i = 0;
    while (i < markers.length - 2 && seconds >= markers[i + 1].sample_time) i++;
    const a = markers[i], b = markers[i + 1];
    return a.beat_time + (seconds - a.sample_time) * (b.beat_time - a.beat_time) / (b.sample_time - a.sample_time);
}

// region: {start, end, looping}, in clip beats. Segments are [start, end] pairs.
// A hit lasts until the next one; in a loop the last runs on to the first.
function segmentsFromHits(beats, region) {
    const starts = beats.filter(b => b >= region.start && b < region.end).sort((a, b) => a - b);
    return starts.map((s, i) => {
        if (i + 1 < starts.length) return [s, starts[i + 1]];
        return [s, region.looping ? region.end + starts[0] - region.start : region.end];
    });
}

// A note lasts its own length, cut short by the next note or the region's end.
// A chord is one segment, as long as its longest note.
function segmentsFromNotes(notes, region) {
    const played = notes
        .filter(n => !n.mute && n.start_time >= region.start && n.start_time < region.end)
        .sort((a, b) => a.start_time - b.start_time);
    const out = [];
    for (const n of played) {
        const end = Math.min(n.start_time + n.duration, region.end);
        const last = out[out.length - 1];
        if (last && n.start_time - last[0] < CHORD_BEATS) last[1] = Math.max(last[1], end);
        else {
            if (last) last[1] = Math.min(last[1], n.start_time);
            out.push([n.start_time, end]);
        }
    }
    return out.filter(s => s[1] - s[0] > MIN_BEATS);
}

const GROOVE_GRIDS = [1, 1 / 2, 1 / 3, 1 / 4, 1 / 6, 1 / 8]; // Live's Groove.Base, in beats

// The pattern for a groove in Live's pool, or null when its name doesn't lead to
// a file. Vamp names the grooves it claims "<clip> · <file> #<hash>", its spares
// "unassigned-1 · <file>", and puts "User: " before a User Library file.
function groovePattern(name, table) {
    const vamp = name.match(/ · (.*?)(?: #[0-9a-f]+)?$/);
    let file = vamp ? vamp[1] : name;
    const user = file.startsWith("User: ");
    if (user) file = file.slice(6);
    return (user ? null : table.core[file]) || table.user[file] || null;
}

// Where Live plays a clip beat under a groove {grid, quantize, timing, pattern},
// amounts 0 to 1: Quantize pulls it to the grid, then Timing adds the pattern's
// lateness at that grid step. Random can't be known ahead, so it is left out.
function grooveBeat(beat, groove) {
    const step = Math.round(beat / groove.grid) * groove.grid;
    let late = 0;
    if (groove.pattern) {
        const length = groove.pattern[0];
        let nearest = groove.grid / 2;
        for (const start of groove.pattern.slice(1)) {
            let gap = (start - step) % length;
            if (gap > length / 2) gap -= length;
            if (gap < -length / 2) gap += length;
            if (Math.abs(gap) < nearest) { nearest = Math.abs(gap); late = gap; }
        }
    }
    return beat + groove.quantize * (step - beat) + groove.timing * late;
}

// Keeps a moved beat inside its loop.
function foldBeat(beat, region) {
    if (!region.looping) return beat;
    const length = region.end - region.start;
    return region.start + (((beat - region.start) % length) + length) % length;
}

function grooveNotes(notes, groove, region) {
    return notes
        .filter(n => n.start_time >= region.start && n.start_time < region.end)
        .map(n => Object.assign({}, n, { start_time: foldBeat(grooveBeat(n.start_time, groove), region) }));
}

// Audio: the strongest hit near each grid line is the one that moves to the
// groove; the hits between are carried along in proportion.
function grooveHits(hits, groove) {
    const lead = new Map();
    for (const h of hits) {
        const step = Math.round(h.beat / groove.grid);
        if (!lead.has(step) || h.strength > lead.get(step).strength) lead.set(step, h);
    }
    const from = [...lead.values()].sort((a, b) => a.beat - b.beat);
    const moved = from.map(h => grooveBeat(h.beat, groove) - h.beat);
    return hits.map(h => {
        let i = 0;
        while (i < from.length - 1 && from[i + 1].beat <= h.beat) i++;
        const a = from[i], b = from[i + 1];
        const x = b && h.beat > a.beat ? (h.beat - a.beat) / (b.beat - a.beat) : 0;
        return h.beat + moved[i] + (b ? x * (moved[i + 1] - moved[i]) : 0);
    });
}

if (typeof module !== "undefined") {
    module.exports = {
        parseAsd, secondsToBeats, segmentsFromHits, segmentsFromNotes, groovePattern, grooveBeat, grooveNotes, grooveHits, GROOVE_GRIDS,
    };
}
