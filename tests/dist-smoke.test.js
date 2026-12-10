import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM, VirtualConsole } from "jsdom";

const builtDistUrl = new URL(
  "../.local/appamada_bmsir_submit.public-check.user.js",
  import.meta.url,
);
const publicDistUrl = new URL("../dist/appamada_bmsir_submit.user.js", import.meta.url);
const fixtureUrl = new URL("./fixtures/", import.meta.url);
const pageUrl =
  "https://bms-ir.org/new/song?songmd5=b89279d026c9d40d0f5eedde2e25b920&view=new";
const checkApiUrl = "https://script.google.com/macros/s/BUILD_CHECK_PLACEHOLDER/exec";
const rawUrl =
  "https://raw.githubusercontent.com/monsta-bms/appamada-tools/main/dist/appamada_bmsir_submit.user.js";
const apiUrlPattern = /apiUrl:\s*"(https:\/\/[^"\s]+)"/g;
const linkedMd5 = "d".repeat(32);
const settingsKey = "appamada.context-menu-settings.v1";

async function linkedPage(t, { history = false, loggedIn = true, loadChart, respondToLookup } = {}) {
  const [source, song] = await Promise.all([
    readFile(builtDistUrl, "utf8"),
    readFile(new URL("logged-in-song-account-menu.html", fixtureUrl), "utf8"),
  ]);
  const originalMd5 = new URL(pageUrl).searchParams.get("songmd5");
  const url = history ? "https://www.bms-ir.org/new/player/history?id=222222&client_view=all_clients"
    : "https://bms-ir.org/new/player?id=222222";
  const dom = new JSDOM(song, { url, runScripts: "outside-only" });
  t.after(() => dom.window.close());
  const { window } = dom;
  const doc = window.document;
  if (!loggedIn) doc.querySelector("#user").innerHTML = '<a href="/login">ログイン</a>';
  doc.querySelector("main").innerHTML = `
    <table><tbody><tr><td class="linked-title"><a href="/new/song?songmd5=${linkedMd5}"><b>リンクの表示名</b></a>
    <div>7KEYS</div><div>リンク欄のartist</div></td><td><a href="/new/table?id=1">難易度表</a></td></tr>
    <tr><td><a href="/new/song?songmd5=${originalMd5}">別の曲</a></td></tr></tbody></table>`;
  const gets = [], posts = [], chartReads = [], storage = new Map();
  window.GM = {
    getValue: async key => storage.get(key),
    setValue: async (key, value) => { storage.set(key, structuredClone(value)); },
    deleteValue: async key => { storage.delete(key); },
    listValues: async () => [...storage.keys()],
  };
  window.GM_xmlhttpRequest = (details) => {
    queueMicrotask(() => {
      if (details.method === "POST") {
        const payload = JSON.parse(details.data);
        posts.push(payload);
        details.onload({ status: 200, responseText: JSON.stringify({ ok: true,
          request_id: payload.request_id, deduplicated: false }) });
      } else {
        const key = new URL(details.url).searchParams.get("md5");
        gets.push(key);
        const respond = () => details.onload({ status: 200, responseText: JSON.stringify(key === linkedMd5
          ? { ok: true, exists: true, chart: { title: "登録済みの曲", artist: "登録済みartist", current_level: "10" } }
          : { ok: true, exists: false }) });
        if (respondToLookup) respondToLookup({ key, respond, fail: details.onerror });
        else respond();
      }
    });
  };
  const chartResponse = (html) => ({ ok: true, headers: { get: () => "text/html" }, text: async () => html });
  window.fetch = async (target, options) => {
    const md5 = new URL(target).searchParams.get("songmd5");
    assert.equal(new URL(target).origin, new URL(url).origin);
    chartReads.push(md5);
    const html = song.replaceAll(originalMd5, md5)
      .replace("FixtureUser", "NotTheSubmitter").replace("図書室のエルザ [FOX]", "曲ページの正式な曲名");
    return loadChart ? loadChart({ md5, options, html, chartResponse }) : chartResponse(html);
  };
  const rightClick = (node, options = {}) => {
    const event = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, ...options });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  window.eval(source);
  await tick();
  return { doc, url, originalMd5, gets, posts, chartReads, storage, rightClick, tick,
    select: action => doc.querySelector(`.appamada-menu [data-action="${action}"]`).click(),
    enable: () => doc.querySelector('.appamada-link-settings input[name="linksEnabled"]').click(),
    primary: doc.querySelector(".linked-title b"),
    secondary: doc.querySelector("tr:nth-child(2) a") };
}

