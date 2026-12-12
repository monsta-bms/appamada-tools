import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import { createLinkedSongLoader, isPlayerLinkPage, resolveLinkTarget } from "../src/player-links.js";
import { installLinkSettings } from "../src/link-settings.js";

const profile = "https://bms-ir.org/new/player?id=123456";
const md5 = "b89279d026c9d40d0f5eedde2e25b920";
const songUrl = `https://bms-ir.org/new/song?songmd5=${md5}&view=new`;
const songHtml = await readFile(new URL("./fixtures/logged-in-song-account-menu.html", import.meta.url), "utf8");

test("only supported exact BMS-IR listing paths are eligible", () => {
  for (const url of [profile, profile.replace("/player?", "/player/history?").replace("//bms-ir", "//www.bms-ir")]) {
    assert.equal(isPlayerLinkPage(url), true);
  }
  for (const path of ["/new/songs", "/new/player/records", "/new/player/likes", "/new/player/lamps", "/new/player/today", "/new/table", "/new/tables", "/new/ranking", "/new/uploader"]) {
    for (const host of ["bms-ir.org", "www.bms-ir.org"]) {
      assert.equal(isPlayerLinkPage(`https://${host}${path}?q=a`), true);
      assert.equal(isPlayerLinkPage(`https://${host}${path}/other`), false);
    }
  }
  for (const url of [songUrl, profile.replace("/player?", "/player/settings?"), profile.replace("https:", "http:"),
    profile.replace("bms-ir.org", "bms-ir.org.example.com"), profile.replace(".org", ".org:8443")]) {
    assert.equal(isPlayerLinkPage(url), false);
  }
});

test("trusted song links preserve their original destination but use an exact same-origin lookup URL", (t) => {
  const { window } = new JSDOM('<a><b>曲名</b></a><p>artist</p>', { url: profile });
  t.after(() => window.close());
  const a = window.document.querySelector("a");
  const nested = a.firstChild;
  const destination = `https://www.bms-ir.org/new/song?songmd5=${md5.toUpperCase()}&view=both#rank`;
  a.setAttribute("href", destination);
  assert.deepEqual(resolveLinkTarget(nested, profile), { md5, href: destination, lookupUrl: songUrl,
    preview: { title: "曲名", artist: "", level: null, tags: [] } });
  for (const url of [destination.replace("www.bms-ir.org", "other.example"), destination.replace("https:", "http:"),
    destination.replace("www.bms-ir.org", "user@www.bms-ir.org"), destination.replace("/song?", "/song/extra?"),
    `/new/song?songmd5=${md5}&songmd5=${md5}`, "/new/song?songmd5=broken", "javascript:void(0)"]) {
    a.setAttribute("href", url);
    assert.equal(resolveLinkTarget(nested, profile), null, url);
  }
  a.href = songUrl;
  a.setAttribute("download", "");
  assert.equal(resolveLinkTarget(nested, profile), null);
  a.removeAttribute("download");
  assert.equal(resolveLinkTarget(window.document.querySelector("p"), profile), null);
  const nav = window.document.createElement("nav");
  nav.append(a);
  assert.equal(resolveLinkTarget(nested, profile), null);
});

test("row hints use only the chosen chart, preserving badge order and URL-encoded levels", t => {
  const { window } = new JSDOM(`<table><tr><td><a href="${songUrl}"><b>曲名</b></a>
    <div class="score-artist">artist</div></td><td class="score-level">☆4</td>
    <td><span class="tag">st4</span><a class="tag" href="/new/player/lamps?table=appamada&amp;level=11%2B">SP卍11+</a>
    <span class="tag">dl4</span><table><tr><td><span class="tag">入れ子</span></td></tr></table></td></tr>
    <tr><td><span class="tag">別の譜面</span></td></tr></table>`, { url: profile });
  t.after(() => window.close());
  const doc = window.document;
  const preview = () => resolveLinkTarget(doc.querySelector("b"), profile).preview;
  assert.deepEqual(preview(), { title: "曲名", artist: "artist", tags: ["st4","SP卍11+","dl4"], level: "11+" });
  const badge = doc.querySelector("a.tag");
  for (const level of ["0", "10-", "13+", "?", "★★6?", "隔離"]) {
    badge.textContent = "SP卍" + level;
    badge.href = "/new/player/lamps?table=appamada&level=" + encodeURIComponent(level);
    assert.equal(preview().level, level);
  }
  badge.textContent = "SP卍4";
  for (const href of ["/new/player/lamps?table=other&level=4", "/new/player/lamps?table=appamada&level=5",
    "/new/player/lamps?table=appamada&level=4&level=4", "/new/player/lamps?table=appamada&table=x&level=4",
    "https://example.com/new/table?table=appamada&level=4", "javascript:void(0)"]) {
    badge.href = href;
    assert.equal(preview().level, null);
  }
  badge.href = "/new/player/lamps?table=appamada&level=4";
  const other = badge.cloneNode(true);
  other.textContent = "SP卍5";
  other.href = "/new/player/lamps?table=appamada&level=5";
  badge.after(other);
  assert.equal(preview().level, null);
  other.href = "/new/song?songmd5=" + "a".repeat(32);
  assert.deepEqual(preview().tags, []);
});

