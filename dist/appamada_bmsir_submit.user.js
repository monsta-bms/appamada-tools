// ==UserScript==
// @name         不放逸 BMSIR申請
// @namespace    https://github.com/monsta-bms/appamada-tools
// @version      0.4.18
// @description  BMSIRから不放逸への譜面申請を補助します
// @match        https://bms-ir.org/new/song*
// @match        https://www.bms-ir.org/new/song*
// @match        https://bms-ir.org/new/player?*
// @match        https://www.bms-ir.org/new/player?*
// @match        https://bms-ir.org/new/player/history?*
// @match        https://www.bms-ir.org/new/player/history?*
// @match        https://bms-ir.org/new/player/records*
// @match        https://www.bms-ir.org/new/player/records*
// @match        https://bms-ir.org/new/player/likes*
// @match        https://www.bms-ir.org/new/player/likes*
// @match        https://bms-ir.org/new/player/lamps*
// @match        https://www.bms-ir.org/new/player/lamps*
// @match        https://bms-ir.org/new/player/today*
// @match        https://www.bms-ir.org/new/player/today*
// @match        https://bms-ir.org/new/table*
// @match        https://www.bms-ir.org/new/table*
// @match        https://bms-ir.org/new/tables*
// @match        https://www.bms-ir.org/new/tables*
// @match        https://bms-ir.org/new/ranking*
// @match        https://www.bms-ir.org/new/ranking*
// @match        https://bms-ir.org/new/uploader*
// @match        https://www.bms-ir.org/new/uploader*
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.listValues
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @connect      appamada-submission-gateway.monsta3228gsl.workers.dev
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/monsta-bms/appamada-tools/main/dist/appamada_bmsir_submit.user.js
// @downloadURL  https://raw.githubusercontent.com/monsta-bms/appamada-tools/main/dist/appamada_bmsir_submit.user.js
// ==/UserScript==