test("player pages keep native links until opted in, and preserve Shift+right-click, × and opening a new tab", async t => {
  for (const history of [false, true]) {
    const p = await linkedPage(t, { history });
    assert.equal(p.rightClick(p.primary), false);
    p.enable();
    assert.equal(p.rightClick(p.primary), true);
    const open = p.doc.querySelector(".appamada-menu a");
    assert.equal(open.href, new URL(`/new/song?songmd5=${linkedMd5}`, p.url).href);
    assert.equal(open.target, "_blank");
    assert.equal(open.rel, "noopener");
    assert.equal(p.rightClick(p.primary, { shiftKey: true }), false);
    assert.equal(p.doc.querySelector(".appamada-menu"), null);
    assert.equal(p.rightClick(p.doc.querySelector(".linked-title div")), false);
    assert.equal(p.rightClick(p.doc.querySelector("a[href^='/new/table']")), false);
    p.doc.querySelector(".appamada-link-settings-hide").click();
    assert.equal(p.doc.querySelector(".appamada-link-settings").hidden, true);
    assert.equal(p.rightClick(p.primary), true);
    p.doc.querySelector(".appamada-link-settings-launcher").click();
    p.enable();
    assert.equal(p.rightClick(p.primary), false);
    assert.equal(p.doc.querySelector(".appamada-menu"), null);
    assert.deepEqual([p.gets, p.posts, p.chartReads], [[], [], []]);
  }
});

test("all three forms submit the selected chart and the viewing account, without navigating", async t => {
  for (const action of ["change", "new", "delete"]) {
    const p = await linkedPage(t, { history: true });
    p.enable();
    assert.equal(p.rightClick(action === "new" ? p.secondary : p.primary), true);
    p.select(action);
    await p.tick();
    const md5 = action === "new" ? p.originalMd5 : linkedMd5;
    assert.deepEqual(p.chartReads, [md5]);
    assert.deepEqual(p.gets, [md5]);
    assert.deepEqual(p.posts, [], "opening a form must not send anything");
    const modal = p.doc.querySelector(".appamada-modal");
    assert.match(modal.textContent, /投稿者\s*FixtureUser/);
    if (action === "delete") modal.querySelector("textarea").value = "fixture comment";
    else modal.querySelector('[data-level="13-"]').click();
    modal.querySelector(".appamada-submit").click();
    await p.tick();
    assert.equal(p.posts.length, 1);
    const payload = p.posts[0];
    assert.equal(payload.application_type, action);
    assert.equal(payload.md5, md5);
    assert.equal(payload.bmsir_user_name, "FixtureUser");
    assert.equal(payload.bmsir_player_id, "123456", "must not use profile URL account 222222");
    assert.equal(payload.proposed_level, action === "delete" ? "削除" : "13-");
    if (action === "new") assert.equal(payload.title, "曲ページの正式な曲名");
  }
});

test("linked chart and lookup start together; reopening the same chart reuses both reads", async t => {
  for (const chartFirst of [true, false]) {
    let finishChart, finishLookup;
    const p = await linkedPage(t, {
      loadChart: ({ html, chartResponse }) =>
        new Promise(resolve => { finishChart = () => resolve(chartResponse(html)); }),
      respondToLookup: ({ respond }) => { finishLookup = respond; },
    });
    p.enable();
    p.rightClick(p.primary);
    p.select("change");
    await p.tick();
    assert.deepEqual(p.chartReads, [linkedMd5]);
    assert.deepEqual(p.gets, [linkedMd5], "registration lookup starts before the chart read completes");
    assert.equal(p.doc.querySelector(".appamada-submit"), null);
    (chartFirst ? finishChart : finishLookup)();
    await p.tick();
    assert.equal(p.doc.querySelector(".appamada-submit"), null, "both results are required");
    (chartFirst ? finishLookup : finishChart)();
    await p.tick();
    assert.match(p.doc.querySelector(".appamada-modal").textContent, /登録済みの曲/);
    p.doc.querySelector(".appamada-close").click();
    p.rightClick(p.primary);
    p.select("delete");
    await p.tick();
    assert.match(p.doc.querySelector(".appamada-modal").textContent, /削除申請/);
    assert.deepEqual([p.chartReads, p.gets, p.posts], [[linkedMd5], [linkedMd5], []]);
  }
});

