import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../app.js", import.meta.url), "utf8");

function setup() {
  const nodes = new Map();
  const makeElement = () => ({
    hidden: true,
    disabled: false,
    textContent: "",
    classList: { toggle() {} },
    addEventListener(name, listen) { this[name] = listen; },
    removeAttribute(name) { delete this[name]; },
    append() {},
    appendChild() {},
    scrollIntoView() {},
  });
  const images = new Map();
  const revoked = [];
  let encodes = 0;
  let failEncode = false;
  const calls = [];
  const fetchWaiters = [];
  class FixtureImage {
    width = 2400;
    height = 1800;
    set src(url) { images.set(url, this); }
  }
  function getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, makeElement());
    return nodes.get(id);
  }
  vm.runInNewContext(source, {
    document: {
      getElementById,
      createElement(tag) {
        if (tag !== "canvas") return makeElement();
        return {
          getContext: () => ({ drawImage() {} }),
          toDataURL() {
            if (failEncode) throw new Error("Synthetic encode failure");
            return "data:image/jpeg;base64,encoded" + (++encodes);
          },
        };
      },
      createTextNode: String,
    },
    Image: FixtureImage,
    URL: {
      createObjectURL: file => file.name,
      revokeObjectURL: url => revoked.push(url),
    },
    fetch(_url, req) {
      calls.push(JSON.parse(req.body));
      return new Promise(resolve => fetchWaiters.push(resolve));
    },
    window: { scrollTo() {} },
  });
  const photo = getElementById("photo-input");
  const analyze = getElementById("analyze-btn");
  const preview = getElementById("preview");
  const results = getElementById("results");
  const status = getElementById("status");
  const again = getElementById("again-btn");
  function choose(name) {
    photo.files = name ? [{ name, type: "image/jpeg" }] : [];
    return photo.change();
  }
  async function decoded(name) {
    const pending = choose(name);
    images.get(name).onload();
    await pending;
  }
  return {
    choose, decoded, images, photo, analyze, preview, results, summary: getElementById("summary"), status, again, revoked, calls,
    encodes: () => encodes,
    failNextEncode: () => { failEncode = true; },
    complete: (body = { data: { task_status: "success" }, mock: true }) => {
      const resolve = fetchWaiters.shift();
      assert.ok(resolve, "complete() called with no pending fetch");
      resolve({ ok: true, json: async () => body });
    },
  };
}

test("valid photo starts one request and stays locked until results arrive", async () => {
  const f = setup();
  await f.decoded("valid");
  const request = f.analyze.click();
  assert.equal(f.photo.disabled, true);
  await f.analyze.click();
  assert.deepEqual(f.calls, [{ image: f.preview.src }]);
  f.complete();
  await request;
  assert.equal(f.photo.disabled, false);
  assert.equal(f.analyze.disabled, false);
  assert.equal(f.results.hidden, false);
});

test("a failed replacement clears the previous image and cannot start analysis", async () => {
  const f = setup();
  await f.decoded("old");
  const invalid = f.choose("invalid");
  assert.equal(f.analyze.disabled, true);
  assert.equal(f.preview.src, undefined);
  f.images.get("invalid").onerror();
  await invalid;
  await f.analyze.click();
  assert.deepEqual(f.calls, []);
  assert.match(f.status.textContent, /Could not read/);
  assert.deepEqual(f.revoked, ["old", "invalid"]);
});

test("an old decode does not draw, encode or replace a newer photo", async () => {
  const f = setup();
  const slow = f.choose("slow");
  await f.decoded("current");
  const current = f.preview.src;
  f.images.get("slow").onload();
  await slow;
  assert.equal(f.encodes(), 1);
  assert.equal(f.preview.src, current);
  assert.deepEqual(f.revoked, ["current", "slow"]);
});

test("reset invalidates pending photos", async () => {
  const f = setup();
  const slow = f.choose("slow");
  f.again.click();
  f.images.get("slow").onload();
  await slow;
  assert.equal(f.encodes(), 0);
  assert.equal(f.preview.src, undefined);
  assert.equal(f.analyze.disabled, true);
});

test("summary is shown again when a later result includes overall or skin age", async () => {
  const f = setup();
  await f.decoded("valid");
  const first = f.analyze.click();
  f.complete({
    data: { task_status: "success", results: { output: [{ type: "pore", ui_score: 80 }] } },
    mock: true,
  });
  await first;
  assert.equal(f.summary.hidden, true);
  const second = f.analyze.click();
  f.complete({
    data: {
      task_status: "success",
      score_info: { all: { score: 75 }, skin_age: 37 },
      results: { output: [] },
    },
    mock: true,
  });
  await second;
  assert.equal(f.summary.hidden, false);
});

test("canvas conversion failures leave analysis unavailable", async () => {
  const f = setup();
  f.failNextEncode();
  await f.decoded("unencodable");
  assert.equal(f.preview.src, undefined);
  assert.equal(f.analyze.disabled, true);
  assert.match(f.status.textContent, /Could not read/);
  assert.deepEqual(f.revoked, ["unencodable"]);
});