(() => {
  // src/retry-policy.js
  var DEFAULT_RATE_RETRY_MS = 6e5;
  function validRetryDelay(value) {
    if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value))) return null;
    const milliseconds = Number(value);
    return Number.isFinite(milliseconds) && milliseconds >= 0 && milliseconds <= Number.MAX_SAFE_INTEGER ? Math.ceil(milliseconds) : null;
  }
  function rateRetryDelay(value) {
    return Math.max(3e4, validRetryDelay(value) ?? DEFAULT_RATE_RETRY_MS);
  }
  function retryAfterHeader(responseHeaders, now) {
    if (typeof responseHeaders !== "string") return null;
    const delays = [];
    for (const line of responseHeaders.split(/\r?\n/)) {
      const match = /^Retry-After\s*:\s*(.*?)\s*$/i.exec(line);
      if (!match) continue;
      const value = match[1];
      if (/^\d+$/.test(value)) {
        const delay = validRetryDelay(Number(value) * 1e3);
        if (delay !== null) delays.push(delay);
      } else if (/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) {
        const date = Date.parse(value);
        if (Number.isFinite(date)) delays.push(Math.max(0, date - now));
      }
    }
    return delays.length ? Math.max(...delays) : null;
  }

  // src/api-client.js
  var API_CLIENT_ERRORS = Object.freeze({
    API_NETWORK_ERROR: "API_NETWORK_ERROR",
    API_TIMEOUT: "API_TIMEOUT",
    API_INVALID_RESPONSE: "API_INVALID_RESPONSE",
    API_NOT_CONFIGURED: "API_NOT_CONFIGURED"
  });
  var MD5_PATTERN = /^[0-9a-f]{32}$/i;
  var REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function matchesRequestId(actual, expected) {
    return actual === expected || typeof actual === "string" && typeof expected === "string" && REQUEST_ID_PATTERN.test(actual) && REQUEST_ID_PATTERN.test(expected) && actual.toLowerCase() === expected.toLowerCase();
  }
  var LOCK_RETRY_RANGES = Object.freeze([
    [300, 500],
    [900, 1200],
    [1800, 2400]
  ]);
  var ApiClientError = class extends Error {
    constructor(code, message, options = {}) {
      super(message, options);
      this.name = "ApiClientError";
      this.code = code;
    }
  };
  function validateApiUrl(apiUrl) {
    if (!apiUrl) {
      throw new ApiClientError(API_CLIENT_ERRORS.API_NOT_CONFIGURED, "API URL is not configured");
    }
    try {
      const url = new URL(apiUrl);
      if (url.protocol !== "https:" || url.username || url.password || !(url.hostname === "script.google.com" && /^\/macros\/s\/[^/]+\/exec$/.test(url.pathname) || /^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(url.hostname) && url.pathname === "/api") || url.search || url.hash) {
        throw new Error("invalid URL");
      }
      return url.toString();
    } catch (error) {
      throw new ApiClientError(API_CLIENT_ERRORS.API_NOT_CONFIGURED, "API URL is invalid", {
        cause: error
      });
    }
  }
  function parseApiResponse(response, now) {
    const status = Number(response?.status ?? 0);
    const successfulHttp = status >= 200 && status < 300;
    const text = String(response?.responseText ?? response?.response ?? "");
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
    }
    const headerDelay = retryAfterHeader(response?.responseHeaders, now);
    const errorResponse = parsed?.ok === false && parsed.error && typeof parsed.error.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(parsed.error.code);
    if (status === 429 || errorResponse) {
      const code = status === 429 ? "RATE_LIMITED" : parsed.error.code;
      const bodyDelay = errorResponse ? validRetryDelay(parsed.error.retry_after_ms) : null;
      const delays = [bodyDelay, headerDelay].filter((value) => value !== null);
      const retryDelay = delays.length ? Math.max(...delays) : code === "RATE_LIMITED" ? DEFAULT_RATE_RETRY_MS : null;
      return { ...errorResponse ? parsed : {}, ok: false, error: {
        ...errorResponse ? parsed.error : {},
        code,
        ...retryDelay === null ? {} : { retry_after_ms: retryDelay }
      } };
    }
    if (!successfulHttp) throw new ApiClientError(API_CLIENT_ERRORS.API_NETWORK_ERROR, `API returned HTTP ${status}`);
    if (!parsed || typeof parsed !== "object" || typeof parsed.ok !== "boolean") {
      throw new ApiClientError(API_CLIENT_ERRORS.API_INVALID_RESPONSE, "API response shape is invalid");
    }
    if (!parsed.ok && (!parsed.error || typeof parsed.error.code !== "string" || !/^[A-Z][A-Z0-9_]{0,79}$/.test(parsed.error.code))) {
      throw new ApiClientError(API_CLIENT_ERRORS.API_INVALID_RESPONSE, "API error shape is invalid");
    }
    return parsed;
  }
  function gmRequestAsPromise(gmRequest, details) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let request;
      function finish(callback, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        callback(value);
      }
      const timer = setTimeout(() => {
        finish(reject, new ApiClientError(API_CLIENT_ERRORS.API_TIMEOUT, "API request timed out"));
        try {
          request?.abort?.();
        } catch {
        }
      }, details.timeout);
      try {
        request = gmRequest({
          ...details,
          anonymous: true,
          responseType: "text",
          onload(response) {
            finish(resolve, response);
          },
          onerror() {
            finish(
              reject,
              new ApiClientError(API_CLIENT_ERRORS.API_NETWORK_ERROR, "API request failed")
            );
          },
          ontimeout() {
            finish(reject, new ApiClientError(API_CLIENT_ERRORS.API_TIMEOUT, "API request timed out"));
          }
        });
      } catch (error) {
        finish(
          reject,
          new ApiClientError(API_CLIENT_ERRORS.API_NETWORK_ERROR, "API request could not start", {
            cause: error
          })
        );
      }
    });
  }
  function jitteredDelay([minimum, maximum], random) {
    return Math.floor(minimum + random() * (maximum - minimum + 1));
  }
  function createApiClient({
    apiUrl,
    gmRequest,
    timeoutMs = 15e3,
    now = () => Date.now(),
    sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    random = Math.random
  } = {}) {
    if (typeof gmRequest !== "function") {
      throw new TypeError("gmRequest must be a function");
    }
    const configuredUrl = validateApiUrl(apiUrl);
    const lookupCache = /* @__PURE__ */ new Map();
    const lookupInFlight = /* @__PURE__ */ new Map();
    let submitPause;
    async function requestJson(details) {
      return parseApiResponse(
        await gmRequestAsPromise(gmRequest, {
          timeout: timeoutMs,
          ...details
        }),
        now()
      );
    }
    async function lookup(md5) {
      const normalizedMd5 = String(md5 ?? "").toLowerCase();
      if (!MD5_PATTERN.test(normalizedMd5)) {
        throw new ApiClientError(API_CLIENT_ERRORS.API_INVALID_RESPONSE, "lookup MD5 is invalid");
      }
      const cached = lookupCache.get(normalizedMd5);
      if (cached && cached.expiresAt > now()) {
        return cached.value;
      }
      if (lookupInFlight.has(normalizedMd5)) {
        return lookupInFlight.get(normalizedMd5);
      }
      const requestUrl = new URL(configuredUrl);
      requestUrl.searchParams.set("action", "lookup");
      requestUrl.searchParams.set("md5", normalizedMd5);
      const request = requestJson({ method: "GET", url: requestUrl.toString() }).then((result) => {
        if (result.ok && typeof result.exists !== "boolean") {
          throw new ApiClientError(
            API_CLIENT_ERRORS.API_INVALID_RESPONSE,
            "lookup response shape is invalid"
          );
        }
        if (result.ok && result.exists && (!result.chart || typeof result.chart.title !== "string" || typeof result.chart.artist !== "string" || typeof result.chart.current_level !== "string")) {
          throw new ApiClientError(
            API_CLIENT_ERRORS.API_INVALID_RESPONSE,
            "lookup chart shape is invalid"
          );
        }
        if (result.ok) {
          lookupCache.set(normalizedMd5, {
            value: result,
            expiresAt: now() + (result.exists ? 12e4 : 3e4)
          });
        }
        return result;
      }).finally(() => lookupInFlight.delete(normalizedMd5));
      lookupInFlight.set(normalizedMd5, request);
      return request;
    }
    async function submit(payload) {
      if (submitPause?.until > now()) return {
        ...submitPause.result,
        request_id: payload?.request_id,
        error: { ...submitPause.result.error, retry_after_ms: submitPause.until - now() }
      };
      for (let attempt = 0; ; attempt += 1) {
        const result = await requestJson({
          method: "POST",
          url: configuredUrl,
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          data: JSON.stringify(payload)
        });
        if (result.ok && (typeof result.request_id !== "string" || !matchesRequestId(result.request_id, payload?.request_id) || typeof result.deduplicated !== "boolean")) {
          throw new ApiClientError(
            API_CLIENT_ERRORS.API_INVALID_RESPONSE,
            "submit response shape is invalid"
          );
        }
        const isLockTimeout = !result.ok && result.error?.code === "LOCK_TIMEOUT";
        const serverDelay = result.ok ? null : validRetryDelay(result.error.retry_after_ms);
        if (serverDelay !== null && serverDelay > 0) {
          const until = Math.min(Number.MAX_SAFE_INTEGER, now() + serverDelay);
          if (!submitPause || until > submitPause.until) submitPause = { until, result };
        }
        if (isLockTimeout && serverDelay >= 3e4) return result;
        if (!isLockTimeout || attempt >= LOCK_RETRY_RANGES.length) {
          return result;
        }
        await sleep(Math.max(
          jitteredDelay(LOCK_RETRY_RANGES[attempt], random),
          validRetryDelay(result.error.retry_after_ms) ?? 0
        ));
      }
    }
    return Object.freeze({ lookup, submit });
  }

  // src/bmsir-parser.js
  var PARSER_ERRORS = Object.freeze({
    USER_DOM_INVALID: "USER_DOM_INVALID",
    NOT_LOGGED_IN: "NOT_LOGGED_IN",
    LOGIN_NAME_MISSING: "LOGIN_NAME_MISSING",
    NOT_SONG_PAGE: "NOT_SONG_PAGE",
    MD5_INVALID: "MD5_INVALID",
    MD5_MISMATCH: "MD5_MISMATCH",
    SONG_DOM_INVALID: "SONG_DOM_INVALID",
    TITLE_REQUIRED: "TITLE_REQUIRED",
    TITLE_TOO_LONG: "TITLE_TOO_LONG",
    ARTIST_REQUIRED: "ARTIST_REQUIRED",
    ARTIST_TOO_LONG: "ARTIST_TOO_LONG"
  });
  var MD5_INFO_PATTERN = /^ranking_key:\s*([0-9a-f]{32})\s*\/\s*hash:\s*([0-9a-f]{32})(?:\s*\/|$)/i;
  var MD5_PATTERN2 = /^[0-9a-f]{32}$/i;
  var PLAYER_ID_PATTERN = /^\d{1,20}$/;
  var BMSIR_HOSTNAMES = /* @__PURE__ */ new Set(["bms-ir.org", "www.bms-ir.org"]);
  var SONG_LAYOUTS = Object.freeze([
    Object.freeze({ name: "current", containerSelector: "#box > main#main-content" }),
    Object.freeze({ name: "legacy", containerSelector: "#box" })
  ]);
  function normalizeText(value) {
    return String(value ?? "").trim().normalize("NFC");
  }
  function codePointLength(value) {
    return [...String(value ?? "")].length;
  }
  function failure(error) {
    return { ok: false, error };
  }
  function parseUrl(value) {
    try {
      return new URL(String(value));
    } catch {
      return null;
    }
  }
  function userAnchors(element2) {
    return Array.from(element2.querySelectorAll("a")).filter((anchor) => !anchor.closest("form"));
  }
  function resolveAnchors(anchors, pageUrl) {
    return anchors.flatMap((anchor) => {
      const href = anchor.getAttribute("href");
      if (href === null) {
        return [];
      }
      try {
        return [{ anchor, url: new URL(href, pageUrl) }];
      } catch {
        return [];
      }
    });
  }
  function parseLoggedInUser(document2, pageUrl) {
    const page = parseUrl(pageUrl);
    const userElements = document2?.querySelectorAll?.("#user");
    if (!page || !userElements || userElements.length !== 1) {
      return failure(PARSER_ERRORS.USER_DOM_INVALID);
    }
    const user = userElements[0];
    const anchors = resolveAnchors(userAnchors(user), page);
    const sameOriginAnchors = anchors.filter(({ url }) => url.origin === page.origin);
    if (sameOriginAnchors.some(({ url }) => url.pathname === "/login")) {
      return failure(PARSER_ERRORS.NOT_LOGGED_IN);
    }
    const logouts = sameOriginAnchors.filter(({ url }) => url.pathname === "/logout");
    if (!logouts.length) {
      return failure(PARSER_ERRORS.USER_DOM_INVALID);
    }
    const profiles = sameOriginAnchors.filter(({ url }) => {
      const ids = url.searchParams.getAll("id");
      return url.pathname === "/new/player" && ids.length === 1 && PLAYER_ID_PATTERN.test(ids[0]);
    });
    if (profiles.length !== 1) {
      return failure(PARSER_ERRORS.USER_DOM_INVALID);
    }
    const { anchor: profileLink, url: profileUrl } = profiles[0];
    const accountMenus = user.querySelectorAll("details.account-menu");
    const profileMenu = profileLink.closest("details");
    let nameElement = profileLink;
    if (accountMenus.length || profileMenu && user.contains(profileMenu)) {
      if (accountMenus.length !== 1 || accountMenus[0] !== profileMenu || !logouts.some(({ anchor }) => anchor.closest("details") === profileMenu)) {
        return failure(PARSER_ERRORS.USER_DOM_INVALID);
      }
      const summaries = directChildren(profileMenu, "summary");
      if (summaries.length !== 1) {
        return failure(PARSER_ERRORS.USER_DOM_INVALID);
      }
      nameElement = summaries[0].cloneNode(true);
      for (const badge of nameElement.querySelectorAll(".account-unread")) badge.remove();
    }
    const name = normalizeText(nameElement.textContent);
    if (!name) {
      return failure(PARSER_ERRORS.LOGIN_NAME_MISSING);
    }
    return {
      ok: true,
      user: {
        name,
        playerId: profileUrl.searchParams.get("id")
      }
    };
  }
  function directChildren(container, selector) {
    return Array.from(container.children).filter((child) => child.matches(selector));
  }
  function md5InfoElements(container) {
    return directChildren(container, "p.muted").filter(
      (element2) => MD5_INFO_PATTERN.test(normalizeText(element2.textContent))
    );
  }
  function resolveLayout(document2, layout) {
    const containers = document2.querySelectorAll(layout.containerSelector);
    if (containers.length !== 1) return null;
    const container = containers[0];
    const titleElements = directChildren(container, "h1");
    const artistElements = directChildren(container, "h2");
    const md5Elements = md5InfoElements(container);
    if (titleElements.length !== 1 || artistElements.length !== 1 || md5Elements.length !== 1) {
      return null;
    }
    const titleElement = titleElements[0];
    const artistElement = artistElements[0];
    if (titleElement.compareDocumentPosition(artistElement) & 2) return null;
    return {
      layout: layout.name,
      container,
      titleElement,
      artistElement,
      md5InfoElement: md5Elements[0]
    };
  }
  function resolveSongElements(document2) {
    if (!document2?.querySelectorAll) {
      return failure(PARSER_ERRORS.SONG_DOM_INVALID);
    }
    const matches = SONG_LAYOUTS.flatMap((layout) => {
      const resolved = resolveLayout(document2, layout);
      return resolved ? [resolved] : [];
    });
    if (matches.length !== 1) {
      return failure(PARSER_ERRORS.SONG_DOM_INVALID);
    }
    return { ok: true, ...matches[0] };
  }
  function collectDomDiagnostics(document2, pageUrl) {
    const page = parseUrl(pageUrl);
    const count = (selector) => document2?.querySelectorAll?.(selector)?.length ?? 0;
    const matchingMd5Count = (selector) => Array.from(document2?.querySelectorAll?.(selector) ?? []).filter(
      (element2) => MD5_INFO_PATTERN.test(normalizeText(element2.textContent))
    ).length;
    const users = Array.from(document2?.querySelectorAll?.("#user") ?? []);
    const anchors = users.length === 1 ? resolveAnchors(userAnchors(users[0]), pageUrl) : [];
    return Object.freeze({
      pathname: page?.pathname ?? "",
      userMatches: users.length,
      profileMatches: anchors.filter(({ url }) => url.pathname === "/new/player").length,
      logoutMatches: anchors.filter(({ url }) => url.pathname === "/logout").length,
      currentContainerMatches: count("#box > main#main-content"),
      currentTitleMatches: count("#box > main#main-content > h1"),
      currentArtistMatches: count("#box > main#main-content > h2"),
      currentMd5InfoMatches: matchingMd5Count("#box > main#main-content > p.muted"),
      legacyTitleMatches: count("#box > h1"),
      legacyArtistMatches: count("#box > h2"),
      legacyMd5InfoMatches: matchingMd5Count("#box > p.muted")
    });
  }
  function parseBmsirSongUrl(pageUrl) {
    const page = parseUrl(pageUrl);
    if (!page || page.protocol !== "https:" || !BMSIR_HOSTNAMES.has(page.hostname) || page.username || page.password || page.port || page.pathname !== "/new/song") {
      return failure(PARSER_ERRORS.NOT_SONG_PAGE);
    }
    const urlMd5Values = page.searchParams.getAll("songmd5");
    if (urlMd5Values.length !== 1 || !MD5_PATTERN2.test(urlMd5Values[0])) {
      return failure(PARSER_ERRORS.MD5_INVALID);
    }
    return { ok: true, md5: urlMd5Values[0].toLowerCase() };
  }
  function parseSong(document2, pageUrl) {
    const target = parseBmsirSongUrl(pageUrl);
    if (!target.ok) return target;
    const resolved = resolveSongElements(document2);
    if (!resolved.ok) return resolved;
    const { titleElement, artistElement, md5InfoElement } = resolved;
    const md5Match = MD5_INFO_PATTERN.exec(normalizeText(md5InfoElement.textContent));
    const title = normalizeText(titleElement.textContent);
    if (!title) {
      return failure(PARSER_ERRORS.TITLE_REQUIRED);
    }
    if (codePointLength(title) > 1e3) {
      return failure(PARSER_ERRORS.TITLE_TOO_LONG);
    }
    const artist = normalizeText(artistElement.textContent);
    if (!artist) {
      return failure(PARSER_ERRORS.ARTIST_REQUIRED);
    }
    if (codePointLength(artist) > 500) {
      return failure(PARSER_ERRORS.ARTIST_TOO_LONG);
    }
    const { md5 } = target;
    const rankingKey = md5Match[1].toLowerCase();
    const hash = md5Match[2].toLowerCase();
    if (md5 !== rankingKey || md5 !== hash) {
      return failure(PARSER_ERRORS.MD5_MISMATCH);
    }
    return {
      ok: true,
      song: {
        md5,
        title,
        artist,
        irUrl: `https://bms-ir.org/new/song?songmd5=${md5}&view=new`
      }
    };
  }
  function parseBmsirPage(document2, pageUrl) {
    const userResult = parseLoggedInUser(document2, pageUrl);
    if (!userResult.ok) {
      return userResult;
    }
    const songResult = parseSong(document2, pageUrl);
    if (!songResult.ok) {
      return songResult;
    }
    return {
      ok: true,
      user: userResult.user,
      song: songResult.song
    };
  }

  // src/logger.js
  var PREFIX = "[appamada-userscript]";
  function createLogger({ debug = false, sink = globalThis.console } = {}) {
    function write(level, eventCode, detail) {
      if (level === "debug" && !debug) {
        return;
      }
      const method = typeof sink?.[level] === "function" ? sink[level] : sink?.log;
      if (typeof method !== "function") {
        return;
      }
      const message = `${PREFIX} ${eventCode}`;
      if (detail === void 0) {
        method.call(sink, message);
      } else {
        method.call(sink, message, detail);
      }
    }
    return Object.freeze({
      error(eventCode, detail) {
        write("error", eventCode, detail);
      },
      warn(eventCode, detail) {
        write("warn", eventCode, detail);
      },
      debug(eventCode, detail) {
        write("debug", eventCode, detail);
      }
    });
  }

  // src/levels.js
  var STEP_LEVELS = Object.freeze([
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    "10-",
    "10",
    "10+",
    "11-",
    "11",
    "11+",
    "12-",
    "12",
    "12+",
    "13-",
    "13",
    "13+",
    "14",
    "15",
    "16"
  ]);
  var SPECIAL_LEVELS = Object.freeze(["?", "★★4?", "★★5?", "★★6?", "★★7?", "隔離"]);
  var ALLOWED_LEVELS = Object.freeze([...STEP_LEVELS, ...SPECIAL_LEVELS]);
  var PUBLISH_LEVEL_ORDER = Object.freeze([
    ...STEP_LEVELS,
    "★★4?",
    "★★5?",
    "★★6?",
    "★★7?",
    "?",
    "隔離"
  ]);
  var ALLOWED_LEVEL_SET = new Set(ALLOWED_LEVELS);
  var STEP_LEVEL_SET = new Set(STEP_LEVELS);
  var SPECIAL_LEVEL_SET = new Set(SPECIAL_LEVELS);
  function isAllowedLevel(level) {
    return ALLOWED_LEVEL_SET.has(level);
  }
  function getHarderLevel(level) {
    const index = STEP_LEVELS.indexOf(level);
    return index >= 0 && index < STEP_LEVELS.length - 1 ? STEP_LEVELS[index + 1] : null;
  }
  function getEasierLevel(level) {
    const index = STEP_LEVELS.indexOf(level);
    return index > 0 ? STEP_LEVELS[index - 1] : null;
  }

  // src/outbox-export.js
  function preserveRawRecord(record) {
    const seen = /* @__PURE__ */ new WeakSet();
    function jsonCompatible(value, depth = 0) {
      if (value === null || typeof value === "string" || typeof value === "boolean") return true;
      if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0);
      if (typeof value !== "object" || seen.has(value) || depth > 100) return false;
      seen.add(value);
      if (!Array.isArray(value) && Object.prototype.toString.call(value) !== "[object Object]") return false;
      if (Array.isArray(value) && Object.keys(value).length !== value.length) return false;
      return Object.keys(value).every((key) => jsonCompatible(value[key], depth + 1));
    }
    if (jsonCompatible(record.value)) return record;
    const references = /* @__PURE__ */ new WeakMap(), nodes = [], pending = [];
    function reference(value) {
      if (value === null || ["string", "boolean"].includes(typeof value)) return { type: "literal", value };
      if (typeof value === "number") return { type: "number", value: Object.is(value, -0) ? "-0" : String(value) };
      if (typeof value === "undefined") return { type: "undefined" };
      if (typeof value === "bigint") return { type: "bigint", value: String(value) };
      if (typeof value !== "object") return { type: "unsupported", description: typeof value };
      if (!references.has(value)) {
        const id = nodes.length;
        references.set(value, id);
        nodes.push(null);
        pending.push(value);
      }
      return { type: "reference", id: references.get(value) };
    }
    const root = reference(record.value);
    for (let index = 0; index < pending.length; index++) {
      const value = pending[index], id = references.get(value);
      if (value instanceof Map) nodes[id] = { type: "map", entries: [...value].map(([k, v]) => [reference(k), reference(v)]) };
      else if (value instanceof Set) nodes[id] = { type: "set", values: [...value].map(reference) };
      else if (value instanceof Date) nodes[id] = { type: "date", value: String(value.getTime()) };
      else nodes[id] = {
        type: Array.isArray(value) ? "array" : "object",
        ...Array.isArray(value) ? { length: value.length } : {},
        entries: Object.keys(value).map((key) => [key, reference(value[key])])
      };
    }
    return { key: record.key, encoding: "structured-graph-v1", value: { root, nodes } };
  }

  // src/outbox.js
  var OFFLINE_NOTICE = "通信不具合中。現時点の難易度表データ取得できません";
  var PREFIX2 = "appamada.outbox.v1.";
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  var LEGACY_GATEWAY_REJECTIONS = /* @__PURE__ */ new Set([
    "GATEWAY_AUTH_REQUIRED",
    "GATEWAY_NOT_CONFIGURED",
    "GATEWAY_SOURCE_REQUIRED",
    "GATEWAY_UNAVAILABLE"
  ]);
  var TRANSIENT = /* @__PURE__ */ new Set([
    "API_NETWORK_ERROR",
    "API_TIMEOUT",
    "API_INVALID_RESPONSE",
    "LOCK_TIMEOUT",
    "RATE_LIMITED",
    "WRITE_FAILED",
    "INTERNAL_ERROR",
    "SUBMISSIONS_DISABLED",
    ...LEGACY_GATEWAY_REJECTIONS
  ]);
  var MANUAL_RESUME = /* @__PURE__ */ new Set([
    "API_NOT_CONFIGURED",
    "GATEWAY_NOT_CONFIGURED",
    "GATEWAY_AUTH_REQUIRED",
    "SHEET_NOT_FOUND",
    "SHEET_SCHEMA_INVALID",
    "CLIENT_VERSION_INVALID"
  ]);
  var PERMANENT = /* @__PURE__ */ new Set([
    "BAD_REQUEST",
    "APPLICATION_TYPE_INVALID",
    "LOGIN_NAME_MISSING",
    "PLAYER_ID_INVALID",
    "MD5_INVALID",
    "MD5_MISMATCH",
    "IR_URL_INVALID",
    "CHART_NOT_FOUND",
    "CHART_DUPLICATED",
    "CHART_ALREADY_EXISTS",
    "CURRENT_LEVEL_UNSUPPORTED",
    "TITLE_REQUIRED",
    "TITLE_TOO_LONG",
    "ARTIST_REQUIRED",
    "ARTIST_TOO_LONG",
    "LEVEL_REQUIRED",
    "LEVEL_INVALID",
    "SAME_AS_CURRENT",
    "COMMENT_TOO_LONG",
    "REQUEST_ID_INVALID",
    "REQUEST_ID_CONFLICT"
  ]);
  var COMMON_FIELDS = [
    "application_type",
    "request_id",
    "md5",
    "proposed_level",
    "comment",
    "bmsir_user_name",
    "bmsir_player_id",
    "ir_url",
    "client_version"
  ];
  var clone = (value) => JSON.parse(JSON.stringify(value));
  var localQueues = /* @__PURE__ */ new WeakMap();
  var OutboxError = class extends Error {
    constructor(code) {
      super(code);
      this.name = "OutboxError";
      this.code = code;
    }
  };
  function isCommunicationError(code) {
    return ["API_NETWORK_ERROR", "API_TIMEOUT", "API_INVALID_RESPONSE"].includes(code);
  }
  function createGmStorage({ modern, legacy = {} } = {}) {
    if (modern && ["getValue", "setValue", "deleteValue", "listValues"].every(
      (name) => typeof modern[name] === "function"
    )) {
      return {
        get: (key) => modern.getValue(key),
        set: (key, value) => modern.setValue(key, value),
        remove: (key) => modern.deleteValue(key),
        keys: () => modern.listValues()
      };
    }
    if (["get", "set", "remove", "keys"].every((name) => typeof legacy[name] === "function")) {
      return legacy;
    }
    if (["getValue", "setValue", "deleteValue", "listValues"].some((name) => typeof modern?.[name] === "function") || ["get", "set", "remove", "keys"].some((name) => typeof legacy[name] === "function")) {
      const unavailable2 = async () => {
        throw new OutboxError("OUTBOX_STORAGE_UNAVAILABLE");
      };
      return { get: unavailable2, set: unavailable2, remove: unavailable2, keys: unavailable2 };
    }
    return null;
  }
  function validatePayload(payload, playerId, { stored = false } = {}) {
    const fields = payload?.application_type === "new" ? [...COMMON_FIELDS, "title", "artist"] : COMMON_FIELDS;
    let url;
    try {
      url = new URL(payload.ir_url);
    } catch {
    }
    if (!payload || !["change", "new", "delete"].includes(payload.application_type) || !UUID.test(payload.request_id) || !/^[0-9a-f]{32}$/.test(payload.md5) || !fields.every((field) => typeof payload[field] === "string") || Object.keys(payload).some((field) => !fields.includes(field)) || payload.bmsir_player_id !== playerId || !/^[0-9]+$/.test(playerId) || !stored && (!payload.bmsir_user_name.trim() || Array.from(payload.comment).length > 500 || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(payload.client_version) || !(payload.application_type === "delete" ? payload.proposed_level === "削除" : isAllowedLevel(payload.proposed_level))) || !url || url.protocol !== "https:" || !["bms-ir.org", "www.bms-ir.org"].includes(url.hostname) || url.pathname !== "/new/song" || url.searchParams.get("songmd5")?.toLowerCase() !== payload.md5) throw new OutboxError("OUTBOX_INVALID_DATA");
  }
  function createOutbox({
    storage,
    apiClient,
    playerId,
    now = () => Date.now(),
    locks,
    sharedLockScope = false,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    maxEntries = 200
  }) {
    if (!storage) throw new OutboxError("OUTBOX_STORAGE_UNAVAILABLE");
    playerId = String(playerId);
    let dispatching = false;
    const listeners = /* @__PURE__ */ new Set();
    const canCancelUnsent = sharedLockScope === true && typeof locks?.request === "function";
    const key = (kind, id) => `${PREFIX2}${kind}.${id}`;
    const deadline = (delay) => Math.min(Number.MAX_SAFE_INTEGER, now() + delay);
    const notify = () => {
      for (const listener of listeners) listener();
    };
    async function read(name) {
      try {
        return await storage.get(name);
      } catch {
        throw new OutboxError("OUTBOX_STORAGE_UNAVAILABLE");
      }
    }
    async function write(name, value) {
      try {
        await storage.set(name, value);
        if (JSON.stringify(await storage.get(name)) !== JSON.stringify(value)) throw new Error("readback");
      } catch {
        throw new OutboxError("OUTBOX_STORAGE_UNAVAILABLE");
      }
    }
    const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
    const timestamp = (value) => Number.isFinite(value) && value >= 0;
    async function storageKeys() {
      let keys;
      try {
        keys = await storage.keys();
      } catch {
        throw new OutboxError("OUTBOX_STORAGE_UNAVAILABLE");
      }
      if (!Array.isArray(keys) || keys.some((name) => typeof name !== "string")) {
        throw new OutboxError("OUTBOX_STORAGE_UNAVAILABLE");
      }
      return new Set(keys);
    }
    async function inspectRecord(id, keys, { forDispatch = false } = {}) {
      const names = ["entry", "state", "receipt", "cancelled"].map((kind) => key(kind, id));
      const values = [];
      values[0] = keys.has(names[0]) ? await read(names[0]) : void 0;
      values[2] = keys.has(names[2]) ? await read(names[2]) : void 0;
      const acknowledged = record(values[2]) && values[2].request_id === id && (values[2].version === void 0 || values[2].version === 1) && timestamp(values[2].sentAt) && typeof values[2].deduplicated === "boolean";
      const skipState = forDispatch && acknowledged;
      values[1] = !skipState && keys.has(names[1]) ? await read(names[1]) : void 0;
      values[3] = keys.has(names[3]) ? await read(names[3]) : void 0;
      const [entry, state, receipt, cancelled] = values;
      const raw = names.flatMap((name, index) => keys.has(name) ? [{ key: name, value: values[index] }] : []);
      const owner = entry?.payload?.bmsir_player_id;
      if (typeof owner === "string" && /^\d+$/.test(owner) && owner !== playerId) return {};
      if (owner !== playerId) {
        if (entry === void 0 && cancelled === true && !keys.has(names[1]) && !keys.has(names[2])) return {};
        return { unidentified: raw.length ? 1 : 0 };
      }
      const issue = (reason, blocked = true) => ({ issue: { id, reason, blocked }, raw });
      if (!UUID.test(id)) return issue("OUTBOX_KEY_INVALID");
      if (!record(entry) || entry.version !== 1) return issue("OUTBOX_VERSION_UNSUPPORTED");
      if (Object.keys(entry).some((field) => !["version", "createdAt", "notBefore", "payload", "metadata"].includes(field)) || !timestamp(entry.createdAt) || !timestamp(entry.notBefore) || !record(entry.metadata) || typeof entry.metadata?.title !== "string" || typeof entry.metadata?.artist !== "string") {
        return issue("OUTBOX_METADATA_INVALID");
      }
      try {
        validatePayload(entry.payload, playerId, { stored: true });
      } catch {
        return issue("OUTBOX_PAYLOAD_INVALID");
      }
      if (entry.payload.request_id !== id) return issue("OUTBOX_KEY_INVALID");
      if (keys.has(key("cancelled", id))) {
        if (cancelled === true) return { raw };
        return issue("OUTBOX_CANCELLATION_INVALID");
      }
      const hasState = !skipState && keys.has(key("state", id));
      const validState = !hasState || record(state) && (state.version === void 0 || state.version === 1) && Object.keys(state).every((field) => ["version", "status", "attempts", "nextAttemptAt", "errorCode", "manualOnly", "retryNotBefore"].includes(field)) && Number.isSafeInteger(state.attempts) && state.attempts >= 0 && timestamp(state.nextAttemptAt) && ["pending", "sending", "rejected"].includes(state.status) && (state.errorCode === void 0 || typeof state.errorCode === "string") && (state.manualOnly === void 0 || typeof state.manualOnly === "boolean") && (state.retryNotBefore === void 0 || timestamp(state.retryNotBefore));
      const hasReceipt = keys.has(key("receipt", id));
      const validReceipt = hasReceipt && record(receipt) && (receipt.version === void 0 || receipt.version === 1) && Object.keys(receipt).every((field) => ["version", "request_id", "sentAt", "deduplicated"].includes(field)) && receipt.request_id === id && timestamp(receipt.sentAt) && typeof receipt.deduplicated === "boolean";
      if (hasReceipt && !validReceipt) return issue("OUTBOX_RECEIPT_INVALID");
      if (!validState && !validReceipt) return issue("OUTBOX_STATE_INVALID");
      if (!validReceipt && state?.status === "rejected" && TRANSIENT.has(state.errorCode) && !LEGACY_GATEWAY_REJECTIONS.has(state.errorCode)) return issue("OUTBOX_STATE_UNCERTAIN");
      const savedState = validState && hasState ? {
        status: state.status,
        attempts: state.attempts,
        nextAttemptAt: state.nextAttemptAt,
        errorCode: state.errorCode,
        manualOnly: state.manualOnly,
        retryNotBefore: state.retryNotBefore
      } : void 0;
      const recoverGatewayRejection = !validReceipt && savedState?.status === "rejected" && LEGACY_GATEWAY_REJECTIONS.has(savedState.errorCode);
      const result = { raw, entry: clone({
        ...entry,
        ...savedState,
        status: validReceipt ? "sent" : recoverGatewayRejection ? "pending" : savedState?.status ?? "pending",
        attempts: !skipState && validState ? savedState?.attempts ?? 0 : null,
        nextAttemptAt: recoverGatewayRejection ? 0 : savedState?.nextAttemptAt ?? entry.notBefore,
        ...validReceipt ? { receipt } : {}
      }) };
      if (!validState) result.issue = { id, reason: "OUTBOX_STATE_INVALID", blocked: false };
      if (!validReceipt) {
        try {
          validatePayload(entry.payload, playerId);
        } catch {
          return issue("OUTBOX_PAYLOAD_UNSUPPORTED");
        }
      }
      return result;
    }
    async function inspect({ forDispatch = false } = {}) {
      const keys = await storageKeys();
      const ids = /* @__PURE__ */ new Set();
      const unusual = [];
      for (const name of keys) {
        const match = /^appamada\.outbox\.v1\.(entry|state|receipt|cancelled)\.(.*)$/.exec(name);
        if (match) ids.add(match[2]);
        else if (name.startsWith("appamada.outbox.") && !name.startsWith(`${PREFIX2}pause.`)) unusual.push(name);
      }
      const entries = [], issues = [], raw = [];
      let unidentifiedCount = 0;
      for (const id of ids) {
        const item = await inspectRecord(id, keys, { forDispatch });
        if (item.entry) entries.push(item.entry);
        if (item.issue) issues.push(item.issue);
        if (item.raw) raw.push(...item.raw);
        unidentifiedCount += item.unidentified ?? 0;
      }
      for (const name of unusual) {
        const value = await read(name);
        const owner = value?.payload?.bmsir_player_id;
        if (owner === playerId) {
          issues.push({ id: name, reason: "OUTBOX_KEY_INVALID", blocked: true });
          raw.push({ key: name, value });
        } else if (typeof owner !== "string" || !/^\d+$/.test(owner)) unidentifiedCount++;
      }
      entries.sort((a, b) => a.createdAt - b.createdAt || a.payload.request_id.localeCompare(b.payload.request_id));
      const head = entries.find((entry) => ["pending", "sending"].includes(entry.status));
      const pause = keys.has(key("pause", playerId)) ? await read(key("pause", playerId)) : void 0;
      const validPause = pause === void 0 || record(pause) && timestamp(pause.until) && typeof pause.errorCode === "string" && (pause.retryNotBefore === void 0 || timestamp(pause.retryNotBefore));
      if (!validPause) {
        issues.push({ id: "pause", reason: "OUTBOX_PAUSE_INVALID", blocked: true });
      }
      if (pause !== void 0) raw.push({ key: key("pause", playerId), value: pause });
      const paused = validPause && pause?.until > now();
      const queue = head ? {
        requestId: head.payload.request_id,
        manualOnly: Boolean(head.manualOnly),
        nextAttemptAt: Math.max(head.nextAttemptAt, paused ? pause.until : 0),
        errorCode: !validPause ? "OUTBOX_PAUSE_INVALID" : paused ? pause.errorCode : head.errorCode,
        blocked: !validPause
      } : null;
      return { entries, issues, unidentifiedCount, raw, reservedIds: ids, queue };
    }
    async function getEntry(id) {
      const item = await inspectRecord(id, await storageKeys());
      return item.entry ?? (item.issue ? { status: "review", errorCode: item.issue.reason } : null);
    }
    async function list() {
      return (await inspect()).entries;
    }
    async function coordinate(task, nonBlocking = false) {
      const previous = localQueues.get(storage) ?? Promise.resolve();
      const current = previous.catch(() => {
      }).then(() => {
        if (typeof locks?.request !== "function") return task();
        const name = `appamada-outbox-${playerId}`;
        return nonBlocking ? locks.request(
          name,
          { ifAvailable: true },
          (lock) => lock ? task() : { status: "busy" }
        ) : locks.request(name, task);
      });
      const tail = current.then(() => {
      }, () => {
      });
      localQueues.set(storage, tail);
      try {
        return await current;
      } finally {
        if (localQueues.get(storage) === tail) localQueues.delete(storage);
      }
    }
    async function dispatch(task) {
      if (dispatching) return { status: "busy" };
      dispatching = true;
      try {
        return await coordinate(task, true);
      } finally {
        dispatching = false;
      }
    }
    async function enqueue(payload, metadata, { defer = false } = {}) {
      validatePayload(payload, playerId);
      const save = async () => {
        const snapshot = await inspect();
        const { entries } = snapshot;
        const sameId = entries.find((entry2) => entry2.payload.request_id === payload.request_id);
        if (sameId) {
          const fields = COMMON_FIELDS.concat(payload.application_type === "new" ? ["title", "artist"] : []);
          if (JSON.stringify(fields.map((field) => sameId.payload[field])) !== JSON.stringify(fields.map((field) => payload[field]))) {
            throw new OutboxError("OUTBOX_CONFLICT");
          }
          return sameId;
        }
        if (await read(key("cancelled", payload.request_id))) throw new OutboxError("OUTBOX_CONFLICT");
        if (snapshot.reservedIds.has(payload.request_id)) throw new OutboxError("OUTBOX_REVIEW_REQUIRED");
        const intent = (value) => JSON.stringify(COMMON_FIELDS.concat(value.application_type === "new" ? ["title", "artist"] : []).filter((field) => !["request_id", "client_version"].includes(field)).map((field) => value[field]));
        const existing = entries.find((entry2) => ["pending", "sending"].includes(entry2.status) && intent(entry2.payload) === intent(payload));
        if (existing) return existing;
        if (entries.filter((entry2) => ["pending", "sending"].includes(entry2.status)).length >= maxEntries) {
          throw new OutboxError("OUTBOX_FULL");
        }
        const entry = {
          version: 1,
          createdAt: now(),
          notBefore: defer ? now() + 3e4 : 0,
          payload: clone(payload),
          metadata: { title: String(metadata?.title ?? ""), artist: String(metadata?.artist ?? "") }
        };
        await write(key("entry", payload.request_id), entry);
        notify();
        return getEntry(payload.request_id);
      };
      return coordinate(save);
    }
    async function sendEntry(id, manual) {
      const entry = await getEntry(id);
      if (!entry) return { status: "missing" };
      if (["sent", "rejected", "review"].includes(entry.status)) return entry;
      if (entry.manualOnly && !manual) return {
        status: "waiting",
        errorCode: entry.errorCode,
        nextAttemptAt: entry.nextAttemptAt,
        manualOnly: true
      };
      if (entry.retryNotBefore > now() || entry.nextAttemptAt > now() && (!manual || entry.status === "sending" || entry.errorCode === "RATE_LIMITED")) {
        return { status: "waiting", errorCode: entry.errorCode, nextAttemptAt: Math.max(entry.nextAttemptAt, entry.retryNotBefore ?? 0) };
      }
      const pause = await read(key("pause", playerId));
      if (pause !== void 0 && (!record(pause) || !timestamp(pause.until) || typeof pause.errorCode !== "string" || pause.retryNotBefore !== void 0 && !timestamp(pause.retryNotBefore))) {
        return { status: "review", errorCode: "OUTBOX_PAUSE_INVALID" };
      }
      if (pause?.retryNotBefore > now() || pause?.until > now() && (!manual || pause.errorCode === "RATE_LIMITED")) {
        return { status: "waiting", errorCode: pause.errorCode, nextAttemptAt: Math.max(pause.until, pause.retryNotBefore ?? 0) };
      }
      const state = {
        status: "sending",
        attempts: entry.attempts + 1,
        nextAttemptAt: now() + 9e4,
        errorCode: ""
      };
      await write(key("state", id), state);
      if (await read(key("cancelled", id))) return { status: "missing" };
      notify();
      let result;
      try {
        result = await apiClient.submit(clone(entry.payload));
        if (typeof result?.ok !== "boolean" || result.ok && (!matchesRequestId(result.request_id, id) || typeof result.deduplicated !== "boolean")) {
          throw new OutboxError("API_INVALID_RESPONSE");
        }
        if (!result?.ok && typeof result?.error?.code !== "string") throw new OutboxError("API_INVALID_RESPONSE");
      } catch (error) {
        result = { ok: false, error: { code: isCommunicationError(error?.code) || MANUAL_RESUME.has(error?.code) ? error.code : "API_NETWORK_ERROR" } };
      }
      if (result.ok) {
        try {
          await write(key("receipt", id), { request_id: id, sentAt: now(), deduplicated: result.deduplicated });
        } catch (error) {
          const acknowledged = await getEntry(id);
          if (acknowledged?.status !== "sent") throw error;
        }
      } else {
        const errorCode = result.error.code;
        const retryable = !PERMANENT.has(errorCode);
        const manualOnly = MANUAL_RESUME.has(errorCode) || !TRANSIENT.has(errorCode) && !PERMANENT.has(errorCode);
        const delay = errorCode === "RATE_LIMITED" ? rateRetryDelay(result.error.retry_after_ms) : Math.max(
          validRetryDelay(result.error.retry_after_ms) ?? 0,
          Math.min(3e5, 3e4 * 2 ** Math.min(state.attempts - 1, 4))
        );
        await write(key("state", id), {
          ...state,
          status: retryable ? "pending" : "rejected",
          nextAttemptAt: retryable ? deadline(delay) : 0,
          errorCode,
          manualOnly,
          retryNotBefore: validRetryDelay(result.error.retry_after_ms) === null ? 0 : deadline(delay)
        });
        if (retryable) {
          const oldPause = await read(key("pause", playerId));
          await write(key("pause", playerId), {
            until: Math.max(oldPause?.until ?? 0, deadline(delay)),
            retryNotBefore: Math.max(
              oldPause?.retryNotBefore ?? 0,
              validRetryDelay(result.error.retry_after_ms) === null ? 0 : deadline(delay)
            ),
            errorCode: oldPause?.until > deadline(delay) ? oldPause.errorCode : errorCode
          });
        }
      }
      notify();
      return await getEntry(id) ?? { status: result.ok ? "sent" : "rejected", errorCode: result.error?.code };
    }
    async function send(id) {
      return dispatch(() => sendEntry(id, true));
    }
    async function flush({ manual = false, limit = 5, shouldContinue = () => true } = {}) {
      return dispatch(async () => {
        const { entries, queue } = await inspect({ forDispatch: true });
        if (queue?.blocked) return [{ status: "review", errorCode: queue.errorCode }];
        const results = [];
        for (const entry of entries) {
          if (!shouldContinue()) break;
          if (!["pending", "sending"].includes(entry.status)) continue;
          const result = await sendEntry(entry.payload.request_id, manual);
          results.push(result);
          if (["pending", "waiting", "review"].includes(result.status) || results.length >= Math.min(5, limit)) break;
          await sleep(1e3);
        }
        return results;
      });
    }
    async function remove(id, { kind = "cancel" } = {}) {
      const result = await dispatch(async () => {
        const entry = await getEntry(id);
        if (!entry) return;
        if (entry.status === "review") throw new OutboxError("OUTBOX_REVIEW_REQUIRED");
        const completed = ["sent", "rejected"].includes(entry.status);
        if (kind === "cancel" && (completed || entry.attempts > 0) || kind === "receipt" && !completed || !["cancel", "receipt"].includes(kind)) throw new OutboxError("OUTBOX_CANNOT_CANCEL");
        if (kind === "cancel" && !canCancelUnsent) {
          throw new OutboxError("OUTBOX_CANCEL_UNSAFE");
        }
        await write(key("cancelled", id), true);
        try {
          for (const kind2 of ["entry", "state", "receipt"]) await storage.remove(key(kind2, id));
        } catch {
          throw new OutboxError("OUTBOX_STORAGE_UNAVAILABLE");
        }
        notify();
      });
      if (result?.status === "busy") throw new OutboxError("OUTBOX_BUSY");
    }
    return Object.freeze({
      enqueue,
      list,
      send,
      flush,
      remove,
      canCancelUnsent,
      async inspect() {
        const { entries, issues, unidentifiedCount, queue } = await inspect();
        return { entries, issues, unidentifiedCount, queue };
      },
      async exportData() {
        const { entries, issues, raw, unidentifiedCount } = await inspect();
        const ownRaw = raw.filter((record2) => ![record2.value?.payload?.bmsir_player_id, record2.value?.bmsir_player_id].some((owner) => typeof owner === "string" && /^\d+$/.test(owner) && owner !== playerId));
        return JSON.stringify({
          version: 1,
          exportedAt: now(),
          entries,
          issues,
          records: ownRaw.map(preserveRawRecord),
          omittedRecords: {
            count: raw.length - ownRaw.length,
            notice: "別の所有者を示す情報を含む異常原本は、保存領域に残して通常の控え出力から除外しています。"
          },
          unidentified: {
            count: unidentifiedCount,
            included: false,
            notice: "所有者を確認できない原本は保存領域に残しています。内容はこの控えに含めません。"
          }
        }, null, 2);
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    });
  }
  function startOutboxSync({ outbox, window: window2, onError = () => {
  }, intervalMs = 3e4 }) {
    let stopped = false;
    let disposed = false;
    let running = false;
    let timer;
    async function tick() {
      if (stopped || running) return;
      running = true;
      try {
        await outbox.flush({ shouldContinue: () => !stopped });
      } catch (error) {
        onError(error);
      } finally {
        running = false;
      }
      if (!stopped) timer = window2.setTimeout(tick, intervalMs);
    }
    function wake() {
      if (stopped || window2.document.visibilityState === "hidden") return;
      window2.clearTimeout(timer);
      void tick();
    }
    function pause() {
      stopped = true;
      window2.clearTimeout(timer);
    }
    function resume() {
      if (disposed) return;
      stopped = false;
      void tick();
    }
    function stop() {
      disposed = true;
      pause();
      window2.removeEventListener("online", wake);
      window2.document.removeEventListener("visibilitychange", wake);
      window2.removeEventListener("pagehide", pause);
      window2.removeEventListener("pageshow", resume);
    }
    window2.addEventListener("online", wake);
    window2.document.addEventListener("visibilitychange", wake);
    window2.addEventListener("pagehide", pause);
    window2.addEventListener("pageshow", resume);
    void tick();
    return stop;
  }

  // src/ui.js
  var ERROR_MESSAGES = Object.freeze({
    API_NETWORK_ERROR: "通信に失敗しました。時間を置いて再度お試しください。",
    API_TIMEOUT: "通信がタイムアウトしました。時間を置いて再度お試しください。",
    API_INVALID_RESPONSE: "サーバーから正しい応答を取得できませんでした。",
    API_NOT_CONFIGURED: "申請APIが設定されていません。",
    SUBMISSIONS_DISABLED: "現在、不放逸への申請受付を一時停止しています。",
    GATEWAY_NOT_CONFIGURED: "申請受付の準備が整っていません。時間を置いてお試しください。",
    GATEWAY_AUTH_REQUIRED: "申請用Userscriptを最新版へ更新してください。保存した提案は保持されています。",
    GATEWAY_SOURCE_REQUIRED: "送信元を確認できませんでした。時間を置いてお試しください。",
    GATEWAY_UNAVAILABLE: "申請受付へ接続できませんでした。時間を置いてお試しください。",
    BAD_REQUEST: "送信内容を確認できませんでした。",
    APPLICATION_TYPE_INVALID: "申請種別が正しくありません。",
    LOGIN_NAME_MISSING: "BMSIRのログインユーザー名を取得できませんでした。",
    PLAYER_ID_INVALID: "BMSIRプレイヤーIDを確認できませんでした。",
    MD5_INVALID: "譜面MD5が正しくありません。",
    MD5_MISMATCH: "BMSIR URLと譜面MD5が一致しません。",
    IR_URL_INVALID: "BMSIR譜面URLが正しくありません。",
    CHART_NOT_FOUND: "不放逸に登録されていません。",
    CHART_DUPLICATED: "同じMD5の譜面が複数登録されています。管理者へご連絡ください。",
    CHART_ALREADY_EXISTS: "すでに不放逸に登録されています。",
    CURRENT_LEVEL_UNSUPPORTED: "現在の難易度は申請対象外です。",
    TITLE_REQUIRED: "曲名を取得できませんでした。",
    TITLE_TOO_LONG: "曲名が長すぎます。",
    ARTIST_REQUIRED: "artistを取得できませんでした。",
    ARTIST_TOO_LONG: "artistが長すぎます。",
    LEVEL_REQUIRED: "難易度を選択してください。",
    LEVEL_INVALID: "選択した難易度が正しくありません。",
    SAME_AS_CURRENT: "現在と異なる難易度を選択してください。",
    COMMENT_TOO_LONG: "コメントは500文字以内にしてください。",
    CLIENT_VERSION_INVALID: "Userscriptのバージョン情報が正しくありません。",
    REQUEST_ID_INVALID: "送信識別子を生成できませんでした。",
    RATE_LIMITED: "短時間の投稿数が多すぎます。少し待ってください。",
    LOCK_TIMEOUT: "サーバーが混み合っています。時間を置いて再度お試しください。",
    SHEET_NOT_FOUND: "申請先シートが設定されていません。",
    SHEET_SCHEMA_INVALID: "申請先シートの構成が正しくありません。",
    REQUEST_ID_CONFLICT: "送信識別子が競合しました。画面を開き直してください。",
    WRITE_FAILED: "申請一覧へ保存できませんでした。",
    INTERNAL_ERROR: "サーバー内部でエラーが発生しました。",
    OUTBOX_STORAGE_UNAVAILABLE: "保存した提案の読み書きができませんでした。保存権限や空き容量を確認してください。送信状況は「保存した提案」で確認してください。",
    OUTBOX_INVALID_DATA: "保存した提案を読み取れませんでした。データは削除していません。",
    OUTBOX_REVIEW_REQUIRED: "保存データの確認が必要です。原本を残し、自動送信を止めています。控えを保存して管理者へご相談ください。",
    OUTBOX_KEY_INVALID: "保存データの識別子または保存形式を確認できません。",
    OUTBOX_VERSION_UNSUPPORTED: "この版では読めない保存形式です。対応するUserscriptでの確認が必要です。",
    OUTBOX_METADATA_INVALID: "保存日時または曲名・artistの保存情報を確認できません。",
    OUTBOX_PAYLOAD_INVALID: "保存された申請内容の形式を確認できません。",
    OUTBOX_PAYLOAD_UNSUPPORTED: "以前の申請内容が現在の受付条件に合いません。内容を自動変更せず保全しています。",
    OUTBOX_STATE_INVALID: "過去の送信状態を確認できません。未送信とは扱いません。",
    OUTBOX_STATE_UNCERTAIN: "通信失敗と受付不可の記録が矛盾しています。受付状況が不明なため、原本を保全して自動送信を止めています。",
    OUTBOX_RECEIPT_INVALID: "送信結果の記録を確認できません。未送信とは扱いません。",
    OUTBOX_CANCELLATION_INVALID: "保存取消の記録を確認できません。自動送信は行いません。",
    OUTBOX_PAUSE_INVALID: "投稿間隔の待機記録を確認できません。安全のため再送を止め、原本を残しています。控えを保存して管理者へご相談ください。",
    OUTBOX_FULL: "送信待ち・送信結果未確定の提案が上限200件に達しました。完了控えや要確認データは別に保持しています。",
    OUTBOX_CONFLICT: "同じ申請の保存内容が一致しません。保存した提案を確認してください。",
    OUTBOX_CANNOT_CANCEL: "送信を試みた提案は、受け付けられた可能性があるため取り消せません。",
    OUTBOX_CANCEL_UNSAFE: "複数ページ間で送信と取消の順序を保証できないため、この環境では未送信の保存取消を利用できません。",
    OUTBOX_BUSY: "保存した提案を送信中です。少し待ってください。"
  });
  var STYLE = `
.appamada-menu,.appamada-overlay{font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
.appamada-menu{position:fixed;z-index:12000;min-width:190px;padding:6px;background:#fff;color:#222;border:1px solid #888;border-radius:8px;box-shadow:0 8px 24px #0004}
.appamada-menu-title{padding:6px 10px;font-weight:700;border-bottom:1px solid #ddd}
.appamada-menu button,.appamada-modal button{font:inherit}
.appamada-menu button{display:block;width:100%;padding:8px 10px;text-align:left;border:0;background:transparent;border-radius:5px;color:inherit;cursor:pointer}
.appamada-menu button:hover,.appamada-menu button:focus{background:#e8eef8;outline:2px solid #4b75b8}
.appamada-menu .appamada-link{display:block;padding:8px 10px;text-decoration:underline}
.appamada-menu .appamada-link,.appamada-modal .appamada-link{color:#174c8a}
.appamada-overlay{position:fixed;inset:0;z-index:12010;display:grid;place-items:center;padding:20px;background:#0008}
.appamada-modal{box-sizing:border-box;width:min(680px,100%);max-height:90vh;overflow:auto;padding:20px;background:#fff;color:#222;color-scheme:light;border-radius:12px;box-shadow:0 14px 40px #0006}
.appamada-modal-header{display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid #ddd}
.appamada-modal-header h2{margin:0 0 12px;font-size:1.25rem;color:#222;font-weight:700;opacity:1;text-shadow:none}
.appamada-close{padding:5px 10px;border:1px solid #888;border-radius:5px;background:#fff;color:#222;opacity:1;-webkit-text-fill-color:#222;cursor:pointer}
.appamada-modal .appamada-close:disabled{background:#eee;color:#777;-webkit-text-fill-color:#777;cursor:not-allowed}
.appamada-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:5px 12px;margin:16px 0}
.appamada-facts .appamada-meta{line-height:1.5;height:1.5em;white-space:nowrap;overflow:auto hidden;scrollbar-width:none}
.appamada-form-status{box-sizing:border-box;height:3.6em;overflow:auto;overflow-wrap:anywhere;line-height:1.4;margin-top:8px}
.appamada-form-status .appamada-status{margin:0;padding:5px 8px;font-size:.9em}
.appamada-form-status:empty{visibility:hidden}
.appamada-form-status .appamada-link{padding:0 8px}
.appamada-modal:has(.appamada-form-status){scrollbar-gutter:stable}
.appamada-modal .appamada-actions{min-height:38px;margin-top:4px}
.appamada-actions .appamada-submit{min-width:min(100%,11em)}
.appamada-overlay .appamada-step .appamada-selected{width:8em;line-height:1.4;min-width:0;white-space:nowrap;font-size:clamp(12px,3vw,1.1rem)}
.appamada-toasts{position:fixed;bottom:16px;right:16px;max-width:min(32em,90vw);z-index:12020;pointer-events:none}
.appamada-toasts .appamada-status{padding:12px;background:#fff;color:#222;border:1px solid #777;border-radius:6px;overflow-wrap:anywhere}
.appamada-facts .appamada-tags{display:flex;flex-wrap:wrap;align-items:center;gap:4px}
.appamada-tags span{padding:1px 6px;border:1px solid #a0b3ce;background:#edf3fb;color:#193e70;font:13px/1.4 system-ui,sans-serif;overflow-wrap:anywhere}
.appamada-facts dt{font-weight:700}.appamada-facts dd{margin:0;overflow-wrap:anywhere}
.appamada-level-grid{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 14px}
.appamada-level-grid button,.appamada-step button{padding:6px 10px;border:1px solid #777;border-radius:6px;background:#fff;color:#222;cursor:pointer}
.appamada-level-grid button[aria-pressed="true"]{background:#244f91;color:#fff;border-color:#244f91}
.appamada-step button:disabled,.appamada-level-grid button:disabled{background:#eee;color:#777;cursor:not-allowed;opacity:1}
.appamada-step{display:flex;align-items:center;justify-content:center;gap:10px;margin:12px 0}
.appamada-selected{min-width:90px;text-align:center;font-weight:700;font-size:1.2rem}
.appamada-comment{display:grid;gap:5px;margin:14px 0}.appamada-comment textarea{box-sizing:border-box;width:100%;min-height:90px;padding:8px;border:1px solid #777;background:#fff;color:#222;color-scheme:light;opacity:1;-webkit-text-fill-color:#222;caret-color:#222;font:inherit}
.appamada-count{text-align:right}.appamada-count-error{color:#b00020;font-weight:700}
.appamada-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}.appamada-submit{padding:8px 16px;border:0;border-radius:6px;background:#244f91;color:#fff;cursor:pointer}.appamada-submit:disabled{background:#999;cursor:not-allowed}
.appamada-submit-danger{background:#a51d2d}.appamada-warning{padding:10px;border-left:4px solid #a51d2d;background:#fff1f2;color:#6f101c}
.appamada-status{margin:12px 0;padding:10px;border-radius:6px;background:#eef3fb}.appamada-status-error{background:#fdebec;color:#8b0018}.appamada-status-success{background:#e8f6ec;color:#145a28}
.appamada-subheading{margin:14px 0 4px;font-weight:700}
.appamada-saved-item{padding:12px 0;border-bottom:1px solid #ddd}.appamada-saved-item p{overflow-wrap:anywhere}
`;
  function element(document2, tagName, options = {}) {
    const node = document2.createElement(tagName);
    if (options.className) node.className = options.className;
    if (options.text !== void 0) node.textContent = options.text;
    if (options.type) node.type = options.type;
    return node;
  }
  function addFact(document2, list, label, value) {
    const field = element(document2, "dd", { text: value });
    list.append(element(document2, "dt", { text: label }), field);
    return field;
  }
  function createRequestId(cryptoObject) {
    if (typeof cryptoObject?.randomUUID === "function") {
      return cryptoObject.randomUUID();
    }
    if (typeof cryptoObject?.getRandomValues !== "function") {
      throw new Error("Secure UUID generation is unavailable");
    }
    const bytes = cryptoObject.getRandomValues(new Uint8Array(16));
    bytes[6] = bytes[6] & 15 | 64;
    bytes[8] = bytes[8] & 63 | 128;
    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function errorMessageFor(code) {
    return Object.hasOwn(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code] : "申請を処理できませんでした。時間を置いて再度お試しください。";
  }
  function retryDescription(entry, now = Date.now(), autoSync = true) {
    if (entry.status === "sent") return "申請を受け付けました。難易度表への反映・承認完了を示すものではありません。";
    if (entry.status === "rejected") return "受付不可の控えです。自動で再送しません。控えの削除は申請の撤回ではありません。";
    if (entry.status === "review" || entry.blocked) return "確認が必要なため自動送信しません。原本の控えを保存して確認してください。";
    if (entry.manualOnly) return "自動再送は保留しています。設定や対応版を確認後、「送信待ちを再送」で再開できます。元の申請内容・識別子は変更しません。";
    const time = new Date(entry.nextAttemptAt);
    const hasWait = entry.nextAttemptAt > now && Number.isFinite(time.getTime());
    const next = autoSync ? hasWait ? `次の自動再送は${time.toLocaleString("ja-JP")}以降です。` : "このページを開いている間、順番に自動再送します。" : `${hasWait ? `再送可能になるのは${time.toLocaleString("ja-JP")}以降です。` : ""}曲ページを開くか「保存した提案」から再送してください。`;
    if (entry.status === "sending") return `受付結果がまだ確定していません。取り消さず、同じ識別子で確認し直します。${next}`;
    return `${entry.errorCode === "RATE_LIMITED" ? "投稿間隔の制限が終わるのを待っています。" : ""}${next}`;
  }
  function showSubmissionUnavailable(document2, pageUrl, code) {
    let url;
    try {
      url = new URL(pageUrl);
    } catch {
      return;
    }
    if (url.protocol !== "https:" || !["bms-ir.org", "www.bms-ir.org"].includes(url.hostname) || url.pathname !== "/new/song") return;
    const messages = {
      NOT_LOGGED_IN: "不放逸の申請は、BMS-IRへログインすると利用できます。",
      USER_DOM_INVALID: "ログイン情報の構造を確認できないため、不放逸の申請を開始できません。",
      SONG_DOM_INVALID: "譜面ページの構造を確認できないため、不放逸の申請を開始できません。",
      MD5_MISMATCH: "譜面の識別情報が一致しないため、不放逸の申請を開始できません。",
      MD5_INVALID: "URLの譜面識別情報を確認できないため、不放逸の申請を開始できません。"
    };
    let notice = document2.querySelector("[data-appamada-unavailable]");
    if (!notice) {
      notice = element(document2, "p");
      notice.dataset.appamadaUnavailable = "true";
      notice.setAttribute("role", "status");
      notice.style.cssText = "padding:8px;border:1px solid #888;background:#fff;color:#222;font:14px system-ui;";
      document2.body.append(notice);
    }
    notice.textContent = Object.hasOwn(messages, code) ? messages[code] : `不放逸の申請を開始できません。${errorMessageFor(code)}`;
  }
  function installSubmissionUi({
    document: document2,
    window: window2,
    parsedPage,
    apiClient,
    outbox,
    clientVersion = "0.0.0",
    cryptoObject = window2.crypto,
    addStyle,
    logger: logger2,
    loadSong,
    canOpenSongMenu = () => true
  }) {
    const resolvedSongElements = loadSong ? null : resolveSongElements(document2);
    if (resolvedSongElements && !resolvedSongElements.ok) {
      const error = new Error("Parsed song elements are no longer available");
      error.code = resolvedSongElements.error;
      throw error;
    }
    const { titleElement, artistElement } = resolvedSongElements ?? {};
    if (typeof addStyle === "function") {
      addStyle(STYLE);
    } else if (!document2.querySelector("style[data-appamada-style]")) {
      const style = element(document2, "style");
      style.dataset.appamadaStyle = "true";
      style.textContent = STYLE;
      document2.head.append(style);
    }
    let activeMenu = null;
    let activeModal = null;
    const inFlight = /* @__PURE__ */ new Set();
    const toasts = element(document2, "div", { className: "appamada-toasts" });
    let lookupUnavailableUntil = 0;
    const describeRetry = (entry) => retryDescription(entry, Date.now(), !loadSong);
    function markLookupUnavailable(code) {
      if (isCommunicationError(code)) lookupUnavailableUntil = Date.now() + 3e4;
    }
    function offlineInfo(container) {
      container.append(statusNode(document2, OFFLINE_NOTICE), statusNode(
        document2,
        outbox ? loadSong ? "提案はこのブラウザに保存されます。再送するには、曲ページを開くか「保存した提案」をご利用ください。" : "提案はこのブラウザに保存され、通信が回復したら順番に送信されます。" : errorMessageFor("OUTBOX_STORAGE_UNAVAILABLE"),
        outbox ? "info" : "error"
      ));
    }
    function closeMenu() {
      activeMenu?.remove();
      activeMenu = null;
    }
    function closeModal() {
      activeModal?.cancelLoad?.();
      activeModal?.overlay.remove();
      activeModal = null;
    }
    function modalShell(title) {
      closeModal();
      const overlay = element(document2, "div", { className: "appamada-overlay" });
      const modal = element(document2, "section", { className: "appamada-modal" });
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      const header = element(document2, "header", { className: "appamada-modal-header" });
      const heading = element(document2, "h2", { text: title });
      const close = element(document2, "button", {
        className: "appamada-close",
        text: "閉じる",
        type: "button"
      });
      close.addEventListener("click", closeModal);
      header.append(heading, close);
      const content = element(document2, "div");
      modal.append(header, content);
      overlay.append(modal);
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) closeModal();
      });
      document2.body.append(overlay);
      activeModal = { overlay, modal, content };
      close.focus();
      return activeModal;
    }
    function statusNode(document3, message, kind = "info") {
      const status = element(document3, "p", {
        className: `appamada-status${kind === "error" ? " appamada-status-error" : ""}${kind === "success" ? " appamada-status-success" : ""}`,
        text: message
      });
      status.setAttribute("role", kind === "error" ? "alert" : "status");
      return status;
    }
    function facts(values) {
      const list = element(document2, "dl", { className: "appamada-facts" });
      for (const [label, value] of values) addFact(document2, list, label, String(value));
      return list;
    }
    function commentField(onChange) {
      const wrapper = element(document2, "label", { className: "appamada-comment" });
      wrapper.append(element(document2, "span", { text: "コメント（任意）" }));
      const textarea = element(document2, "textarea");
      const count = element(document2, "span", { className: "appamada-count", text: "0 / 500" });
      textarea.addEventListener("input", () => {
        const length = codePointLength(textarea.value);
        count.textContent = `${length} / 500`;
        count.classList.toggle("appamada-count-error", length > 500);
        onChange();
      });
      wrapper.append(textarea, count);
      return { wrapper, textarea };
    }
    function levelButton(level, onSelect) {
      const button = element(document2, "button", { text: level, type: "button" });
      button.dataset.level = level;
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => onSelect(level));
      return button;
    }
    function commonPayload(song, applicationType, comment) {
      return {
        application_type: applicationType,
        request_id: createRequestId(cryptoObject),
        md5: song.md5,
        proposed_level: "",
        comment,
        bmsir_user_name: parsedPage.user.name,
        bmsir_player_id: parsedPage.user.playerId,
        ir_url: song.irUrl,
        client_version: clientVersion
      };
    }
    async function runSubmit({ song, payload, button, updateDisabled, statusContainer, offline = false }) {
      if (button.dataset.submitting === "true") return;
      button.dataset.submitting = "true";
      button.textContent = offline ? "保存中…" : "送信中…";
      updateDisabled();
      statusContainer.replaceChildren(statusNode(document2, offline ? "提案をブラウザに保存しています。" : "申請を送信しています。"));
      function refused(code) {
        statusContainer.replaceChildren(statusNode(document2, errorMessageFor(code), "error"));
        button.dataset.submitting = "false";
        if (["CHART_ALREADY_EXISTS", "CHART_NOT_FOUND", "CHART_DUPLICATED", "CURRENT_LEVEL_UNSUPPORTED"].includes(code)) {
          button.dataset.completed = "true";
          button.textContent = "受付不可";
        } else {
          button.textContent = offline ? "ブラウザに保存" : "申請を送信";
        }
        updateDisabled();
      }
      try {
        if (outbox) {
          const entry = await outbox.enqueue(payload, song, { defer: offline });
          const result2 = offline ? entry : await outbox.send(entry.payload.request_id);
          if (result2.status === "sent") {
            statusContainer.replaceChildren(statusNode(document2, "申請を送信しました。", "success"));
            button.textContent = "送信済み";
          } else if (["rejected", "review"].includes(result2.status)) {
            return refused(result2.errorCode);
          } else {
            markLookupUnavailable(result2.errorCode);
            const reason = result2.errorCode && !isCommunicationError(result2.errorCode) ? `${errorMessageFor(result2.errorCode)} ` : "";
            statusContainer.replaceChildren(statusNode(
              document2,
              `${isCommunicationError(result2.errorCode) ? `${OFFLINE_NOTICE}。 ` : ""}${reason}提案をブラウザに保存しました。まだ送信完了していません。${describeRetry(result2)}右クリックの「保存した提案」から確認できます。`
            ));
            button.textContent = "保存済み（送信待ち）";
          }
          button.dataset.completed = "true";
          updateDisabled();
          return;
        }
        const result = await apiClient.submit(payload);
        if (result.ok) {
          if (!matchesRequestId(result.request_id, payload.request_id) || typeof result.deduplicated !== "boolean") {
            throw new ApiClientError("API_INVALID_RESPONSE", "Mismatched acknowledgement");
          }
          const message = result.deduplicated ? "この申請はすでに送信済みです。" : "申請を送信しました。";
          statusContainer.replaceChildren(statusNode(document2, message, "success"));
          button.textContent = "送信済み";
          button.dataset.completed = "true";
          return;
        }
        logger2?.debug?.("SUBMIT_FAILED", result.error.code);
        return refused(result.error.code);
      } catch (error) {
        const code = error?.code ?? "INTERNAL_ERROR";
        logger2?.debug?.("SUBMIT_FAILED", code);
        return refused(code);
      }
    }
    function applicationForm(type, link) {
      const isChange = type === "change";
      const isNew = type === "new";
      const heading = { change: "難易度変更申請", new: "新規譜面申請", delete: "削除申請" }[type];
      const shell = modalShell("不放逸 " + heading);
      const preview = link?.preview;
      const tentative = isNew ? null : preview?.level ?? null;
      let song = link ? null : parsedPage.song;
      let pendingIntent = null;
      let chart = null;
      let posted = false;
      let current = tentative;
      let selectedLevel = isChange ? tentative : null;
      let edited = false;
      let phase = "checking";
      const info = element(document2, "div", { className: "appamada-form-status" });
      const list = element(document2, "dl", { className: "appamada-facts" });
      const title = addFact(document2, list, "曲名", preview?.title || song?.title || "確認中…");
      const artist = addFact(document2, list, "artist", preview?.artist || song?.artist || "確認中…");
      title.className = artist.className = "appamada-meta";
      title.title = title.textContent;
      artist.title = artist.textContent;
      if (isNew) addFact(document2, list, "md5", link?.md5 ?? parsedPage.song.md5);
      addFact(document2, list, "投稿者", parsedPage.user.name);
      const level = isNew ? null : addFact(
        document2,
        list,
        "現在難易度",
        tentative === null ? "確認中…" : "卍" + tentative + "（仮・確認中）"
      );
      if (level) level.className = "appamada-meta";
      if (preview?.tags.length) {
        const tags = addFact(document2, list, "難易度表", "");
        tags.className = "appamada-tags";
        for (const text of preview.tags) tags.append(element(document2, "span", { text }));
      }
      info.append(statusNode(document2, "登録状況を確認中です。先に送信できます。"));
      shell.content.append(list);
      const buttons = [];
      let harder, easier, selected;
      function grid(levels) {
        const group = element(document2, "div", { className: "appamada-level-grid" });
        for (const value of levels) {
          const button = levelButton(value, selectLevel);
          buttons.push(button);
          group.append(button);
        }
        return group;
      }
      const subheading = (text) => element(document2, "p", { className: "appamada-subheading", text });
      if (isChange) {
        const step = element(document2, "div", { className: "appamada-step" });
        harder = element(document2, "button", { text: "難しく ↑", type: "button" });
        selected = element(document2, "span", { className: "appamada-selected" });
        easier = element(document2, "button", { text: "易しく ↓", type: "button" });
        harder.addEventListener("click", () => selectLevel(getHarderLevel(selectedLevel)));
        easier.addEventListener("click", () => selectLevel(getEasierLevel(selectedLevel)));
        step.append(harder, selected, easier);
        shell.content.append(
          subheading("変更案"),
          step,
          subheading("特殊レベル"),
          grid(SPECIAL_LEVELS),
          subheading("通常レベルを直接選択"),
          grid(STEP_LEVELS)
        );
      } else if (isNew) {
        shell.content.append(subheading("難易度"));
        for (const [label, levels] of [
          ["通常", STEP_LEVELS.slice(0, 10)],
          ["10～12", STEP_LEVELS.slice(10, 19)],
          ["高難度", STEP_LEVELS.slice(19)],
          ["特殊", SPECIAL_LEVELS]
        ]) shell.content.append(subheading(label), grid(levels));
      } else {
        shell.content.append(element(document2, "p", {
          className: "appamada-warning",
          text: "卍0未満として不放逸から削除すべき譜面のみ申請してください。"
        }));
      }
      const { textarea: comment, wrapper } = commentField(update);
      const actions = element(document2, "div", { className: "appamada-actions" });
      const submit = element(document2, "button", {
        className: "appamada-submit" + (type === "delete" ? " appamada-submit-danger" : ""),
        text: "申請を送信",
        type: "button"
      });
      actions.append(submit);
      shell.content.append(wrapper, info, actions);
      function selectLevel(value) {
        if (value === null) return;
        edited = true;
        selectedLevel = value;
        update();
      }
      function update() {
        const busy = Boolean(pendingIntent) || submit.dataset.submitting === "true" || submit.dataset.completed === "true";
        comment.readOnly = busy;
        if (isChange) {
          selected.textContent = selectedLevel === null ? "選択してください" : "卍" + selectedLevel;
          const noSteps = current === null || phase === "offline" || phase === "blocked";
          harder.disabled = busy || noSteps || getHarderLevel(selectedLevel) === null;
          easier.disabled = busy || noSteps || getEasierLevel(selectedLevel) === null;
        }
        for (const button of buttons) {
          button.setAttribute("aria-pressed", String(button.dataset.level === selectedLevel));
          button.disabled = busy || phase === "blocked";
        }
        const allowed = phase !== "blocked" && (phase !== "offline" || outbox);
        submit.disabled = !allowed || busy || codePointLength(comment.value) > 500 || codePointLength(comment.value.normalize("NFC")) > 500 || type !== "delete" && (!edited || selectedLevel === null) || isChange && selectedLevel === current;
      }
      function tellIfClosed() {
        if (activeModal === shell) return;
        const toast = statusNode(
          document2,
          heading + "・" + title.textContent + "：" + info.textContent,
          info.querySelector('[role="alert"]') ? "error" : "info"
        );
        toast.classList.add("appamada-toast");
        if (!toasts.isConnected) document2.body.append(toasts);
        toasts.append(toast);
        window2.setTimeout(() => {
          toast.remove();
          if (!toasts.childElementCount) toasts.remove();
        }, 6e3);
      }
      function sendWhenVerified() {
        if (!pendingIntent || !song || phase === "blocked") return;
        if (phase === "offline" && !outbox) {
          block(errorMessageFor("OUTBOX_STORAGE_UNAVAILABLE"));
          return;
        }
        const intent = pendingIntent;
        pendingIntent = null;
        if (isChange && intent.level === current && phase === "ready") {
          inFlight.delete(intent.key);
          info.replaceChildren(statusNode(document2, errorMessageFor("SAME_AS_CURRENT"), "error"));
          submit.textContent = "申請を送信";
          update();
          tellIfClosed();
          return;
        }
        let payload;
        try {
          payload = commonPayload(song, type, intent.comment);
        } catch {
          info.replaceChildren(statusNode(document2, errorMessageFor("REQUEST_ID_INVALID"), "error"));
          inFlight.delete(intent.key);
          submit.textContent = phase === "offline" ? "ブラウザに保存" : "申請を送信";
          update();
          tellIfClosed();
          return;
        }
        posted = true;
        if (level && phase === "checking") level.textContent = "未取得";
        payload.proposed_level = intent.level;
        if (isNew) Object.assign(payload, { title: song.title, artist: song.artist });
        void runSubmit({
          song,
          payload,
          button: submit,
          updateDisabled: update,
          statusContainer: info,
          offline: phase === "offline"
        }).finally(() => {
          inFlight.delete(intent.key);
          tellIfClosed();
        });
      }
      submit.addEventListener("click", () => {
        if (activeModal !== shell) return;
        update();
        if (submit.disabled) return;
        const proposed = type === "delete" ? "削除" : selectedLevel;
        const text = comment.value.normalize("NFC");
        const key = JSON.stringify([link?.md5 ?? song.md5, type, proposed, text]);
        if (inFlight.has(key)) {
          info.replaceChildren(statusNode(document2, "同じ申請を処理中です。"));
          return;
        }
        inFlight.add(key);
        pendingIntent = { key, level: proposed, comment: text };
        if (!song) {
          submit.textContent = "譜面を確認中…";
          info.replaceChildren(statusNode(document2, "譜面を確認して送信します。このタブは開いたままにしてください。"));
          update();
        }
        sendWhenVerified();
      });
      function showMetadata(data) {
        title.title = title.textContent = data.title;
        artist.title = artist.textContent = data.artist;
      }
      function verified(verifiedSong) {
        if (phase === "blocked") return;
        song = verifiedSong;
        showMetadata(chart || song);
        if (!pendingIntent && phase === "ready" && (!tentative || current === tentative)) {
          info.replaceChildren(statusNode(document2, "登録状況を確認しました。"));
        }
        sendWhenVerified();
      }
      function finish(registered, offline = false) {
        if (phase === "blocked" || posted) return;
        phase = offline ? "offline" : "ready";
        chart = registered;
        current = offline ? null : chart?.current_level ?? null;
        if (level) level.textContent = offline ? "取得できません" : "卍" + current;
        if (isChange && !edited) selectedLevel = current;
        if (chart) showMetadata(chart);
        info.replaceChildren();
        if (offline) {
          offlineInfo(info);
          submit.textContent = "ブラウザに保存";
          if (isChange) {
            for (const button of [harder, easier]) {
              button.title = "現在難易度を取得できないため選択できません。下のレベルから直接選んでください。";
              button.setAttribute("aria-label", button.textContent + "（現在難易度を取得できないため選択できません）");
            }
          }
        } else if (pendingIntent) {
          info.append(statusNode(document2, "譜面を確認して送信します。このタブは開いたままにしてください。"));
        } else if (tentative !== null && current !== tentative) {
          info.append(statusNode(document2, "一覧では卍" + tentative + "ですが、現在は卍" + current + "です。"));
        } else if (link) {
          info.append(statusNode(document2, song ? "登録状況を確認しました。" : "譜面を確認中です。先に送信できます。"));
        }
        update();
      }
      function block(message, offerSong = false) {
        if (phase === "blocked" || posted) return;
        phase = "blocked";
        if (pendingIntent) inFlight.delete(pendingIntent.key);
        pendingIntent = null;
        if (level) level.textContent = "確認できません";
        info.replaceChildren(statusNode(document2, message, "error"));
        if (offerSong) {
          const open = element(document2, "a", { className: "appamada-link", text: "曲ページを新しいタブで開く" });
          open.href = link.href;
          open.target = "_blank";
          open.rel = "noopener";
          info.append(open);
        }
        update();
        submit.textContent = "申請できません";
        tellIfClosed();
      }
      update();
      return {
        shell,
        verified,
        finish,
        block,
        waiting: () => Boolean(pendingIntent),
        needsLookup: () => !posted && phase !== "blocked"
      };
    }
    async function openWorkflow(applicationType, linkedSong) {
      closeMenu();
      const form = applicationForm(applicationType, linkedSong);
      const { shell } = form;
      const relevant = () => activeModal === shell || form.waiting();
      if (linkedSong) {
        const controller = new window2.AbortController();
        shell.cancelLoad = () => {
          if (!form.waiting()) controller.abort();
        };
        void loadSong(linkedSong.lookupUrl, controller.signal).catch(() => ({ ok: false })).then((result) => {
          if (!relevant() || controller.signal.aborted) return;
          shell.cancelLoad = null;
          if (!result.ok || result.song.md5 !== linkedSong.md5) {
            form.block(result.ok || result.error === "MD5_MISMATCH" ? errorMessageFor("MD5_MISMATCH") : "リンク先の譜面情報を確認できませんでした。曲ページを開いて申請してください。", true);
            return;
          }
          form.verified(result.song);
        });
      }
      if (lookupUnavailableUntil > Date.now()) {
        form.finish(null, true);
        return;
      }
      let lookup;
      try {
        lookup = await apiClient.lookup(linkedSong?.md5 ?? parsedPage.song.md5);
      } catch (error) {
        if (!relevant() || !form.needsLookup()) return;
        const code = error instanceof ApiClientError ? error.code : "INTERNAL_ERROR";
        logger2?.debug?.("LOOKUP_FAILED", code);
        if (isCommunicationError(code)) {
          markLookupUnavailable(code);
          form.finish(null, true);
        } else form.block(errorMessageFor(code));
        return;
      }
      if (!relevant() || !form.needsLookup()) return;
      lookupUnavailableUntil = 0;
      if (!lookup.ok) {
        logger2?.debug?.("LOOKUP_FAILED", lookup.error.code);
        form.block(errorMessageFor(lookup.error.code));
      } else if (applicationType !== "new" && !lookup.exists) {
        form.block("不放逸に未登録です。新規譜面申請を利用してください。");
      } else if (applicationType === "new" && lookup.exists) {
        form.block("すでに不放逸に登録されています。難易度変更申請を利用してください。");
      } else if (lookup.exists && !isAllowedLevel(lookup.chart.current_level)) {
        form.block(errorMessageFor("CURRENT_LEVEL_UNSUPPORTED"));
      } else {
        form.finish(lookup.chart);
      }
    }
    async function showSaved() {
      closeMenu();
      const shell = modalShell("不放逸 保存した提案");
      shell.content.append(statusNode(
        document2,
        loadSong ? "このブラウザに保存した提案です。「送信待ちを再送」で再送できます。" : "このブラウザに保存した提案です。BMS-IRの譜面ページを開いている間、送信待ちの提案を順番に送信します。"
      ));
      const actions = element(document2, "div", { className: "appamada-actions" });
      const retry = element(document2, "button", { className: "appamada-submit", type: "button", text: "送信待ちを再送" });
      const refresh = element(document2, "button", { className: "appamada-close", type: "button", text: "表示を更新" });
      const backup = element(document2, "button", { className: "appamada-close", type: "button", text: "控えを保存" });
      const status = element(document2, "div");
      const items = element(document2, "div");
      actions.append(retry, refresh, backup);
      shell.content.append(actions, status, items);
      let refreshVersion = 0;
      async function updateList() {
        const version = ++refreshVersion;
        try {
          const { entries, issues, unidentifiedCount, queue } = await outbox.inspect();
          if (activeModal !== shell || version !== refreshVersion) return;
          items.replaceChildren();
          items.append(statusNode(document2, `正常な提案：${entries.length}件 ／ 要確認：${issues.filter((issue) => issue.blocked).length}件` + (issues.some((issue) => !issue.blocked) ? ` ／ 記録警告：${issues.filter((issue) => !issue.blocked).length}件` : "")));
          if (queue && (queue.blocked || queue.manualOnly || queue.nextAttemptAt > Date.now())) {
            items.append(statusNode(document2, `先頭の提案を待っています。${queue.errorCode ? errorMessageFor(queue.errorCode) : ""}${describeRetry(queue)}後続の提案も申請順を保って待機します。`));
          }
          if (unidentifiedCount) items.append(statusNode(
            document2,
            `所有者を確認できない保存データが${unidentifiedCount}件あります。内容の表示・送信・通常の控え出力は行いません。原本は保存領域に残しています。`,
            "error"
          ));
          for (const issue of issues) {
            const item = element(document2, "section", { className: "appamada-saved-item" });
            item.append(
              facts([[issue.blocked ? "要確認の識別子" : "記録警告の識別子", issue.id], ["理由", errorMessageFor(issue.reason)]]),
              statusNode(document2, issue.blocked ? "原本を保全しています。この項目は自動送信しません。控えを保存して確認してください。" : "受領記録から送信済みを確認しています。異常な状態記録も原本の控えに含めます。")
            );
            items.append(item);
          }
          if (!entries.length && !issues.length && !unidentifiedCount) items.append(statusNode(document2, "保存した提案はありません。"));
          for (const entry of entries) {
            const item = element(document2, "section", { className: "appamada-saved-item" });
            const labels = { change: "難易度変更", new: "新規譜面", delete: "削除" };
            const states = { pending: "送信待ち", sending: "送信結果を確認中", sent: "送信済み", rejected: "受付不可" };
            item.append(facts([
              ["曲名", entry.metadata.title],
              ["artist", entry.metadata.artist],
              ["提案", `${labels[entry.payload.application_type]}：${entry.payload.proposed_level}`],
              ["状態", states[entry.status]],
              ["コメント", entry.payload.comment]
            ]));
            if (entry.errorCode && entry.status !== "sent") item.append(statusNode(document2, errorMessageFor(entry.errorCode), "error"));
            item.append(statusNode(document2, describeRetry(entry)));
            const remove = element(document2, "button", {
              className: "appamada-close",
              type: "button",
              text: ["sent", "rejected"].includes(entry.status) ? "控えを消す" : "保存を取り消す"
            });
            const completed = ["sent", "rejected"].includes(entry.status);
            remove.disabled = !completed && (entry.attempts > 0 || !outbox.canCancelUnsent);
            if (remove.disabled) remove.title = entry.attempts > 0 ? errorMessageFor("OUTBOX_CANNOT_CANCEL") : errorMessageFor("OUTBOX_CANCEL_UNSAFE");
            remove.addEventListener("click", async () => {
              if (completed && !window2.confirm(`「${entry.metadata.title}」の完了控え1件をこのブラウザから消します。サーバー上の申請を撤回する操作ではありません。よろしいですか？`)) return;
              try {
                await outbox.remove(entry.payload.request_id, { kind: completed ? "receipt" : "cancel" });
                await updateList();
              } catch (error) {
                status.replaceChildren(statusNode(document2, errorMessageFor(error.code), "error"));
              }
            });
            item.append(remove);
            items.append(item);
          }
        } catch (error) {
          status.replaceChildren(statusNode(document2, errorMessageFor(error.code), "error"));
        }
      }
      retry.addEventListener("click", async () => {
        retry.disabled = true;
        status.replaceChildren(statusNode(document2, "保存した提案を確認・送信しています。"));
        try {
          await outbox.flush({ manual: true });
          status.replaceChildren(statusNode(document2, loadSong ? "送信状況を確認してください。送信待ちの場合は、時間を置いてもう一度お試しください。" : "送信状況を確認してください。通信不調や投稿間隔の制限がある場合は、時間を置いて再送します。"));
        } catch (error) {
          status.replaceChildren(statusNode(document2, errorMessageFor(error.code), "error"));
        }
        retry.disabled = false;
        await updateList();
      });
      refresh.addEventListener("click", () => void updateList());
      backup.addEventListener("click", async () => {
        try {
          const data = await outbox.exportData();
          const link = element(document2, "a", { text: "保存した提案の控えをダウンロード" });
          link.href = `data:application/json;charset=utf-8,${encodeURIComponent(data)}`;
          link.download = "appamada-saved-proposals.json";
          status.replaceChildren(link);
        } catch (error) {
          status.replaceChildren(statusNode(document2, errorMessageFor(error.code), "error"));
        }
      });
      shell.savedRefresh = updateList;
      await updateList();
    }
    const unsubscribe = outbox?.subscribe(() => {
      if (activeModal?.savedRefresh) void activeModal.savedRefresh();
    });
    function showMenu(event, linkedSong) {
      if (event.shiftKey) {
        closeMenu();
        return;
      }
      event.preventDefault();
      closeMenu();
      const menu = element(document2, "div", { className: "appamada-menu" });
      menu.setAttribute("role", "menu");
      menu.append(element(document2, "div", { className: "appamada-menu-title", text: "卍 不放逸" }));
      for (const [label, type] of [
        ["難易度変更申請", "change"],
        ["新規譜面申請", "new"],
        ["削除申請(難易度が卍0未満)", "delete"]
      ]) {
        const button = element(document2, "button", { text: label, type: "button" });
        button.dataset.action = type;
        button.setAttribute("role", "menuitem");
        button.addEventListener("click", () => void openWorkflow(type, linkedSong));
        menu.append(button);
      }
      if (linkedSong) {
        const link = element(document2, "a", { className: "appamada-link", text: "曲ページを新しいタブで開く" });
        link.href = linkedSong.href;
        link.target = "_blank";
        link.rel = "noopener";
        link.setAttribute("role", "menuitem");
        link.addEventListener("click", () => window2.setTimeout(() => {
          if (activeMenu === menu) closeMenu();
        }, 0));
        menu.append(link);
      }
      if (outbox) {
        const saved = element(document2, "button", { text: "保存した提案", type: "button" });
        saved.dataset.action = "saved";
        saved.setAttribute("role", "menuitem");
        saved.addEventListener("click", () => void showSaved());
        menu.append(saved);
      }
      document2.body.append(menu);
      const rect = menu.getBoundingClientRect();
      const left = Math.max(8, Math.min(event.clientX, window2.innerWidth - rect.width - 8));
      const top = Math.max(8, Math.min(event.clientY, window2.innerHeight - rect.height - 8));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      activeMenu = menu;
      menu.querySelector("button")?.focus();
    }
    function onDocumentClick(event) {
      if (activeMenu && !activeMenu.contains(event.target)) closeMenu();
    }
    function onKeyDown(event) {
      if (event.key === "Escape") {
        closeMenu();
        closeModal();
      }
    }
    function onSongContextMenu(event) {
      if (canOpenSongMenu()) showMenu(event);
    }
    titleElement?.addEventListener("contextmenu", onSongContextMenu);
    artistElement?.addEventListener("contextmenu", onSongContextMenu);
    document2.addEventListener("click", onDocumentClick);
    document2.addEventListener("keydown", onKeyDown);
    window2.addEventListener("scroll", closeMenu, true);
    window2.addEventListener("resize", closeMenu);
    return Object.freeze({
      closeMenu,
      closeModal,
      markLookupUnavailable,
      showMenu,
      destroy() {
        closeMenu();
        closeModal();
        unsubscribe?.();
        titleElement?.removeEventListener("contextmenu", onSongContextMenu);
        artistElement?.removeEventListener("contextmenu", onSongContextMenu);
        document2.removeEventListener("click", onDocumentClick);
        document2.removeEventListener("keydown", onKeyDown);
        window2.removeEventListener("scroll", closeMenu, true);
        window2.removeEventListener("resize", closeMenu);
      }
    });
  }

  // src/player-links.js
  var LINK_PAGE_PATHS = /* @__PURE__ */ new Set([
    "/new/player",
    "/new/player/history",
    "/new/songs",
    "/new/player/records",
    "/new/player/likes",
    "/new/player/lamps",
    "/new/player/today",
    "/new/table",
    "/new/tables",
    "/new/ranking",
    "/new/uploader"
  ]);
  var BMSIR_ORIGINS = /* @__PURE__ */ new Set(["https://bms-ir.org", "https://www.bms-ir.org"]);
  var SONG_CACHE_TTL_MS = 6e4;
  var SONG_CACHE_LIMIT = 32;
  function isPlayerLinkPage(pageUrl) {
    try {
      const page = new URL(pageUrl);
      return BMSIR_ORIGINS.has(page.origin) && !page.username && !page.password && LINK_PAGE_PATHS.has(page.pathname);
    } catch {
      return false;
    }
  }
  function linkedSongUrl(anchor, pageUrl) {
    if (!anchor?.hasAttribute("href") || anchor.hasAttribute("download") || !isPlayerLinkPage(pageUrl)) {
      return null;
    }
    let url;
    try {
      url = new URL(anchor.getAttribute("href"), pageUrl);
    } catch {
      return null;
    }
    if (!BMSIR_ORIGINS.has(url.origin)) return null;
    const target = parseBmsirSongUrl(url);
    if (!target.ok) return null;
    return { md5: target.md5, href: url.href, lookupUrl: new URL(`/new/song?songmd5=${target.md5}&view=new`, pageUrl).href };
  }
  function resolveLinkTarget(target, pageUrl) {
    const anchor = target?.closest?.("a[href]");
    if (!anchor || anchor.closest("#user, nav, form, .appamada-menu, .appamada-overlay")) return null;
    const link = linkedSongUrl(anchor, pageUrl);
    if (!link) return null;
    return { ...link, preview: rowPreview(anchor, link.md5, pageUrl) };
  }
  function rowPreview(anchor, md5, pageUrl) {
    const title = normalizeText(anchor.textContent) || normalizeText(anchor.title);
    const row = anchor.closest("tr");
    const result = { title, artist: "", tags: [], level: null };
    if (!row) return result;
    const inRow = (node) => node.closest("tr") === row && !node.closest('[hidden], [aria-hidden="true"]');
    for (const other of row.querySelectorAll("a[href]")) {
      if (other === anchor || !inRow(other)) continue;
      const song = linkedSongUrl(other, pageUrl);
      if (song && song.md5 !== md5) return result;
    }
    const artist = [...row.querySelectorAll(".score-artist")].find(inRow);
    result.artist = normalizeText(artist?.textContent);
    const candidates = /* @__PURE__ */ new Set();
    for (const tag of row.querySelectorAll(".tag")) {
      if (!inRow(tag)) continue;
      const text = normalizeText(tag.textContent);
      if (text && !result.tags.includes(text)) result.tags.push(text);
      if (!tag.matches("a[href]")) continue;
      let url;
      try {
        url = new URL(tag.getAttribute("href"), pageUrl);
      } catch {
        continue;
      }
      if (!BMSIR_ORIGINS.has(url.origin) || url.username || url.password || !["/new/player/lamps", "/new/table"].includes(url.pathname)) continue;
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
  function createLinkedSongLoader(window2, { now = () => window2.performance.now() } = {}) {
    const cache = /* @__PURE__ */ new Map();
    return async (url, signal) => {
      const page = window2.location.href;
      const target = parseBmsirSongUrl(url);
      if (signal.aborted || !isPlayerLinkPage(page) || !target.ok || new URL(url).origin !== window2.location.origin) {
        return unavailable();
      }
      const canonical = new URL(`/new/song?songmd5=${target.md5}&view=new`, page).href;
      const cached = cache.get(canonical);
      if (cached?.expiresAt > now()) return cached.result;
      cache.delete(canonical);
      const result = await fetchLinkedSong(window2, canonical, signal);
      if (signal.aborted) return unavailable();
      if (result.ok) {
        const verified = Object.freeze({ ok: true, song: Object.freeze(result.song) });
        cache.set(canonical, { expiresAt: now() + SONG_CACHE_TTL_MS, result: verified });
        if (cache.size > SONG_CACHE_LIMIT) cache.delete(cache.keys().next().value);
        return verified;
      }
      return result;
    };
  }
  async function fetchLinkedSong(window2, url, signal) {
    const request = new window2.AbortController();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timeout = window2.setTimeout(abort, 8e3);
    try {
      const response = await window2.fetch(url, {
        method: "GET",
        mode: "same-origin",
        credentials: "same-origin",
        redirect: "error",
        signal: request.signal
      });
      if (request.signal.aborted || !response.ok || !/^text\/html(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
        return unavailable();
      }
      const html = await response.text();
      if (request.signal.aborted) return unavailable();
      const template = window2.document.createElement("template");
      template.innerHTML = html;
      return parseSong(template.content, url);
    } catch {
      return unavailable();
    } finally {
      window2.clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
    }
  }

  // src/link-settings.js
  var SETTINGS_KEY = "appamada.context-menu-settings.v1";
  var LEGACY_LINK_KEY = "appamada.player-link-settings.v1";
  var LEGACY_SONG_KEY = "appamada.song-page-settings.v1";
  var STYLE2 = `
.appamada-link-settings,.appamada-link-settings-launcher{position:fixed;right:12px;top:min(180px,32vh);z-index:11990;box-sizing:border-box;color:#222;background:#fff;border:1px solid #777;font:13px/1.4 system-ui,"Segoe UI",sans-serif;color-scheme:light}
.appamada-link-settings{width:min(240px,calc(100vw - 16px));box-shadow:0 3px 14px #0005}
.appamada-link-settings[hidden],.appamada-link-settings-launcher[hidden]{display:none!important}
.appamada-link-settings-bar{display:flex;justify-content:space-between;align-items:center;min-height:32px;background:#eef0f2;border-bottom:1px solid #ccc;cursor:move;touch-action:none;user-select:none}
.appamada-link-settings-title{padding:4px 8px;font-weight:600}
.appamada-link-settings .appamada-link-settings-hide{align-self:stretch;width:36px;min-height:32px;padding:0;border:0;background:transparent;color:#222;font:20px system-ui;cursor:pointer}
.appamada-link-settings .appamada-link-settings-hide:hover{background:#a51d2d;color:#fff}
.appamada-link-settings-launcher{padding:5px 9px;cursor:pointer}
.appamada-link-settings-body{padding:9px;overflow:auto;max-height:calc(100dvh - 58px)}
.appamada-link-settings-row{display:flex;align-items:center}
.appamada-link-settings-body label{display:flex;align-items:center;gap:6px;cursor:pointer}
.appamada-link-settings-body input{appearance:auto;margin:0;accent-color:#244f91}
.appamada-link-settings .appamada-link-settings-question{all:unset;display:inline-block;flex:none;padding:0 4px;font:600 11px/18px system-ui,sans-serif;color:#185ab6;cursor:pointer}
.appamada-link-settings-question:is(:hover,[aria-expanded="true"]){text-decoration:underline}
.appamada-link-settings-question:focus-visible{outline:2px solid #185ab6}
.appamada-link-settings-explanation{position:absolute;left:-1px;right:-1px;box-sizing:border-box;padding:7px 9px;overflow:auto;font:12px/1.55 system-ui,sans-serif;color:#222;background:#fff;border:1px solid #aaa;box-shadow:0 2px 6px #0002}
.appamada-link-settings-explanation[hidden]{display:none!important}
.appamada-link-settings-help{margin:6px 0 0;color:#444}
`;
  function make(document2, tag, className, text) {
    const element2 = document2.createElement(tag);
    element2.className = `appamada-link-settings${className ? `-${className}` : ""}`;
    if (text) element2.textContent = text;
    return element2;
  }
  function readPosition(value) {
    return Number.isFinite(value?.x) && Number.isFinite(value?.y) ? { x: value.x, y: value.y } : null;
  }
  function readState(stored) {
    return {
      // 0.4.14's shared toggle applied to both pages. Use it for both until split.
      songEnabled: typeof stored?.songEnabled === "boolean" ? stored.songEnabled : stored?.enabled === true,
      linksEnabled: typeof stored?.linksEnabled === "boolean" ? stored.linksEnabled : stored?.enabled === true,
      hidden: stored?.hidden === true,
      position: readPosition(stored?.position)
    };
  }
  async function readSettings(storage) {
    const stored = await storage?.get(SETTINGS_KEY);
    if (!storage || stored !== void 0) return readState(stored);
    const [links, song] = await Promise.all([storage.get(LEGACY_LINK_KEY), storage.get(LEGACY_SONG_KEY)]);
    return {
      songEnabled: song?.enabled === true,
      linksEnabled: links?.enabled === true,
      hidden: (links?.hidden ?? song?.hidden) === true,
      position: readPosition(links?.position) ?? readPosition(song?.position)
    };
  }
  async function installLinkSettings({ document: document2, window: window2, storage, addStyle, onDisable }) {
    let state;
    let savingFailed = false;
    try {
      state = await readSettings(storage);
    } catch {
      state = readState();
      savingFailed = true;
    }
    const panel = make(document2, "section");
    panel.setAttribute("aria-label", "不放逸 右クリック設定");
    const bar = make(document2, "div", "bar");
    const title = make(document2, "span", "title", "不放逸 右クリック設定");
    const hide = make(document2, "button", "hide", "×");
    hide.type = "button";
    hide.setAttribute("aria-label", "設定を非表示");
    const body = make(document2, "div", "body");
    const checkboxes = /* @__PURE__ */ new Map();
    const explanation = make(document2, "div", "explanation");
    explanation.id = "appamada-link-settings-explanation";
    explanation.setAttribute("role", "status");
    explanation.hidden = true;
    let activeQuestion;
    function closeExplanation() {
      activeQuestion?.setAttribute("aria-expanded", "false");
      activeQuestion = void 0;
      explanation.hidden = true;
    }
    function positionExplanation() {
      const { top, bottom } = panel.getBoundingClientRect();
      const below = window2.innerHeight - bottom;
      const above = below < 90 && top > below;
      explanation.style.top = above ? "auto" : "calc(100% + 4px)";
      explanation.style.bottom = above ? "calc(100% + 4px)" : "auto";
      explanation.style.maxHeight = Math.max(0, (above ? top : below) - 8) + "px";
    }
    for (const [key, text, description] of [
      ["songEnabled", "譜面個別ページで申請", "譜面ページで曲名かアーティスト名を右クリックすると、不放逸の申請メニューが開きます。"],
      ["linksEnabled", "譜面リンク一覧で申請", "プレイ履歴などの曲名リンクを右クリックすると、譜面ページを開かずに申請できます。"]
    ]) {
      const row = make(document2, "div", "row");
      const label = document2.createElement("label");
      const checkbox = document2.createElement("input");
      checkbox.type = "checkbox";
      checkbox.name = key;
      label.append(checkbox, text);
      const question = make(document2, "button", "question", "[?]");
      question.type = "button";
      question.setAttribute("aria-label", text + "の説明");
      question.setAttribute("aria-controls", explanation.id);
      question.setAttribute("aria-expanded", "false");
      question.addEventListener("click", () => {
        const wasOpen = activeQuestion === question;
        closeExplanation();
        if (wasOpen) return;
        activeQuestion = question;
        question.setAttribute("aria-expanded", "true");
        explanation.textContent = description;
        positionExplanation();
        explanation.hidden = false;
      });
      row.append(label, question);
      body.append(row);
      checkboxes.set(key, checkbox);
    }
    const help = make(document2, "p", "help", "Shift＋右クリックで通常メニュー");
    const notice = make(document2, "p", "help");
    notice.setAttribute("role", "status");
    function warn() {
      notice.textContent = "設定はこのページでのみ保持されます。";
    }
    if (!storage || savingFailed) warn();
    body.append(help, notice);
    bar.append(title, hide);
    panel.append(bar, body, explanation);
    document2.addEventListener("pointerdown", (event) => {
      if (activeQuestion && !panel.contains(event.target)) closeExplanation();
    }, true);
    panel.addEventListener("focusout", (event) => {
      if (activeQuestion && event.relatedTarget && !panel.contains(event.relatedTarget)) closeExplanation();
    });
    const launcher = make(document2, "button", "launcher", "不放逸");
    launcher.type = "button";
    if (typeof addStyle === "function") addStyle(STYLE2);
    else {
      const style = document2.createElement("style");
      style.textContent = STYLE2;
      document2.head.append(style);
    }
    document2.body.append(panel, launcher);
    let pending = Promise.resolve();
    let revision = 0;
    let dirty = {};
    function save(changes) {
      revision++;
      if (!storage) return;
      const snapshot = { ...dirty, ...changes };
      dirty = snapshot;
      pending = pending.then(async () => {
        const latest = await readSettings(storage);
        await storage.set(SETTINGS_KEY, { ...latest, ...snapshot });
        if (dirty === snapshot) dirty = {};
      }).catch(warn);
    }
    function place(node, position) {
      if (!position) return null;
      const rect = node.getBoundingClientRect();
      const x = Math.max(4, Math.min(position.x, window2.innerWidth - rect.width - 4));
      const y = Math.max(4, Math.min(position.y, window2.innerHeight - rect.height - 4));
      Object.assign(node.style, { left: `${x}px`, top: `${y}px`, right: "auto" });
      return { x, y };
    }
    function render() {
      panel.hidden = state.hidden;
      launcher.hidden = !state.hidden;
      for (const [key, checkbox] of checkboxes) checkbox.checked = state[key];
      launcher.setAttribute("aria-label", "不放逸の右クリック設定を表示");
      place(state.hidden ? launcher : panel, state.position);
      if (state.hidden) closeExplanation();
      else if (activeQuestion) positionExplanation();
    }
    let drag;
    function finishDrag() {
      if (!drag) return;
      const current = drag;
      drag = null;
      if (bar.hasPointerCapture?.(current.id)) bar.releasePointerCapture(current.id);
      if (current.moved) save({ position: state.position });
    }
    bar.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag || event.target.closest?.("button")) return;
      closeExplanation();
      const rect = panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top, moved: false };
      bar.setPointerCapture?.(event.pointerId);
    });
    window2.addEventListener("pointermove", (event) => {
      if (drag?.id !== event.pointerId) return;
      state.position = place(panel, { x: event.clientX - drag.x, y: event.clientY - drag.y });
      drag.moved = true;
    });
    const finishPointer = (event) => {
      if (drag?.id === event.pointerId) finishDrag();
    };
    window2.addEventListener("pointerup", finishPointer);
    window2.addEventListener("pointercancel", finishPointer);
    bar.addEventListener("lostpointercapture", finishPointer);
    window2.addEventListener("blur", finishDrag);
    window2.addEventListener("resize", render);
    async function refreshSettings() {
      if (!storage) return;
      const current = revision;
      try {
        await pending;
        const latest = await readSettings(storage);
        if (current !== revision || drag || Object.keys(dirty).length) return;
        for (const key of checkboxes.keys()) {
          if (state[key] && !latest[key]) onDisable(key);
        }
        state = latest;
        render();
      } catch {
        warn();
      }
    }
    window2.addEventListener("focus", refreshSettings);
    window2.addEventListener("pageshow", (event) => {
      if (event.persisted) void refreshSettings();
    });
    function setHidden(hidden) {
      finishDrag();
      state.hidden = hidden;
      render();
      (hidden ? launcher : checkboxes.get("songEnabled")).focus();
      save({ hidden });
    }
    hide.addEventListener("click", () => setHidden(true));
    launcher.addEventListener("click", () => setHidden(false));
    panel.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (activeQuestion) {
        activeQuestion.focus();
        closeExplanation();
        return;
      }
      setHidden(true);
    });
    for (const [key, checkbox] of checkboxes) {
      checkbox.addEventListener("change", () => {
        closeExplanation();
        state[key] = checkbox.checked;
        if (!state[key]) onDisable(key);
        render();
        save({ [key]: state[key] });
      });
    }
    render();
    return Object.freeze({ isEnabled: (key) => checkboxes.has(key) && state[key] });
  }

  // src/submission-main.js
  var CLIENT_VERSION = "0.4.18";
  var DEBUG = false;
  var logger = createLogger({ debug: DEBUG });
  var playerLinkPage = isPlayerLinkPage(location.href);
  var songPage = location.pathname === "/new/song";
  if (playerLinkPage || songPage) initialize();
  function initialize() {
    const parseResult = playerLinkPage ? parseLoggedInUser(document, location.href) : parseBmsirPage(document, location.href);
    if (!parseResult.ok) {
      if (playerLinkPage) return;
      showSubmissionUnavailable(document, location.href, parseResult.error);
      logger.warn("PARSE_FAILED", {
        code: parseResult.error,
        ...collectDomDiagnostics(document, location.href)
      });
    } else {
      try {
        const apiClient = createApiClient({
          apiUrl: "https://appamada-submission-gateway.monsta3228gsl.workers.dev/api",
          gmRequest: GM_xmlhttpRequest
        });
        const storage = createGmStorage({
          modern: typeof GM === "object" ? GM : void 0,
          legacy: {
            get: typeof GM_getValue === "function" ? GM_getValue : void 0,
            set: typeof GM_setValue === "function" ? GM_setValue : void 0,
            remove: typeof GM_deleteValue === "function" ? GM_deleteValue : void 0,
            keys: typeof GM_listValues === "function" ? GM_listValues : void 0
          }
        });
        const outbox = storage ? createOutbox({
          storage,
          apiClient,
          playerId: parseResult.user.playerId,
          locks: window.navigator.locks
        }) : void 0;
        const addStyle = typeof GM_addStyle === "function" ? GM_addStyle : void 0;
        let localSettings;
        const ui = installSubmissionUi({
          document,
          window,
          parsedPage: parseResult,
          apiClient,
          outbox,
          clientVersion: CLIENT_VERSION,
          addStyle,
          logger,
          loadSong: playerLinkPage ? createLinkedSongLoader(window) : void 0,
          canOpenSongMenu: () => localSettings?.isEnabled("songEnabled") === true
        });
        const settingsReady = installLinkSettings({
          document,
          window,
          storage,
          addStyle,
          onDisable: (key) => {
            if (key === (playerLinkPage ? "linksEnabled" : "songEnabled")) ui.closeMenu();
          }
        }).then((settings) => {
          localSettings = settings;
        }).catch(() => {
          logger.warn("LINK_SETTINGS_INIT_FAILED");
        });
        if (playerLinkPage) {
          document.addEventListener("contextmenu", (event) => {
            if (event.defaultPrevented || !localSettings?.isEnabled("linksEnabled")) return;
            const target = resolveLinkTarget(event.target, location.href);
            if (target) ui.showMenu(event, target);
            else ui.closeMenu();
          });
          return;
        }
        if (outbox) startOutboxSync({
          outbox,
          window,
          onError: (error) => logger.debug("OUTBOX_SYNC_FAILED", error?.code ?? "INTERNAL_ERROR")
        });
        void settingsReady.then(async () => {
          if (!localSettings?.isEnabled("songEnabled")) return;
          try {
            await apiClient.lookup(parseResult.song.md5);
          } catch (error) {
            logger.debug("LOOKUP_PREFETCH_FAILED", error?.code ?? "INTERNAL_ERROR");
            ui.markLookupUnavailable(error?.code);
          }
        });
      } catch (error) {
        logger.warn("SUBMISSION_INIT_FAILED", error?.code ?? "INTERNAL_ERROR");
        showSubmissionUnavailable(document, location.href, error?.code ?? "INTERNAL_ERROR");
      }
    }
  }
})();