test("cancelled, stale and unverified link reads cannot activate or change the selected form", async t => {
  let release, cancelled;
  let failFirstLookup, finishSecondLookup;
  const p = await linkedPage(t, { respondToLookup: ({ key, fail, respond }) => {
    if (key === linkedMd5) failFirstLookup = fail;
    else finishSecondLookup = respond;
  }, loadChart: ({ md5, html, options, chartResponse }) => {
    if (md5 === linkedMd5) {
      cancelled = options.signal;
      return new Promise(resolve => { release = () => resolve(chartResponse(html)); });
    }
    return chartResponse(html.replace(/hash: [0-9a-f]{32}/, `hash: ${"0".repeat(32)}`));
  } });
  p.enable();
  p.rightClick(p.primary);
  p.select("change");
  p.doc.querySelector(".appamada-close").click();
  assert.equal(cancelled.aborted, true);
  p.rightClick(p.secondary);
  p.select("new");
  await p.tick();
  assert.match(p.doc.querySelector(".appamada-modal").textContent, /一致しない|一致しません/,
    "an MD5 mismatch is displayed without waiting for the registration result");
  release();
  failFirstLookup();
  finishSecondLookup();
  await p.tick();
  assert.match(p.doc.querySelector(".appamada-modal").textContent, /一致しない|一致しません/);
  assert.ok(p.doc.querySelector(".appamada-modal a[target=_blank]"));
  assert.equal(p.doc.querySelector(".appamada-submit"), null);
  assert.deepEqual([p.gets, p.posts], [[linkedMd5, p.originalMd5], []]);
});

test("offline lookup after a verified song keeps the original payload without background POST", async t => {
  const p = await linkedPage(t, { respondToLookup: ({ fail }) => fail() });
  p.enable();
  p.rightClick(p.primary);
  p.select("change");
  await p.tick();
  const modal = p.doc.querySelector(".appamada-modal");
  assert.match(modal.textContent, /現時点の難易度表データ取得できません/);
  modal.querySelector('[data-level="13-"]').click();
  modal.querySelector(".appamada-submit").click();
  await p.tick();
  assert.deepEqual(p.posts, []);
  const entry = [...p.storage.entries()].find(([key]) => key.includes("outbox.v1.entry."))?.[1];
  assert.equal(entry.payload.md5, linkedMd5);
  assert.equal(entry.payload.bmsir_user_name, "FixtureUser");
  assert.match(modal.textContent, /曲ページを開くか/);
  p.doc.querySelector(".appamada-close").click();
  p.rightClick(p.primary);
  p.select("delete");
  await p.tick();
  assert.match(p.doc.querySelector(".appamada-modal").textContent, /現時点の難易度表データ取得できません/);
  assert.deepEqual([p.chartReads, p.gets], [[linkedMd5], [linkedMd5]], "preserve the existing failure cooldown");
});

test("logged out player pages install neither settings nor an intercepting context menu", async t => {
  const p = await linkedPage(t, { loggedIn: false });
  assert.equal(p.doc.querySelector(".appamada-link-settings"), null);
  assert.equal(p.rightClick(p.primary), false);
  assert.deepEqual([p.gets, p.posts, p.chartReads], [[], [], []]);
});

function normalizeEol(value) {
  return value.replace(/\r\n?/g, "\n");
}

function configuredApiUrl(source) {
  const matches = [...source.matchAll(apiUrlPattern)];
  assert.equal(matches.length, 1, "bundle must configure exactly one API URL");
  return matches[0][1];
}

