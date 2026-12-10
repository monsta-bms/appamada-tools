import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";

const distUrl = new URL("../.local/appamada_bmsir_submit.test.user.js", import.meta.url);
const fixtureUrl = new URL("./fixtures/logged-in-song.html", import.meta.url);
const expectedApiUrl =
  process.env.APPAMADA_API_URL ??
  "https://script.google.com/macros/s/test-deployment/exec";
const pageUrl =
  "https://bms-ir.org/new/song?songmd5=b89279d026c9d40d0f5eedde2e25b920&view=new";

test("Phase 2 test bundle has isolated metadata and starts with one lookup prefetch", async () => {
  const [source, html] = await Promise.all([readFile(distUrl, "utf8"), readFile(fixtureUrl, "utf8")]);
  assert.equal(source.startsWith("// ==UserScript=="), true);
  assert.match(source, /^\/\/ @version\s+0\.2\.0-test$/m);
  assert.match(source, /^\/\/ @connect\s+script\.google\.com$/m);
  assert.match(source, /^\/\/ @connect\s+script\.googleusercontent\.com$/m);
  assert.doesNotMatch(source, /@updateURL|@downloadURL/);
  assert.equal(source.includes(expectedApiUrl), true);
  assert.doesNotThrow(() => new Function(source));

  const virtualConsole = new VirtualConsole();
  const errors = [];
  virtualConsole.on("jsdomError", (error) => errors.push(error));
  const dom = new JSDOM(html, { url: pageUrl, runScripts: "outside-only", virtualConsole });
  let requests = 0;
  dom.window.GM_xmlhttpRequest = () => {
    requests += 1;
  };
  dom.window.GM_addStyle = () => {};
  dom.window.GM_getValue = (key) => key === "appamada.context-menu-settings.v1" ? { enabled: true } : undefined;
  dom.window.GM_setValue = () => {};
  dom.window.GM_deleteValue = () => {};
  dom.window.GM_listValues = () => [];
  assert.doesNotThrow(() => dom.window.eval(source));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.deepEqual(errors, []);
  dom.window.close();
});
