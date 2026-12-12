import { normalizeText, parseBmsirSongUrl, parseSong } from "./bmsir-parser.js";
import { isAllowedLevel } from "./levels.js";

// @match admits query strings; never enable the UI for an unlisted subpath.
const LINK_PAGE_PATHS = new Set([
  "/new/player", "/new/player/history", "/new/songs",
  "/new/player/records", "/new/player/likes", "/new/player/lamps", "/new/player/today",
  "/new/table", "/new/tables", "/new/ranking", "/new/uploader",
]);
const BMSIR_ORIGINS = new Set(["https://bms-ir.org", "https://www.bms-ir.org"]);
const SONG_CACHE_TTL_MS = 60_000;
const SONG_CACHE_LIMIT = 32;

export function isPlayerLinkPage(pageUrl) {
  try {
    const page = new URL(pageUrl);
    return BMSIR_ORIGINS.has(page.origin) && !page.username && !page.password &&
      LINK_PAGE_PATHS.has(page.pathname);
  } catch { return false; }
}

export function linkedSongUrl(anchor, pageUrl) {
  if (!anchor?.hasAttribute("href") || anchor.hasAttribute("download") || !isPlayerLinkPage(pageUrl)) {
    return null;
  }
  let url;
  try { url = new URL(anchor.getAttribute("href"), pageUrl); } catch { return null; }
  if (!BMSIR_ORIGINS.has(url.origin)) return null;
  const target = parseBmsirSongUrl(url);
  if (!target.ok) return null;

  // Both hostnames are supported by BMS-IR. Read the selected chart on
  // the current host only, using a canonical URL without arbitrary parameters.
  return { md5: target.md5, href: url.href, lookupUrl: new URL(`/new/song?songmd5=${target.md5}&view=new`, pageUrl).href };
}

export function resolveLinkTarget(target, pageUrl) {
  const anchor = target?.closest?.("a[href]");
  if (!anchor || anchor.closest("#user, nav, form, .appamada-menu, .appamada-overlay")) return null;
  const link = linkedSongUrl(anchor, pageUrl);
  if (!link) return null;
  return { ...link, preview: rowPreview(anchor, link.md5, pageUrl) };
}

// The listing is only a display hint. Never pass its text or URLs to the outbox.
function rowPreview(anchor, md5, pageUrl) {
  const title = normalizeText(anchor.textContent) || normalizeText(anchor.title);
  const row = anchor.closest("tr");
  const result = { title, artist: "", tags: [], level: null };
  if (!row) return result;
  const inRow = node => node.closest("tr") === row && !node.closest('[hidden], [aria-hidden="true"]');
  // A multi-chart row cannot reliably associate its badges with one link.
  for (const other of row.querySelectorAll("a[href]")) {
    if (other === anchor || !inRow(other)) continue;
    const song = linkedSongUrl(other, pageUrl);
    if (song && song.md5 !== md5) return result;
  }
  const artist = [...row.querySelectorAll(".score-artist")].find(inRow);
  result.artist = normalizeText(artist?.textContent);
  const candidates = new Set();
  for (const tag of row.querySelectorAll(".tag")) {
    if (!inRow(tag)) continue;
    const text = normalizeText(tag.textContent);
    if (text && !result.tags.includes(text)) result.tags.push(text);
    if (!tag.matches("a[href]")) continue;
    let url;
    try { url = new URL(tag.getAttribute("href"), pageUrl); } catch { continue; }
    if (!BMSIR_ORIGINS.has(url.origin) || url.username || url.password ||
        !["/new/player/lamps", "/new/table"].includes(url.pathname)) continue;
    const tables = url.searchParams.getAll("table");
    if (!tables.includes("appamada")) continue;
    const levels = url.searchParams.getAll("level");
    const level = levels[0];
    const matches = text === "SP卍" + level || text === "卍" + level;
    candidates.add(tables.length === 1 && levels.length === 1 && matches && isAllowedLevel(level) ? level : null);
  }
  if (candidates.size === 1) result.level = [...candidates][0];
  return result;
}

function unavailable() {
  return { ok: false, error: "LINKED_SONG_UNAVAILABLE" };
}

export function createLinkedSongLoader(window, { now = () => window.performance.now() } = {}) {
  const cache = new Map();
  return async (url, signal) => {
    const page = window.location.href;
    const target = parseBmsirSongUrl(url);
    if (signal.aborted || !isPlayerLinkPage(page) || !target.ok || new URL(url).origin !== window.location.origin) {
      return unavailable();
    }

    const canonical = new URL(`/new/song?songmd5=${target.md5}&view=new`, page).href;
    const cached = cache.get(canonical);
    if (cached?.expiresAt > now()) return cached.result;
    cache.delete(canonical);

    const result = await fetchLinkedSong(window, canonical, signal);
    if (signal.aborted) return unavailable();
    if (result.ok) {
      // Store only successfully verified chart metadata, never the fetched HTML or an error.
      const verified = Object.freeze({ ok: true, song: Object.freeze(result.song) });
      cache.set(canonical, { expiresAt: now() + SONG_CACHE_TTL_MS, result: verified });
      if (cache.size > SONG_CACHE_LIMIT) cache.delete(cache.keys().next().value);
      return verified;
    }
    return result;
  };
}

async function fetchLinkedSong(window, url, signal) {
  const request = new window.AbortController();
  const abort = () => request.abort();
  signal.addEventListener("abort", abort, { once: true });
  const timeout = window.setTimeout(abort, 8_000);
  try {
    const response = await window.fetch(url, {
      method: "GET", mode: "same-origin", credentials: "same-origin", redirect: "error", signal: request.signal,
    });
    if (request.signal.aborted || !response.ok || !/^text\/html(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      return unavailable();
    }
    const html = await response.text();
    if (request.signal.aborted) return unavailable();
    const template = window.document.createElement("template");
    template.innerHTML = html;
    // Template contents are inert; they are never inserted into the page.
    // The submitter comes only from the hosting page, not the fetched HTML.
    return parseSong(template.content, url);
  } catch {
    return unavailable();
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}