function assertReleaseMetadata(source, apiUrl) {
  assert.equal(source.startsWith("// ==UserScript=="), true);
  assert.match(source, /^\/\/ @name\s+不放逸 BMSIR申請$/m);
  assert.equal(source.match(/^\/\/ @version\s+(.+)$/m)?.[1], "0.4.16");
  assert.doesNotMatch(source, /採用されると管理者の○反映時にkkj/);
  assert.match(source, /^\/\/ @run-at\s+document-idle$/m);
  assert.match(source, /^\/\/ @noframes$/m);
  assert.match(source, /^\/\/ @updateURL\s+https:\/\/raw\.githubusercontent\.com\/monsta-bms\/appamada-tools\/main\/dist\/appamada_bmsir_submit\.user\.js$/m);
  assert.match(source, /^\/\/ @downloadURL\s+https:\/\/raw\.githubusercontent\.com\/monsta-bms\/appamada-tools\/main\/dist\/appamada_bmsir_submit\.user\.js$/m);
  assert.equal(source.includes(rawUrl), true);

  assert.deepEqual(source.match(/^\/\/ @match\s+.+$/gm), [
    "// @match        https://bms-ir.org/new/song*",
    "// @match        https://www.bms-ir.org/new/song*",
    "// @match        https://bms-ir.org/new/player?*",
    "// @match        https://www.bms-ir.org/new/player?*",
    "// @match        https://bms-ir.org/new/player/history?*",
    "// @match        https://www.bms-ir.org/new/player/history?*",
  ]);
  assert.deepEqual(source.match(/^\/\/ @grant\s+.+$/gm), [
    "// @grant        GM_xmlhttpRequest",
    "// @grant        GM_addStyle",
    "// @grant        GM.getValue",
    "// @grant        GM.setValue",
    "// @grant        GM.deleteValue",
    "// @grant        GM.listValues",
    "// @grant        GM_getValue",
    "// @grant        GM_setValue",
    "// @grant        GM_deleteValue",
    "// @grant        GM_listValues",
  ]);
  assert.deepEqual(source.match(/^\/\/ @connect\s+.+$/gm), [
    "// @connect      script.google.com",
    "// @connect      script.googleusercontent.com",
    ...(new URL(apiUrl).hostname === "script.google.com" ? [] : [
      `// @connect      ${new URL(apiUrl).hostname}`,
    ]),
  ]);
}

function assertPublishedMatchesCandidate(builtSource, publicSource) {
  const builtApiUrl = configuredApiUrl(builtSource);
  const publicApiUrl = configuredApiUrl(publicSource);
  assert.equal(builtApiUrl, checkApiUrl);
  const endpoint = new URL(publicApiUrl);
  assert.equal(endpoint.protocol, "https:");
  assert.match(endpoint.hostname, /^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/);
  assert.equal(endpoint.pathname, "/api");
  assert.equal(endpoint.username, "");
  assert.equal(endpoint.password, "");
  assert.equal(endpoint.port, "");
  assert.equal(endpoint.search, "");
  assert.equal(endpoint.hash, "");
  assert.doesNotMatch(publicApiUrl, /test|placeholder/i);
  assertReleaseMetadata(builtSource, builtApiUrl);
  assertReleaseMetadata(publicSource, publicApiUrl);

  // The public release may differ only in its configured endpoint and the
  // corresponding exact-host permission generated by buildSubmission.
  const normalizedPublic = publicSource
    .replace(`// @connect      ${endpoint.hostname}\n`, "")
    .replace(`apiUrl: "${publicApiUrl}"`, `apiUrl: "${builtApiUrl}"`);
  assert.equal(normalizedPublic, builtSource,
    "published bundle must match the current candidate except for endpoint configuration");
}

test("published release and local source candidate keep release metadata, exact permissions, and matching code", async () => {
  const [builtSourceRaw, publicSourceRaw] = await Promise.all([
    readFile(builtDistUrl, "utf8"),
    readFile(publicDistUrl, "utf8"),
  ]);
  const builtSource = normalizeEol(builtSourceRaw);
  const publicSource = normalizeEol(publicSourceRaw);
  assertPublishedMatchesCandidate(builtSource, publicSource);
  assert.doesNotThrow(() => new Function(builtSource));
  assert.doesNotMatch(builtSource, /sourceMappingURL|GATEWAY_SHARED_SECRET/);

  assert.doesNotMatch(publicSource, /sourceMappingURL/);
  assert.doesNotMatch(publicSource, /node:test|tests\/fixtures|dist-smoke/);
  assert.doesNotMatch(publicSource, /0\.2\.0-test|0\.3\.0-rc\.1|Production Candidate/);
  assert.doesNotThrow(() => new Function(publicSource));
});

