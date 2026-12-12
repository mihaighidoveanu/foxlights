import { test } from "node:test";
import assert from "node:assert/strict";
import { createShowpieces, ShowpieceError } from "../src/showpieces.mjs";
import { createBrands, BrandError } from "../src/brands.mjs";
import { createVotes } from "../src/votes.mjs";
import { DEFAULT_SETTINGS } from "../src/venue.mjs";
import { startServer } from "../server.mjs";

const glow = { label: "Fizz glow", icon: "\u{1F964}", colors: ["#E4002B", "#FFFFFF"], beats: 2, brightness: 0.9, energy: 0.8, feel: "joyful" };
const acme = { id: "brand-1", name: "Acme Cola" };

test("the organizer invites a brand by name and gets a private link key for it", () => {
  const brands = createBrands();
  const made = brands.add({ name: "  Acme Cola " });
  assert.equal(made.name, "Acme Cola");
  assert.ok(made.key.length >= 20);
  assert.equal(brands.byKey(made.key).id, made.id);
  assert.equal(brands.byKey("nope"), null);
  assert.equal(brands.byKey(undefined), null);
  assert.throws(() => brands.add({ name: "" }), BrandError);
  assert.notEqual(brands.add({ name: "Other" }).key, made.key);
  brands.remove(made.id);
  assert.equal(brands.byKey(made.key), null, "a removed brand's link stops working");
  assert.throws(() => brands.remove(made.id), BrandError);
});

test("a brand's pattern waits for the organizer's approval and is never offered before", () => {
  const s = createShowpieces();
  const mine = s.submit(glow, acme);
  assert.equal(mine.status, "pending");
  assert.equal(mine.on, false);
  assert.equal(mine.brand, "Acme Cola");
  assert.ok(!s.enabled().some((p) => p.id === mine.id));
  // even when the AI asks for it
  assert.ok(!s.choose({ picks: [{ id: mine.id }] }).pair.some((p) => p.id === mine.id));
  // the organizer can't switch it on by editing it: only approval does
  const edited = s.save({ ...s.get(mine.id), on: true }, mine.id);
  assert.equal(edited.status, "pending");
  assert.equal(edited.on, false);

  const ok = s.approve(mine.id);
  assert.equal(ok.status, "approved");
  assert.equal(ok.on, true);
  assert.equal(ok.brand, "Acme Cola", "the organizer's edits keep the brand credit");
  assert.deepEqual(s.choose({ picks: [{ id: mine.id }, { id: "ocean" }] }).pair.map((p) => p.id), [mine.id, "ocean"]);
});

test("a brand sees and changes only its own patterns; a change waits for approval again", () => {
  const s = createShowpieces();
  const mine = s.submit(glow, acme);
  const theirs = s.submit({ ...glow, label: "Other" }, { id: "brand-2", name: "Other Co" });
  assert.deepEqual(s.ofBrand(acme.id).map((p) => p.id), [mine.id]);
  assert.throws(() => s.submit(glow, acme, theirs.id), ShowpieceError);
  assert.throws(() => s.submit(glow, acme, "fireworks"), ShowpieceError);
  assert.throws(() => s.withdraw(theirs.id, acme.id), ShowpieceError);

  s.approve(mine.id);
  const changed = s.submit({ ...glow, colors: ["#000000"] }, acme, mine.id);
  assert.equal(changed.status, "pending");
  assert.equal(changed.on, false);
  assert.deepEqual(changed.colors, ["#000000"]);

  s.withdraw(mine.id, acme.id);
  assert.equal(s.get(mine.id), null);
});

test("a brand has at most five patterns; invalid ones are refused", () => {
  const s = createShowpieces();
  for (let i = 0; i < 5; i += 1) s.submit({ ...glow, label: `G${i}` }, acme);
  assert.throws(() => s.submit(glow, acme), /five/);
  assert.throws(() => s.submit({ ...glow, beats: 3 }, { id: "b9", name: "B" }), ShowpieceError);
});

test("removing a brand drops its waiting patterns and keeps approved ones", () => {
  const s = createShowpieces();
  const a = s.submit(glow, acme);
  const b = s.submit({ ...glow, label: "Two" }, acme);
  s.approve(a.id);
  s.dropBrand(acme.id);
  assert.ok(s.get(a.id));
  assert.equal(s.get(b.id), null);
});