test("linked chart loading checks the hash and does not run fetched scripts or modify the page", async (t) => {
  const { window } = new JSDOM("<p>current document</p>", { url: profile, runScripts: "dangerously" });
  t.after(() => window.close());
  let fetches = 0;
  const body = songHtml + "<script>window.executed = true;</script>";
  window.fetch = async (url, options) => {
    fetches++;
    assert.equal(url, songUrl);
    assert.equal(options.method, "GET");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.redirect, "error");
    return { ok: true, headers: { get: () => "text/html; charset=UTF-8" }, text: async () => body };
  };
  const signal = new window.AbortController().signal;
  const loadSong = createLinkedSongLoader(window);
  const load = (url = songUrl) => loadSong(url, signal);
  const result = await load();
  assert.equal(result.song.title, "図書室のエルザ [FOX]");
  assert.equal(result.song.md5, md5);
  assert.equal(window.executed, undefined);
  assert.equal(window.document.body.innerHTML, "<p>current document</p>");
  assert.equal(fetches, 1);
});

test("failed status, content type and hash verification are not cached", async (t) => {
  const { window } = new JSDOM("", { url: profile });
  t.after(() => window.close());
  const badHash = songHtml.replace(`hash: ${md5}`, `hash: ${"a".repeat(32)}`);
  const responses = [
    { ok: true, type: "text/html", body: badHash },
    { ok: false, type: "text/html", body: songHtml },
    { ok: true, type: "application/json", body: songHtml },
    { ok: true, type: "text/html", body: songHtml },
  ];
  let fetches = 0;
  window.fetch = async () => {
    const { ok, type, body } = responses[fetches++];
    return { ok, headers: { get: () => type }, text: async () => body };
  };
  const signal = new window.AbortController().signal;
  const load = createLinkedSongLoader(window);
  assert.equal((await load(songUrl, signal)).error, "MD5_MISMATCH");
  assert.equal((await load(songUrl, signal)).error, "LINKED_SONG_UNAVAILABLE");
  assert.equal((await load(songUrl, signal)).error, "LINKED_SONG_UNAVAILABLE");
  assert.equal((await load(songUrl.replace("//bms-ir", "//www.bms-ir"), signal)).ok, false);
  assert.equal((await load(songUrl, signal)).ok, true);
  assert.equal(fetches, 4);
});

test("verified song cache is per page and per MD5, expires in 60s and does not extend on hits", async (t) => {
  const { window } = new JSDOM("", { url: profile });
  t.after(() => window.close());
  const reads = [];
  window.fetch = async (url) => {
    const requested = new URL(url).searchParams.get("songmd5");
    reads.push(requested);
    return { ok: true, headers: { get: () => "text/html" },
      text: async () => songHtml.replaceAll(md5, requested) };
  };
  let time = 100;
  const load = createLinkedSongLoader(window, { now: () => time });
  const signal = new window.AbortController().signal;
  const otherMd5 = "d".repeat(32);
  await load(songUrl, signal);
  time += 59_999;
  assert.equal((await load(songUrl.replace(md5, md5.toUpperCase()), signal)).song.md5, md5);
  assert.deepEqual(reads, [md5]);
  assert.equal((await load(songUrl.replace(md5, otherMd5), signal)).song.md5, otherMd5);
  time++;
  assert.equal((await load(songUrl, signal)).ok, true);
  assert.deepEqual(reads, [md5, otherMd5, md5]);
  const anotherPageLoader = createLinkedSongLoader(window);
  assert.equal((await anotherPageLoader(songUrl, signal)).ok, true);
  assert.deepEqual(reads, [md5, otherMd5, md5, md5]);
});

test("cancelling linked metadata loading aborts the request and does not cache a late reply", async (t) => {
  const { window } = new JSDOM("", { url: profile });
  t.after(() => window.close());
  const controller = new window.AbortController();
  let requestSignal, release;
  let fetches = 0;
  const reply = { ok: true, headers: { get: () => "text/html" }, text: async () => songHtml };
  window.fetch = async (_url, { signal }) => {
    if (++fetches > 1) return reply;
    requestSignal = signal;
    return new Promise(resolve => { release = () => resolve(reply); });
  };
  const load = createLinkedSongLoader(window);
  const loading = load(songUrl, controller.signal);
  controller.abort();
  assert.equal(requestSignal.aborted, true);
  release();
  assert.equal((await loading).ok, false);
  assert.equal((await load(songUrl, new window.AbortController().signal)).ok, true);
  assert.equal(fetches, 2);
});