test("release parity guard rejects broadened permissions and code drift", async () => {
  const [builtSourceRaw, publicSourceRaw] = await Promise.all([
    readFile(builtDistUrl, "utf8"), readFile(publicDistUrl, "utf8"),
  ]);
  const builtSource = normalizeEol(builtSourceRaw);
  const publicSource = normalizeEol(publicSourceRaw);
  assert.throws(() => assertPublishedMatchesCandidate(builtSource,
    publicSource.replace("// @run-at", "// @connect      *\n// @run-at")));
  assert.throws(() => assertPublishedMatchesCandidate(builtSource,
    `${publicSource}\n// unexpected source difference\n`));
});

test("local candidate initializes old and new logged-in DOM with one lookup prefetch", async () => {
  const source = await readFile(builtDistUrl, "utf8");
  for (const fixtureName of ["logged-in-song.html", "logged-in-song-current.html", "logged-in-song-account-menu.html"]) {
    const html = await readFile(new URL(fixtureName, fixtureUrl), "utf8");
    const virtualConsole = new VirtualConsole();
    const consoleErrors = [];
    virtualConsole.on("jsdomError", (error) => consoleErrors.push(error));
    const dom = new JSDOM(html, { url: pageUrl, runScripts: "outside-only", virtualConsole });
    let requests = 0;
    let styles = 0;
    dom.window.GM_xmlhttpRequest = (details) => {
      requests += 1;
      assert.equal(details.method, "GET");
      assert.match(details.url, /[?&]action=lookup(?:&|$)/);
    };
    dom.window.GM_addStyle = () => { styles += 1; };
    dom.window.GM_getValue = (key) => key === settingsKey ? { enabled: true } : undefined;
    dom.window.GM_setValue = () => {};
    dom.window.GM_deleteValue = () => {};
    dom.window.GM_listValues = () => [];

    assert.doesNotThrow(() => dom.window.eval(source));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1);
    assert.equal(styles, 2);
    assert.equal(dom.window.document.querySelector('.appamada-link-settings input[name="songEnabled"]').checked, true);
    assert.deepEqual(consoleErrors, []);
    dom.window.close();
  }
});

