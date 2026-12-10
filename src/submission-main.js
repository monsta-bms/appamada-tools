import { createApiClient } from "./api-client.js";
import { collectDomDiagnostics, parseBmsirPage, parseLoggedInUser } from "./bmsir-parser.js";
import { createLogger } from "./logger.js";
import { installSubmissionUi, showSubmissionUnavailable } from "./ui.js";
import { createGmStorage, createOutbox, startOutboxSync } from "./outbox.js";
import { createLinkedSongLoader, isPlayerLinkPage, resolveLinkTarget } from "./player-links.js";
import { installLinkSettings } from "./link-settings.js";

const CLIENT_VERSION = __APPAMADA_CLIENT_VERSION__;
const DEBUG = false;
const logger = createLogger({ debug: DEBUG });
const playerLinkPage = isPlayerLinkPage(location.href);
const songPage = location.pathname === "/new/song";
if (playerLinkPage || songPage) initialize();

function initialize() {
  const parseResult = playerLinkPage ? parseLoggedInUser(document, location.href) : parseBmsirPage(document, location.href);
  if (!parseResult.ok) {
    if (playerLinkPage) return; // Leave logged-out and unrecognized player pages untouched.
    showSubmissionUnavailable(document, location.href, parseResult.error);
    logger.warn("PARSE_FAILED", {
      code: parseResult.error,
      ...collectDomDiagnostics(document, location.href),
    });
  } else {
    try {
      const apiClient = createApiClient({
        apiUrl: __APPAMADA_API_URL__,
        gmRequest: GM_xmlhttpRequest,
      });
      const storage = createGmStorage({
        modern: typeof GM === "object" ? GM : undefined,
        legacy: {
          get: typeof GM_getValue === "function" ? GM_getValue : undefined,
          set: typeof GM_setValue === "function" ? GM_setValue : undefined,
          remove: typeof GM_deleteValue === "function" ? GM_deleteValue : undefined,
          keys: typeof GM_listValues === "function" ? GM_listValues : undefined,
        },
      });
      const outbox = storage ? createOutbox({ storage, apiClient,
        playerId: parseResult.user.playerId, locks: window.navigator.locks }) : undefined;
      const addStyle = typeof GM_addStyle === "function" ? GM_addStyle : undefined;
      let localSettings;
      let settingsUnavailable = false;
      const ui = installSubmissionUi({
        document,
        window,
        parsedPage: parseResult,
        apiClient,
        outbox,
        clientVersion: CLIENT_VERSION,
        addStyle,
        logger,
        loadSong: playerLinkPage ? createLinkedSongLoader(window) : undefined,
        canOpenSongMenu: () => localSettings?.isEnabled() ?? settingsUnavailable,
      });
      const settingsReady = installLinkSettings({ document, window, storage, addStyle,
        onDisable: ui.closeMenu, songPage: !playerLinkPage })
        .then((settings) => { localSettings = settings; })
        .catch(() => {
          // A broken settings panel must not disable the original song workflow.
          settingsUnavailable = true;
          logger.warn("LINK_SETTINGS_INIT_FAILED");
        });
      if (playerLinkPage) {
        document.addEventListener("contextmenu", (event) => {
          if (event.defaultPrevented || !localSettings?.isEnabled()) return;
          const target = resolveLinkTarget(event.target, location.href);
          if (target) ui.showMenu(event, target);
          else ui.closeMenu();
        });
        // Merely opening a history or profile page must not look up or send anything.
        return;
      }
      if (outbox) startOutboxSync({ outbox, window,
        onError: (error) => logger.debug("OUTBOX_SYNC_FAILED", error?.code ?? "INTERNAL_ERROR") });
      // Apps Scriptの起動・redirect待ちをユーザー操作より先に済ませる。
      // openWorkflow側の同一MD5 lookupはin-flight共有またはcache hitになる。
      void settingsReady.then(async () => {
        if (!(localSettings?.isEnabled() ?? settingsUnavailable)) return;
        try { await apiClient.lookup(parseResult.song.md5); }
        catch (error) {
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
