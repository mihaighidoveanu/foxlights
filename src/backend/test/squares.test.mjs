import { test } from "node:test";
import assert from "node:assert/strict";
import { createRoom } from "../src/room.mjs";

// Per-square playback: a phone placed by location keeps its fine-grid square,
// and cues can target squares so a drawn wave moves square by square.

function fakeConn(role = "fan") {
  return { role, sent: [], send(msg) { this.sent.push(msg); }, last(t) { return this.sent.filter((m) => m.t === t).at(-1); } };
}

const M = 111_320;
const at = (e, n) => ({ lat: 44.4 + n / M, lng: 26.1 + e / (M * Math.cos((44.4 * Math.PI) / 180)) });
// 90 x 90 m, stage to the north, 30 m squares: a 3 x 3 grid, one square per zone ... at 15 m: 6 x 6, four squares per zone
const field = { name: "Field", locate: true, outline: [at(-45, 45), at(45, 45), at(45, -45), at(-45, -45)], stage: at(0, 120), cellM: 15 };

function setup() {
  const room = createRoom({ roomNow: () => 0, bpm: 120 });
  const saved = room.saveVenue(field);
  room.activateVenue(saved.id);
  const stage = fakeConn("stage");
  room.addConnection(stage);
  const fan = (hello) => {
    const conn = fakeConn();
    room.addConnection(conn);
    room.handleMessage(conn, { t: "hello", ...hello });
    return conn;
  };
  const fire = (target) => {
    stage.sent.length = 0;
    room.handleMessage(stage, { t: "cue.fire", fx: "solid", dur: 2_000, p: { color: "#FF806E" }, ...target });
    return stage.sent.find((m) => m.t === "error");
  };
  const got = (conn) => conn.sent.some((m) => m.t === "cue" && m.fx === "solid");
  return { room, stage, fan, fire, got };
}

test("a phone placed by location keeps its square, and its zone follows from it", () => {
  const { room, fan } = setup();
  const a = fan({ square: [0, 1] });
  const welcome = a.last("welcome");
  assert.deepEqual(welcome.square, [0, 1]);
  assert.equal(welcome.area, "FL");
  // a picked zone has no square
  const b = fan({ areaId: "BR" });
  assert.equal(b.last("welcome").square, null);
  // moving: by square, then by zone (square cleared)
  room.handleMessage(b, { t: "area.set", square: [5, 5] });
  assert.equal(room.roomState().clients.find((c) => c.cid === b.last("welcome").cid).area, "BR");
  room.handleMessage(b, { t: "area.set", areaId: "MC" });
  const listed = room.roomState().clients.find((c) => c.cid === b.last("welcome").cid);
  assert.equal(listed.area, "MC");
  assert.equal(listed.square, null);
});

test("square cues reach phones in those squares, and zone-only phones whose zone has one", () => {
  const { fan, fire, got } = setup();
  const inSquare = fan({ square: [0, 0] });
  const nextSquare = fan({ square: [0, 1] });
  const zoneOnly = fan({ areaId: "FL" });
  const otherZone = fan({ areaId: "BR" });
  const noArea = fan({});
  assert.equal(fire({ squares: [[0, 0], [2, 4]] }), undefined);
  assert.equal(got(inSquare), true);
  assert.equal(got(nextSquare), false, "same zone, other square");
  assert.equal(got(zoneOnly), true, "FL has a targeted square");
  assert.equal(got(otherZone), false);
  assert.equal(got(noArea), false);
});

test("square cues are checked, and late joiners in the square get them", () => {
  const { room, fan, fire, got } = setup();
  assert.match(fire({ squares: [[6, 0]] }).error, /square/i);
  assert.match(fire({ squares: [] }).error, /square/i);
  assert.match(fire({ squares: [[0]] }).error, /square/i);
  assert.equal(fire({ squares: [[3, 3]] }), undefined);
  const late = fan({ square: [3, 3] });
  assert.ok(late.last("welcome").cues.some((c) => c.fx === "solid" && c.squares?.[0]?.[0] === 3));
  assert.equal(got(late), false, "it arrives with the welcome, not as a separate cue");
  // a square cue doesn't pause the beat for the whole crowd
  assert.equal(room.cues().find((c) => c.fx === "solid").areas, undefined);
});

test("bad squares from phones are refused; a new venue clears squares", () => {
  const { room, fan } = setup();
  const conn = fan({ square: [9, 9] });
  assert.match(conn.last("error").error, /square/i);
  const ok = fan({ square: [1, 1] });
  room.activateVenue("hackstage");
  const listed = room.roomState().clients.find((c) => c.cid === ok.last("welcome").cid);
  assert.equal(listed.square, null);
});
