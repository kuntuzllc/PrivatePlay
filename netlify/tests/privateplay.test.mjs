import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../functions/privateplay.mjs";
const token = "a".repeat(43);
const key = "fake-test-api-key";
const call = (handler, path, auth = token) =>
  handler(new Request("https://example.netlify.app" + path,
    { headers: auth ? { Authorization: "Bearer " + auth } : {} }));
const make = (extras = {}) => createHandler({getToken: () => token, getKey: () => key, ...extras});
test("health is public and never reveals credentials", async () => {
  const r = await call(make(), "/health", "");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status:"ok", mode:"youtube-data-api" });
  assert.equal(r.headers.get("cache-control"), "no-store");
});
test("authorization is required before any upstream calls", async () => {
  const h = make({request: () => assert.fail("unexpected fetch")});
  assert.equal((await call(h, "/search?q=test", "")).status, 401);
  assert.equal((await call(h, "/search?q=test", "bad")).status, 401);
});
test("invalid queries and missing configuration do not call Google", async () => {
  const h = make({request: () => assert.fail("unexpected fetch")});
  assert.equal((await call(h, "/search?q=")).status, 400);
  const r = await call(make({getKey: () => ""}), "/search?q=music");
  assert.equal(r.status, 503);
});
test("official search sends the API key only as a header and returns the existing iOS schema", async () => {
  const h = make({request: async (url, options) => {
    assert.equal(url.origin, "https://youtube.googleapis.com");
    assert.equal(url.pathname, "/youtube/v3/search");
    assert.equal(url.searchParams.get("q"), "Nepali music & folk");
    assert.equal(url.searchParams.get("type"), "video");
    assert.equal(url.searchParams.get("key"), null);
    assert.equal(options.headers["x-goog-api-key"], key);
    assert.equal(options.redirect,"error");
    return Response.json({items:[
      {id:{videoId:"abcdefghijk"},snippet:{title:"Music &amp; more",channelTitle:"Artist"}},
      {id:{videoId:"notvalid"},snippet:{title:"Invalid"}}
    ]});
  }});
  const r = await call(h, "/search?q=Nepali%20music%20%26%20folk");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), [{id:"abcdefghijk",title:"Music & more",channel:"Artist"}]);
});
test("official playback is not a stream extractor", async () => {
  const r = await call(make({request:()=>assert.fail("unexpected fetch")}), "/stream?id=abcdefghijk");
  assert.equal(r.status, 410);
});
test("quota errors do not leak credentials or Google payloads", async () => {
  const errors=[];
  const h=make({request:async()=>new Response(key,{status:403}),reportFailure:r=>errors.push(r)});
  const r=await call(h,"/search?q=music");
  assert.equal(r.status,502);
  assert.ok(!(await r.text()).includes(key));
  assert.deepEqual(errors,["key_or_quota_rejected"]);
});
test("malformed data and network errors are safe", async () => {
  const r=await call(make({request:async()=>Response.json({unexpected:true})}),"/search?q=music");
  assert.equal(r.status,502);
  const h=make({request: async()=>{throw new Error(key);},reportFailure:()=>{}});
  assert.ok(!(await (await call(h,"/search?q=music")).text()).includes(key));
});