test("one window shares position and visibility across pages, but its two toggles are independent", async (t) => {
  const [source, html] = await Promise.all([
    readFile(builtDistUrl, "utf8"),
    readFile(new URL("logged-in-song-account-menu.html", fixtureUrl), "utf8"),
  ]);
  const previous = { enabled: true, hidden: false, position: { x: 410, y: 140 } };
  const values = new Map([[settingsKey, previous]]);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  async function open(history = false) {
    const url = history ? "https://bms-ir.org/new/player/history?id=222222" : pageUrl;
    const { window } = new JSDOM(html, { url, runScripts: "outside-only" });
    t.after(() => { window.dispatchEvent(new window.Event("pagehide")); window.close(); });
    const { document } = window;
    if (history) document.querySelector("main").innerHTML = `<a href="${pageUrl}">Fixture chart</a>`;
    const calls = [];
    window.GM = {
      getValue: async key => values.get(key),
      setValue: async (key, value) => { values.set(key, structuredClone(value)); },
      deleteValue: async key => { values.delete(key); },
      listValues: async () => [...values.keys()],
    };
    window.GM_xmlhttpRequest = request => {
      calls.push(request.method);
      request.onload({ status: 200, responseText: '{"ok":true,"exists":false}' });
    };
    window.eval(source);
    await tick();
    const panel = document.querySelector(".appamada-link-settings");
    const rightClick = (tag, shiftKey = false) => {
      const event = new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, shiftKey });
      document.querySelector(`main > ${tag}`).dispatchEvent(event);
      return event.defaultPrevented;
    };
    assert.equal(document.querySelectorAll(".appamada-link-settings").length, 1);
    assert.equal(panel.querySelectorAll('input[type="checkbox"]').length, 2);
    assert.equal(panel.querySelector(".appamada-link-settings-help").textContent, "Shift＋右クリックで通常メニュー");
    return { window, document, panel, calls, rightClick,
      song: panel.querySelector('[name="songEnabled"]'), links: panel.querySelector('[name="linksEnabled"]') };
  }
  const first = await open();
  assert.equal(first.panel.hidden, false);
  assert.equal(first.panel.style.left, "410px");
  assert.equal(first.panel.style.top, "140px");
  assert.deepEqual([first.song.checked, first.links.checked], [true, true], "0.4.14 enablement seeds both toggles");
  assert.equal(first.rightClick("h1"), true);
  assert.ok(first.document.querySelector(".appamada-menu"));
  first.song.click();
  assert.equal(first.document.querySelector(".appamada-menu"), null);
  assert.equal(first.rightClick("h1"), false);
  assert.equal(first.rightClick("h2"), false);
  first.panel.querySelector(".appamada-link-settings-hide").click();
  assert.equal(first.panel.hidden, true);
  assert.equal(first.rightClick("h1"), false);
  await tick();

  const second = await open(true);
  assert.equal(second.panel.hidden, true);
  assert.deepEqual([second.song.checked, second.links.checked], [false, true]);
  assert.equal(second.rightClick("a"), true);
  assert.deepEqual(second.calls, [], "do not prefetch when the feature is already off");
  second.document.querySelector(".appamada-link-settings-launcher").click();
  assert.equal(second.panel.hidden, false);
  assert.equal(second.panel.style.left, "410px");
  assert.equal(second.panel.style.top, "140px");
  second.panel.getBoundingClientRect = () => ({ left: 410, top: 140, width: 240, height: 118 });
  const pointer = (target, type, clientX, clientY) => {
    const event = new second.window.MouseEvent(type, { bubbles: true, button: 0, clientX, clientY });
    Object.defineProperty(event, "pointerId", { value: 1 });
    target.dispatchEvent(event);
  };
  pointer(second.panel.querySelector(".appamada-link-settings-bar"), "pointerdown", 420, 150);
  pointer(second.window, "pointermove", 310, 98);
  pointer(second.window, "pointerup", 310, 98);
  second.song.click();
  assert.equal(second.rightClick("a", true), false);
  assert.equal(second.rightClick("a"), true);
  second.links.click();
  assert.equal(second.rightClick("a"), false);
  await tick();
  assert.deepEqual(second.calls, []);
  first.window.dispatchEvent(new first.window.Event("focus"));
  await tick();
  assert.equal(first.panel.hidden, false);
  assert.deepEqual([first.song.checked, first.links.checked], [true, false]);
  assert.equal(first.panel.style.left, "300px");
  assert.equal(first.panel.style.top, "88px");
  assert.equal(first.rightClick("h2", true), false);
  assert.equal(first.rightClick("h2"), true);
  first.document.querySelector('[data-action="new"]').click();
  await tick();
  assert.match(first.document.querySelector(".appamada-modal").textContent, /新規譜面申請/);
  assert.deepEqual(first.calls, ["GET"]);
  assert.deepEqual(values.get(settingsKey), { songEnabled: true, linksEnabled: false, hidden: false, position: { x: 300, y: 88 } });
});

test("local candidate explains login requirement without installing submission controls or making requests", async () => {
  const [source, html] = await Promise.all([
    readFile(builtDistUrl, "utf8"),
    readFile(new URL("logged-out-song.html", fixtureUrl), "utf8"),
  ]);
  const dom = new JSDOM(html, { url: pageUrl, runScripts: "outside-only" });
  let externalCalls = 0;
  dom.window.GM_xmlhttpRequest = () => { externalCalls += 1; };
  dom.window.GM_addStyle = () => { externalCalls += 1; };

  assert.doesNotThrow(() => dom.window.eval(source));
  assert.match(dom.window.document.querySelector("[data-appamada-unavailable]").textContent, /ログイン/);
  assert.equal(dom.window.document.querySelector(".appamada-menu,.appamada-modal,.appamada-link-settings"), null);
  assert.equal(externalCalls, 0);
  dom.window.close();
});

