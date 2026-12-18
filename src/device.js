// The Live side: follows the clip playing on this track, works out its
// segments, and keeps the engine's song-to-clip offset right.
// Outlet 0: messages for gen~. Outlet 1: the status line.

inlets = 1;
outlets = 2;

const POLL_MS = 30;
const REREAD_POLLS = 30; // about a second: picks up edited notes and a late .asd
const LOG_PATH = "%LOG_PATH%"; // set only in the measuring build

let buffer = null;
let song = null;
let track = null;
let slot = -2;
let clip = null;
let pollsLeft = 0;
let sent = {};
let written = "";
let hitsPath = "";
let hits = null;
const poll = new Task(tick);

function init(bufferName) {
    buffer = new Buffer(bufferName);
    song = new LiveAPI("live_set");
    track = new LiveAPI("this_device");
    while (track.type !== "Track" && Number(track.id) !== 0) track = new LiveAPI(track.path.replace(/"/g, "") + " canonical_parent");
    sent = {};
    written = "";
    slot = -2;
    outlet(0, "segs", bufferName);
    poll.interval = POLL_MS;
    poll.repeat();
}

function notifydeleted() {
    poll.cancel();
}

function num(api, name) {
    return Number(api.get(name));
}

function send(name, value) {
    if (sent[name] === value) return;
    sent[name] = value;
    outlet(0, name, value);
}

function status(text) {
    if (sent.status === text) return;
    sent.status = text;
    outlet(1, "set", text);
    if (LOG_PATH[0] === "/") {
        const f = new File(LOG_PATH, "readwrite");
        f.position = f.eof;
        f.writeline(text);
        f.close();
    }
}

function tick() {
    try {
        follow();
    } catch (e) {
        send("active", 0);
        status("Error: " + e.message);
    }
}

function follow() {
    const playing = num(track, "playing_slot_index");
    if (playing !== slot) {
        slot = playing;
        clip = slot >= 0 ? new LiveAPI(track.path.replace(/"/g, "") + " clip_slots " + slot + " clip") : null;
        pollsLeft = 0;
    }
    if (!clip || Number(clip.id) === 0) {
        send("active", 0);
        status("No clip playing");
        return;
    }

    const position = num(clip, "playing_position");
    const looping = num(clip, "looping");
    const region = { start: num(clip, "loop_start"), end: num(clip, "loop_end"), looping: looping === 1 };
    const pre = region.looping && position < region.start ? 1 : 0;
    if (pre) region.start = num(clip, "start_marker");

    if (pollsLeft-- <= 0 || pre !== sent.pre || region.end !== sent.loopend) {
        pollsLeft = REREAD_POLLS;
        load(region, pre);
    }
    send("loopstart", num(clip, "loop_start"));
    send("loopend", region.end);
    send("looping", looping);
    send("pre", pre);

    // Live reads both positions at the same instant, so this only moves when the
    // clip loops (by whole loops, which the engine folds away) or is relaunched.
    const shift = num(song, "current_song_time") - position;
    if (sent.shift === undefined || Math.abs(shift - sent.shift) > 1e-4) send("shift", shift);
    send("active", sent.n > 0 ? 1 : 0);
}

function load(region, pre) {
    let segments = [];
    let label = "";
    if (num(clip, "is_midi_clip") === 1) {
        const reply = clip.call("get_notes_extended", 0, 128, region.start, region.end - region.start);
        segments = segmentsFromNotes(asObject(reply).notes, region);
        label = segments.length + " notes";
    } else if (num(clip, "warping") !== 1) {
        label = "Turn Warp on";
    } else {
        const found = readHits(String(clip.get("file_path")));
        if (!found) label = "No transients saved";
        else {
            const rate = num(clip, "sample_rate");
            const markers = asObject(clip.get("warp_markers")).warp_markers;
            const beats = found.map(h => secondsToBeats(markers, h.pos / rate));
            // On the way in, the last hit hands over to the loop, so it isn't wrapped.
            segments = segmentsFromHits(beats, { start: region.start, end: region.end, looping: region.looping && !pre });
            label = segments.length + " transients";
        }
    }
    write(segments);
    status(label);
}

function asObject(reply) {
    const value = Array.isArray(reply) ? reply[0] : reply;
    return typeof value === "string" ? JSON.parse(value) : value;
}

function write(segments) {
    const room = buffer.framecount();
    if (segments.length > room) segments = segments.slice(0, room);
    const key = JSON.stringify(segments);
    if (key !== written) {
        written = key;
        segments.forEach((s, i) => {
            buffer.poke(1, i, s[0]);
            buffer.poke(2, i, s[1]);
        });
    }
    send("n", segments.length);
}

function readHits(path) {
    if (path === hitsPath && hits) return hits;
    hitsPath = path;
    hits = null;
    const f = new File(path + ".asd", "read");
    if (f.isopen) {
        const bytes = [];
        while (f.position < f.eof) {
            const part = f.readbytes(Math.min(4096, f.eof - f.position));
            if (!part || !part.length) break;
            for (const b of part) bytes.push(b);
        }
        f.close();
        hits = parseAsd(bytes);
    }
    return hits;
}