test("fans see the brand's name on its vote option and when it plays", () => {
  const showpieces = createShowpieces();
  const mine = showpieces.submit(glow, acme);
  showpieces.approve(mine.id);
  const clock = { t: 0 };
  const played = [];
  const votes = createVotes({
    now: () => clock.t,
    settings: () => ({ ...DEFAULT_SETTINGS, voteEveryMs: 0 }),
    music: () => ({ picks: [{ id: mine.id }, { id: "ocean" }] }),
    nextPhraseAtOrAfter: (t) => Math.ceil(t / 16_000) * 16_000,
    phraseMs: () => 16_000,
    areaOf: () => null,
    onPlay: (cue) => played.push(cue),
    onLean: () => {},
    showpieces,
  });
  votes.startNow();
  for (; clock.t <= 10_000; clock.t += 250) votes.tick();
  const p = votes.current();
  assert.equal(p.options[0].brand, "Acme Cola");
  assert.equal(p.options[1].brand, undefined, "the organizer's own showpieces carry no brand");
  votes.vote({ pollId: p.pollId, voterId: "voter-0001", optionIndex: 0 });
  for (; clock.t <= p.playsAt; clock.t += 250) votes.tick();
  assert.equal(played[0].p.brand, "Acme Cola");
});

test("over REST: invite, brand designs with its link key, organizer approves", async () => {
  const srv = await startServer({ port: 0, organizerKey: "o-key", stageKey: "s-key", demoBrands: false });
  const call = (path, { method = "GET", headers = {}, body } = {}) => fetch(`${srv.httpUrl}${path}`, {
    method, headers: { "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body),
  });
  const org = { "X-Organizer-Key": "o-key" };
  try {
    assert.equal((await call("/api/organizer/brands")).status, 401);
    const made = await call("/api/organizer/brands", { method: "POST", headers: org, body: { name: "Acme Cola" } });
    assert.equal(made.status, 201);
    const brand = await made.json();
    const mine = { "X-Brand-Key": brand.key };

    assert.equal((await call("/api/brand")).status, 401);
    assert.equal((await call("/api/brand", { headers: { "X-Brand-Key": "wrong" } })).status, 401);
    assert.equal((await call("/api/brand", { headers: { "X-Brand-Key": brand.key, ...org } })).status, 200);
    const me = await (await call("/api/brand", { headers: mine })).json();
    assert.equal(me.brand.name, "Acme Cola");
    assert.equal(me.brand.key, undefined, "the key is not echoed back");
    assert.deepEqual(me.showpieces, []);

    const sent = await call("/api/brand/showpieces", { method: "POST", headers: mine, body: glow });
    assert.equal(sent.status, 201);
    const piece = await sent.json();
    assert.equal(piece.status, "pending");
    assert.equal((await call("/api/brand/showpieces", { method: "POST", headers: mine, body: { ...glow, beats: 7 } })).status, 400);
    // a brand can't touch the organizer's own showpieces
    assert.equal((await call("/api/brand/showpieces/fireworks", { method: "PUT", headers: mine, body: glow })).status, 400);
    assert.equal((await call("/api/brand/showpieces/fireworks", { method: "DELETE", headers: mine })).status, 400);

    const listed = await (await call("/api/organizer/brands", { headers: org })).json();
    assert.deepEqual(listed.brands.map((b) => [b.name, b.waiting, b.approved]), [["Acme Cola", 1, 0]]);
    assert.equal(listed.brands[0].key, brand.key, "the organizer can copy the link again");

    assert.equal((await call(`/api/organizer/showpieces/${piece.id}/approve`, { method: "POST", headers: mine })).status, 401);
    const approved = await call(`/api/organizer/showpieces/${piece.id}/approve`, { method: "POST", headers: org });
    assert.equal(approved.status, 200);
    assert.equal((await approved.json()).on, true);
    const all = await (await call("/api/organizer/showpieces", { headers: org })).json();
    assert.equal(all.showpieces.find((p) => p.id === piece.id).brand, "Acme Cola");

    assert.equal((await call(`/api/organizer/brands/${brand.id}`, { method: "DELETE", headers: org })).status, 200);
    assert.equal((await call("/api/brand", { headers: mine })).status, 401);
  } finally {
    await srv.close();
  }
});

test("demo brands come built in: two approved and in votes, two waiting for approval", async () => {
  const srv = await startServer({ port: 0, organizerKey: "o-key", stageKey: "s-key" });
  try {
    const org = { "X-Organizer-Key": "o-key" };
    const { brands } = await (await fetch(`${srv.httpUrl}/api/organizer/brands`, { headers: org })).json();
    assert.deepEqual(brands.map((b) => [b.name, b.approved, b.waiting]), [["ColaCoca", 1, 0], ["Pizza Hat", 1, 0], ["Bull Wings", 0, 1], ["Fantasia", 0, 1]]);
    const me = await (await fetch(`${srv.httpUrl}/api/brand`, { headers: { "X-Brand-Key": brands[0].key } })).json();
    assert.equal(me.showpieces[0].label, "Fizz Rush");
    const { showpieces } = await (await fetch(`${srv.httpUrl}/api/organizer/showpieces`, { headers: org })).json();
    assert.equal(showpieces.filter((p) => p.on).length, 5);
  } finally {
    await srv.close();
  }
});