test("shared settings preserve an explicit opt-out and the original list position without rewriting legacy records", async (t) => {
  const { window } = new JSDOM("", { url: profile });
  t.after(() => window.close());
  const links = { enabled: true, hidden: false, position: { x: 190, y: 80 } };
  const song = { enabled: false, hidden: true, position: { x: 420, y: 150 } };
  const values = new Map([
    ["appamada.player-link-settings.v1", links],
    ["appamada.song-page-settings.v1", song],
  ]);
  const storage = { get: async key => values.get(key), set: async (key, value) => { values.set(key, value); } };
  const state = await installLinkSettings({ document: window.document, window, storage, onDisable() {} });
  const panel = window.document.querySelector(".appamada-link-settings");
  assert.equal(state.isEnabled("songEnabled"), false);
  assert.equal(state.isEnabled("linksEnabled"), true);
  assert.equal(panel.hidden, false);
  assert.equal(panel.style.left, "190px");
  assert.equal(panel.style.top, "80px");
  assert.equal(values.size, 2, "opening the panel does not rewrite either setting");
  panel.querySelector('[name="linksEnabled"]').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(values.get("appamada.context-menu-settings.v1"), {
    songEnabled: false, linksEnabled: false, hidden: false, position: links.position,
  });
  assert.deepEqual(values.get("appamada.player-link-settings.v1"), links);
  assert.deepEqual(values.get("appamada.song-page-settings.v1"), song);
});

test("settings title bar drag, clamp, ×, reopen and reload preserve the selected mode and position", async (t) => {
  let saved;
  const storage = { get: async () => saved, set: async (_key, value) => { saved = value; } };
  let disabled = 0;
  const open = async () => {
    const { window } = new JSDOM("", { url: profile });
    t.after(() => window.close());
    const { document } = window;
    const state = await installLinkSettings({ document, window, storage, onDisable: () => disabled++ });
    const panel = document.querySelector(".appamada-link-settings");
    return { window, panel, state, launcher: document.querySelector(".appamada-link-settings-launcher"),
      bar: panel.querySelector(".appamada-link-settings-bar"), close: panel.querySelector("button"),
      checkbox: panel.querySelector('[name="linksEnabled"]') };
  };
  const { window, panel, state, launcher, bar, close, checkbox } = await open();
  panel.getBoundingClientRect = () => ({ left: 750, top: 150, width: 240, height: 115 });
  const pointer = (node, type, x, y) => {
    const event = new window.MouseEvent(type, { button: 0, clientX: x, clientY: y, bubbles: true });
    Object.defineProperty(event, "pointerId", { value: 1 });
    node.dispatchEvent(event);
  };
  assert.equal(state.isEnabled("songEnabled"), false);
  assert.equal(state.isEnabled("linksEnabled"), false);
  checkbox.click();
  assert.equal(state.isEnabled("linksEnabled"), true);
  assert.equal(state.isEnabled("songEnabled"), false);
  pointer(close, "pointerdown", 920, 165);
  pointer(window, "pointermove", 605, 95);
  assert.equal(panel.style.left, "", "× is not a drag handle");
  pointer(bar.firstChild, "pointerdown", 755, 155);
  pointer(window, "pointermove", 605, 85);
  pointer(window, "pointerup", 605, 85);
  assert.equal(panel.style.left, "600px");
  assert.equal(panel.style.top, "80px");
  pointer(bar, "pointerdown", 755, 155);
  pointer(window, "pointermove", 3000, -100);
  pointer(window, "pointerup", 3000, -100);
  assert.equal(panel.style.left, `${window.innerWidth - 244}px`);
  assert.equal(panel.style.top, "4px");
  close.click();
  assert.equal(panel.hidden, true);
  assert.equal(launcher.hidden, false);
  assert.equal(state.isEnabled("linksEnabled"), true, "hiding the settings must not disable the feature");
  await new Promise(resolve => setImmediate(resolve));
  const reloaded = await open();
  assert.equal(reloaded.panel.hidden, true);
  assert.equal(reloaded.state.isEnabled("linksEnabled"), true);
  reloaded.launcher.click();
  assert.equal(reloaded.panel.hidden, false);
  assert.equal(reloaded.panel.style.top, "4px");
  reloaded.checkbox.click();
  assert.equal(reloaded.state.isEnabled("linksEnabled"), false);
  assert.equal(disabled, 1);
});
