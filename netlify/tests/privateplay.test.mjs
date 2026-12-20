import test from "node:test";
import assert from "node:assert/strict";
import { createHandler, classifyFailure } from "../functions/privateplay.mjs";
const token = "a".repeat(43);
const call = (handler, path, auth = token) =>
  handler(new Request("https://example.netlify.app" + path,
    { headers: auth ? { Authorization: "Bearer " + auth } : {} }));
const make = (extras = {}) => createHandler({ getToken: () => token, ...extras });
test("health needs no token", async () => {
  const r = await call(make(), "/health", "");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
});
test("missing or incorrect token rejected without extraction", async () => {
  const h = make({ run: () => assert.fail("extractor called") });
  assert.equal((await call(h, "/search?q=hello", "")).status, 401);
  assert.equal((await call(h, "/stream?id=abcdefghijk", "bad")).status, 401);
});
test("invalid input rejected", async () => {
  const h = make({ run: () => assert.fail("extractor called") });
  assert.equal((await call(h, "/search?q=")).status, 400);
  assert.equal((await call(h, "/stream?id=https://localhost")).status, 400);
});
test("search matches iOS response schema and passes query as one argument", async () => {
  const h = make({ run: async args => {
    assert.equal(args.at(-1), "ytsearch12:lofi music");
    return { entries: [{ id: "abcdefghijk", title: "Music", uploader: "Creator" }, {id: "invalid"}] };
  } });
  assert.deepEqual(await (await call(h, "/search?q=lofi%20music")).json(),
    [{ id: "abcdefghijk", title: "Music", channel: "Creator" }]);
});
test("forbidden destination rejected", async () => {
  for (const url of ["https://googlevideo.com.evil.org/x","http://googlevideo.com","https://127.0.0.1/x","https://user@googlevideo.com/x"]) {
    assert.equal((await call(make({run: async () => ({url})}), "/stream?id=abcdefghijk")).status, 502);
  }
});
test("sponsor opt-in and playback contract", async () => {
  const run = async () => ({ url: "https://rr1.googlevideo.com/videoplayback" });
  const segments = async () => [[1,4]];
  const disabled = make({run,segments: () => assert.fail("not opted in"),sponsorEnabled: () => false});
  assert.deepEqual((await (await call(disabled, "/stream?id=abcdefghijk&sponsor=1")).json()).segments, []);
  const enabled = make({run,segments,sponsorEnabled: () => true});
  assert.deepEqual(await (await call(enabled, "/stream?id=abcdefghijk&sponsor=1")).json(),
    {url: "https://rr1.googlevideo.com/videoplayback", segments: [[1,4]]});
});
test("provider failures do not reveal errors", async () => {
  const r = await call(make({run: async () => {throw new Error("secret");}}), "/search?q=test");
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error, "Video provider unavailable.");
});

test("safe diagnostic classification does not leak provider data", async () => {
  const reasons = [];
  const error = Object.assign(new Error("private query or URL"), { stderr: "Sign in to confirm you're not a bot: sensitive query" });
  const h = make({run: async () => { throw error; }, reportFailure: r => reasons.push(r)});
  const r = await call(h, "/search?q=private");
  assert.equal(r.status, 502);
  assert.deepEqual(reasons, ["provider_authentication_required"]);
  assert.deepEqual(await r.json(), {error: "Video provider unavailable."});
  assert.equal(classifyFailure(new Error("Missing extraction executable.")), "missing_binary");
  assert.equal(classifyFailure({code:"EACCES"}), "executable_error");
  assert.equal(classifyFailure({stderr:"GLIBC_2.38 not found"}), "runtime_library_error");
});
