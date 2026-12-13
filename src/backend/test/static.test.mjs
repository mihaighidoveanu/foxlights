import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../server.mjs";

// Deploy: the backend serves the built fan app (src/frontend/dist) when staticDir is set.
let srv, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "foxlight-dist-"));
  await mkdir(join(dir, "assets"));
  await writeFile(join(dir, "index.html"), "<!doctype html><title>fan app</title>");
  await writeFile(join(dir, "assets", "app.js"), "console.log(1)");
  srv = await startServer({ port: 0, staticDir: dir });
});
after(async () => { await srv.close(); await rm(dir, { recursive: true, force: true }); });

const get = (path) => fetch(`${srv.httpUrl}${path}`);

test("/ and /stage serve the fan app's index.html", async () => {
  for (const path of ["/", "/stage", "/stage?key=x"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get("content-type"), /text\/html/);
    assert.match(await res.text(), /fan app/);
  }
});

test("built assets are served with their type and long caching", async () => {
  const res = await get("/assets/app.js");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /javascript/);
  assert.match(res.headers.get("cache-control"), /immutable/);
});

test("the API and the beat test page still work", async () => {
  assert.deepEqual(await (await get("/api/health")).json(), { ok: true });
  assert.match(await (await get("/demo")).text(), /FoxLights beat test/);
});

test("paths outside the folder and malformed addresses never escape or crash the server", async () => {
  for (const path of ["/..%2F..%2Fetc%2Fpasswd", "/%E0%A4%A", "/%"]) {
    const res = await get(path);
    assert.ok([200, 400].includes(res.status), `${path} -> ${res.status}`);
    const body = await res.text();
    assert.doesNotMatch(body, /root:/);
  }
  assert.deepEqual(await (await get("/api/health")).json(), { ok: true }, "still up");
});