test("fatal parse failure emits a structured warning with no page text", async () => {
  const [source, html] = await Promise.all([
    readFile(builtDistUrl, "utf8"),
    readFile(new URL("logged-in-song-current.html", fixtureUrl), "utf8"),
  ]);
  const virtualConsole = new VirtualConsole();
  const warnings = [];
  virtualConsole.on("warn", (...args) => warnings.push(args));
  const dom = new JSDOM(html, { url: pageUrl, runScripts: "outside-only", virtualConsole });
  const title = dom.window.document.querySelector("#main-content > h1");
  title.after(title.cloneNode(true));
  dom.window.GM_xmlhttpRequest = () => {};
  dom.window.GM_addStyle = () => {};

  assert.doesNotThrow(() => dom.window.eval(source));
  assert.equal(warnings.length, 1);
  const serialized = JSON.stringify(warnings[0]);
  assert.match(serialized, /PARSE_FAILED/);
  assert.match(serialized, /SONG_DOM_INVALID/);
  assert.match(serialized, /currentTitleMatches/);
  assert.doesNotMatch(serialized, /FixtureUser|図書室|b89279/i);
  dom.window.close();
});

test("local candidate saves offline in GM storage and resends after page reopen (modern and legacy APIs)", async (t) => {
  const opened = [];
  t.after(() => { for (const dom of opened) dom.window.close(); });
  const [source, html] = await Promise.all([
    readFile(builtDistUrl, "utf8"), readFile(new URL("logged-in-song-account-menu.html", fixtureUrl), "utf8"),
  ]);
  async function until(check) {
    for (let n = 0; n < 100; n++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    assert.fail("bundle did not settle");
  }
  for (const storageApi of ["modern", "legacy"]) {
    const values = new Map([[settingsKey, { enabled: true }]]);
    const posted = [];
    let time = Date.now();
    function page(offline) {
      const dom = new JSDOM(html, { url: pageUrl, runScripts: "outside-only" });
      opened.push(dom);
      dom.window.Date.now = () => time;
      const get = (key) => values.has(key) ? structuredClone(values.get(key)) : undefined;
      const set = (key, value) => values.set(key, structuredClone(value));
      const remove = (key) => values.delete(key);
      const keys = () => [...values.keys()];
      if (storageApi === "modern") dom.window.GM = {
        getValue: async (key) => get(key), setValue: async (key, value) => { set(key, value); },
        deleteValue: async (key) => { remove(key); }, listValues: async () => keys(),
      };
      else Object.assign(dom.window, { GM_getValue: get, GM_setValue: set,
        GM_deleteValue: remove, GM_listValues: keys });
      dom.window.GM_addStyle = () => {};
      dom.window.GM_xmlhttpRequest = (details) => {
        queueMicrotask(() => {
          if (offline) { details.onerror(); return; }
          let result = { ok: true, exists: false };
          if (details.method === "POST") {
            const body = JSON.parse(details.data);
            posted.push(body);
            result = { ok: true, request_id: body.request_id, deduplicated: false };
          }
          details.onload({ status: 200, responseText: JSON.stringify(result) });
        });
      };
      dom.window.eval(source);
      return dom;
    }
    const first = page(true);
    await new Promise((resolve) => setTimeout(resolve, 5));
    first.window.document.querySelector("#main-content > h1").dispatchEvent(
      new first.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    first.window.document.querySelector('[data-action="change"]').click();
    await until(() => first.window.document.querySelector('[data-level="13-"]'));
    assert.match(first.window.document.querySelector(".appamada-modal").textContent,
      /通信不具合中。現時点の難易度表データ取得できません/);
    first.window.document.querySelector('[data-level="13-"]').click();
    first.window.document.querySelector(".appamada-submit").click();
    await until(() => first.window.document.querySelector(".appamada-submit").textContent.includes("保存済み"));
    assert.equal(posted.length, 0);
    const saved = [...values.entries()].find(([key]) => key.includes("entry."))[1];
    assert.equal(saved.payload.client_version, "0.4.16");
    assert.equal(saved.payload.bmsir_user_name, "FixtureUser");
    assert.equal(saved.payload.bmsir_player_id, "123456");
    first.window.dispatchEvent(new first.window.Event("pagehide"));
    first.window.close();
    time += 30_001;
    const second = page(false);
    await until(() => [...values.keys()].some((key) => key.includes("receipt.")));
    assert.equal(posted.length, 1);
    assert.deepEqual(posted[0], saved.payload);
    second.window.dispatchEvent(new second.window.Event("pagehide"));
    second.window.close();
  }
});
