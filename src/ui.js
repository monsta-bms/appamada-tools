import { ApiClientError, matchesRequestId } from "./api-client.js";
import { codePointLength, resolveSongElements } from "./bmsir-parser.js";
import { OFFLINE_NOTICE, isCommunicationError } from "./outbox.js";
import {
  SPECIAL_LEVELS,
  STEP_LEVELS,
  getEasierLevel,
  getHarderLevel,
  isAllowedLevel,
} from "./levels.js";

const ERROR_MESSAGES = Object.freeze({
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
  OUTBOX_BUSY: "保存した提案を送信中です。少し待ってください。",
});

const STYLE = `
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

function element(document, tagName, options = {}) {
  const node = document.createElement(tagName);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  if (options.type) node.type = options.type;
  return node;
}

function addFact(document, list, label, value) {
  const field = element(document, "dd", { text: value });
  list.append(element(document, "dt", { text: label }), field);
  return field;
}

export function createRequestId(cryptoObject) {
  if (typeof cryptoObject?.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  if (typeof cryptoObject?.getRandomValues !== "function") {
    throw new Error("Secure UUID generation is unavailable");
  }
  const bytes = cryptoObject.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function errorMessageFor(code) {
  return Object.hasOwn(ERROR_MESSAGES, code) ? ERROR_MESSAGES[code]
    : "申請を処理できませんでした。時間を置いて再度お試しください。";
}

export function retryDescription(entry, now = Date.now(), autoSync = true) {
  if (entry.status === "sent") return "申請を受け付けました。難易度表への反映・承認完了を示すものではありません。";
  if (entry.status === "rejected") return "受付不可の控えです。自動で再送しません。控えの削除は申請の撤回ではありません。";
  if (entry.status === "review" || entry.blocked) return "確認が必要なため自動送信しません。原本の控えを保存して確認してください。";
  if (entry.manualOnly) return "自動再送は保留しています。設定や対応版を確認後、「送信待ちを再送」で再開できます。元の申請内容・識別子は変更しません。";
  const time = new Date(entry.nextAttemptAt);
  const hasWait = entry.nextAttemptAt > now && Number.isFinite(time.getTime());
  const next = autoSync
    ? (hasWait ? `次の自動再送は${time.toLocaleString("ja-JP")}以降です。` : "このページを開いている間、順番に自動再送します。")
    : `${hasWait ? `再送可能になるのは${time.toLocaleString("ja-JP")}以降です。` : ""}曲ページを開くか「保存した提案」から再送してください。`;
  if (entry.status === "sending") return `受付結果がまだ確定していません。取り消さず、同じ識別子で確認し直します。${next}`;
  return `${entry.errorCode === "RATE_LIMITED" ? "投稿間隔の制限が終わるのを待っています。" : ""}${next}`;
}

export function showSubmissionUnavailable(document, pageUrl, code) {
  let url;
  try { url = new URL(pageUrl); } catch { return; }
  if (url.protocol !== "https:" || !["bms-ir.org", "www.bms-ir.org"].includes(url.hostname) || url.pathname !== "/new/song") return;
  const messages = {
    NOT_LOGGED_IN: "不放逸の申請は、BMS-IRへログインすると利用できます。",
    USER_DOM_INVALID: "ログイン情報の構造を確認できないため、不放逸の申請を開始できません。",
    SONG_DOM_INVALID: "譜面ページの構造を確認できないため、不放逸の申請を開始できません。",
    MD5_MISMATCH: "譜面の識別情報が一致しないため、不放逸の申請を開始できません。",
    MD5_INVALID: "URLの譜面識別情報を確認できないため、不放逸の申請を開始できません。",
  };
  let notice = document.querySelector("[data-appamada-unavailable]");
  if (!notice) {
    notice = element(document, "p");
    notice.dataset.appamadaUnavailable = "true";
    notice.setAttribute("role", "status");
    notice.style.cssText = "padding:8px;border:1px solid #888;background:#fff;color:#222;font:14px system-ui;";
    document.body.append(notice);
  }
  notice.textContent = Object.hasOwn(messages, code) ? messages[code] : `不放逸の申請を開始できません。${errorMessageFor(code)}`;
}

export function installSubmissionUi({
  document,
  window,
  parsedPage,
  apiClient,
  outbox,
  clientVersion = "0.0.0",
  cryptoObject = window.crypto,
  addStyle,
  logger,
  loadSong,
  canOpenSongMenu = () => true,
}) {
  const resolvedSongElements = loadSong ? null : resolveSongElements(document);
  if (resolvedSongElements && !resolvedSongElements.ok) {
    const error = new Error("Parsed song elements are no longer available");
    error.code = resolvedSongElements.error;
    throw error;
  }
  const { titleElement, artistElement } = resolvedSongElements ?? {};

  if (typeof addStyle === "function") {
    addStyle(STYLE);
  } else if (!document.querySelector("style[data-appamada-style]")) {
    const style = element(document, "style");
    style.dataset.appamadaStyle = "true";
    style.textContent = STYLE;
    document.head.append(style);
  }

  let activeMenu = null;
  let activeModal = null;
  // Cover the interval before a verified proposal reaches the durable outbox,
  // including a modal closed and reopened on the same page.
  const inFlight = new Set();
  const toasts = element(document, "div", { className: "appamada-toasts" });
  let lookupUnavailableUntil = 0;
  const describeRetry = (entry) => retryDescription(entry, Date.now(), !loadSong);

  function markLookupUnavailable(code) {
    if (isCommunicationError(code)) lookupUnavailableUntil = Date.now() + 30_000;
  }

  function offlineInfo(container) {
    container.append(statusNode(document, OFFLINE_NOTICE), statusNode(document,
      outbox ? (loadSong ? "提案はこのブラウザに保存されます。再送するには、曲ページを開くか「保存した提案」をご利用ください。"
        : "提案はこのブラウザに保存され、通信が回復したら順番に送信されます。")
        : errorMessageFor("OUTBOX_STORAGE_UNAVAILABLE"), outbox ? "info" : "error"));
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
    const overlay = element(document, "div", { className: "appamada-overlay" });
    const modal = element(document, "section", { className: "appamada-modal" });
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    const header = element(document, "header", { className: "appamada-modal-header" });
    const heading = element(document, "h2", { text: title });
    const close = element(document, "button", {
      className: "appamada-close",
      text: "閉じる",
      type: "button",
    });
    close.addEventListener("click", closeModal);
    header.append(heading, close);
    const content = element(document, "div");
    modal.append(header, content);
    overlay.append(modal);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeModal();
    });
    document.body.append(overlay);
    activeModal = { overlay, modal, content };
    close.focus();
    return activeModal;
  }

  function statusNode(document, message, kind = "info") {
    const status = element(document, "p", {
      className: `appamada-status${kind === "error" ? " appamada-status-error" : ""}${kind === "success" ? " appamada-status-success" : ""}`,
      text: message,
    });
    status.setAttribute("role", kind === "error" ? "alert" : "status");
    return status;
  }

  function facts(values) {
    const list = element(document, "dl", { className: "appamada-facts" });
    for (const [label, value] of values) addFact(document, list, label, String(value));
    return list;
  }

  function commentField(onChange) {
    const wrapper = element(document, "label", { className: "appamada-comment" });
    wrapper.append(element(document, "span", { text: "コメント（任意）" }));
    const textarea = element(document, "textarea");
    const count = element(document, "span", { className: "appamada-count", text: "0 / 500" });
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
    const button = element(document, "button", { text: level, type: "button" });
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
      client_version: clientVersion,
    };
  }

  async function runSubmit({ song, payload, button, updateDisabled, statusContainer, offline = false }) {
    if (button.dataset.submitting === "true") return;
    button.dataset.submitting = "true";
    button.textContent = offline ? "保存中…" : "送信中…";
    updateDisabled();
    statusContainer.replaceChildren(statusNode(document, offline ? "提案をブラウザに保存しています。" : "申請を送信しています。"));
    function refused(code) {
      statusContainer.replaceChildren(statusNode(document, errorMessageFor(code), "error"));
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
        const result = offline ? entry : await outbox.send(entry.payload.request_id);
        if (result.status === "sent") {
          statusContainer.replaceChildren(statusNode(document, "申請を送信しました。", "success"));
          button.textContent = "送信済み";
        } else if (["rejected", "review"].includes(result.status)) {
          return refused(result.errorCode);
        } else {
          markLookupUnavailable(result.errorCode);
          const reason = result.errorCode && !isCommunicationError(result.errorCode)
            ? `${errorMessageFor(result.errorCode)} ` : "";
          statusContainer.replaceChildren(statusNode(document,
            `${isCommunicationError(result.errorCode) ? `${OFFLINE_NOTICE}。 ` : ""}${reason}提案をブラウザに保存しました。まだ送信完了していません。${describeRetry(result)}右クリックの「保存した提案」から確認できます。`));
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
        const message = result.deduplicated
          ? "この申請はすでに送信済みです。"
          : "申請を送信しました。";
        statusContainer.replaceChildren(statusNode(document, message, "success"));
        button.textContent = "送信済み";
        button.dataset.completed = "true";
        return;
      }
      logger?.debug?.("SUBMIT_FAILED", result.error.code);
      return refused(result.error.code);
    } catch (error) {
      const code = error?.code ?? "INTERNAL_ERROR";
      logger?.debug?.("SUBMIT_FAILED", code);
      return refused(code);
    }
  }

  // The listing is display-only. Only a verified song may enter the outbox.
  // Registration is also checked by the server on every POST.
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
    const info = element(document, "div", { className: "appamada-form-status" });
    const list = element(document, "dl", { className: "appamada-facts" });
    const title = addFact(document, list, "曲名", preview?.title || song?.title || "確認中…");
    const artist = addFact(document, list, "artist", preview?.artist || song?.artist || "確認中…");
    title.className = artist.className = "appamada-meta";
    title.title = title.textContent;
    artist.title = artist.textContent;
    if (isNew) addFact(document, list, "md5", link?.md5 ?? parsedPage.song.md5);
    addFact(document, list, "投稿者", parsedPage.user.name);
    const level = isNew ? null : addFact(document, list, "現在難易度",
      tentative === null ? "確認中…" : "卍" + tentative + "（仮・確認中）");
    if (level) level.className = "appamada-meta";
    if (preview?.tags.length) {
      const tags = addFact(document, list, "難易度表", "");
      tags.className = "appamada-tags";
      for (const text of preview.tags) tags.append(element(document, "span", { text }));
    }
    info.append(statusNode(document, "登録状況を確認中です。先に送信できます。"));
    shell.content.append(list);

    const buttons = [];
    let harder, easier, selected;
    function grid(levels) {
      const group = element(document, "div", { className: "appamada-level-grid" });
      for (const value of levels) {
        const button = levelButton(value, selectLevel);
        buttons.push(button);
        group.append(button);
      }
      return group;
    }
    const subheading = text => element(document, "p", { className: "appamada-subheading", text });
    if (isChange) {
      const step = element(document, "div", { className: "appamada-step" });
      harder = element(document, "button", { text: "難しく ↑", type: "button" });
      selected = element(document, "span", { className: "appamada-selected" });
      easier = element(document, "button", { text: "易しく ↓", type: "button" });
      harder.addEventListener("click", () => selectLevel(getHarderLevel(selectedLevel)));
      easier.addEventListener("click", () => selectLevel(getEasierLevel(selectedLevel)));
      step.append(harder, selected, easier);
      shell.content.append(subheading("変更案"), step, subheading("特殊レベル"),
        grid(SPECIAL_LEVELS), subheading("通常レベルを直接選択"), grid(STEP_LEVELS));
    } else if (isNew) {
      shell.content.append(subheading("難易度"));
      for (const [label, levels] of [
        ["通常", STEP_LEVELS.slice(0, 10)], ["10～12", STEP_LEVELS.slice(10, 19)],
        ["高難度", STEP_LEVELS.slice(19)], ["特殊", SPECIAL_LEVELS],
      ]) shell.content.append(subheading(label), grid(levels));
    } else {
      shell.content.append(element(document, "p", {
        className: "appamada-warning",
        text: "卍0未満として不放逸から削除すべき譜面のみ申請してください。",
      }));
    }
    const { textarea: comment, wrapper } = commentField(update);
    const actions = element(document, "div", { className: "appamada-actions" });
    const submit = element(document, "button", {
      className: "appamada-submit" + (type === "delete" ? " appamada-submit-danger" : ""),
      text: "申請を送信", type: "button",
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
      submit.disabled = !allowed || busy || codePointLength(comment.value) > 500 ||
        codePointLength(comment.value.normalize("NFC")) > 500 ||
        (type !== "delete" && (!edited || selectedLevel === null)) ||
        (isChange && selectedLevel === current);
    }

    function tellIfClosed() {
      if (activeModal === shell) return;
      const toast = statusNode(document, heading + "・" + title.textContent + "：" + info.textContent,
        info.querySelector('[role="alert"]') ? "error" : "info");
      toast.classList.add("appamada-toast");
      if (!toasts.isConnected) document.body.append(toasts);
      toasts.append(toast);
      window.setTimeout(() => {
        toast.remove();
        if (!toasts.childElementCount) toasts.remove();
      }, 6000);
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
        info.replaceChildren(statusNode(document, errorMessageFor("SAME_AS_CURRENT"), "error"));
        submit.textContent = "申請を送信";
        update();
        tellIfClosed();
        return;
      }
      let payload;
      try {
        payload = commonPayload(song, type, intent.comment);
      } catch {
        info.replaceChildren(statusNode(document, errorMessageFor("REQUEST_ID_INVALID"), "error"));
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
      void runSubmit({ song, payload, button: submit, updateDisabled: update, statusContainer: info,
        offline: phase === "offline" }).finally(() => {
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
        info.replaceChildren(statusNode(document, "同じ申請を処理中です。"));
        return;
      }
      inFlight.add(key);
      pendingIntent = { key, level: proposed, comment: text };
      if (!song) {
        submit.textContent = "譜面を確認中…";
        info.replaceChildren(statusNode(document, "譜面を確認して送信します。このタブは開いたままにしてください。"));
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
        info.replaceChildren(statusNode(document, "登録状況を確認しました。"));
      }
      sendWhenVerified();
    }
    function finish(registered, offline = false) {
      // Never switch a submitted form to offline mode on a late timeout.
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
        info.append(statusNode(document, "譜面を確認して送信します。このタブは開いたままにしてください。"));
      } else if (tentative !== null && current !== tentative) {
        info.append(statusNode(document, "一覧では卍" + tentative + "ですが、現在は卍" + current + "です。"));
      } else if (link) {
        info.append(statusNode(document, song ? "登録状況を確認しました。" : "譜面を確認中です。先に送信できます。"));
      }
      update();
    }
    function block(message, offerSong = false) {
      if (phase === "blocked" || posted) return;
      phase = "blocked";
      if (pendingIntent) inFlight.delete(pendingIntent.key);
      pendingIntent = null;
      if (level) level.textContent = "確認できません";
      info.replaceChildren(statusNode(document, message, "error"));
      if (offerSong) {
        const open = element(document, "a", { className: "appamada-link", text: "曲ページを新しいタブで開く" });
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
    return { shell, verified, finish, block, waiting: () => Boolean(pendingIntent),
      needsLookup: () => !posted && phase !== "blocked" };
  }

  async function openWorkflow(applicationType, linkedSong) {
    closeMenu();
    const form = applicationForm(applicationType, linkedSong);
    const { shell } = form;
    // Closing cancels a preview, not an explicit click on "submit".
    const relevant = () => activeModal === shell || form.waiting();
    if (linkedSong) {
      const controller = new window.AbortController();
      shell.cancelLoad = () => { if (!form.waiting()) controller.abort(); };
      void loadSong(linkedSong.lookupUrl, controller.signal).catch(() => ({ ok: false })).then(result => {
        if (!relevant() || controller.signal.aborted) return;
        shell.cancelLoad = null;
        if (!result.ok || result.song.md5 !== linkedSong.md5) {
          form.block(result.ok || result.error === "MD5_MISMATCH" ? errorMessageFor("MD5_MISMATCH") :
            "リンク先の譜面情報を確認できませんでした。曲ページを開いて申請してください。", true);
          return;
        }
        form.verified(result.song);
      });
    }
    if (lookupUnavailableUntil > Date.now()) { form.finish(null, true); return; }
    let lookup;
    try {
      lookup = await apiClient.lookup(linkedSong?.md5 ?? parsedPage.song.md5);
    } catch (error) {
      if (!relevant() || !form.needsLookup()) return;
      const code = error instanceof ApiClientError ? error.code : "INTERNAL_ERROR";
      logger?.debug?.("LOOKUP_FAILED", code);
      if (isCommunicationError(code)) {
        markLookupUnavailable(code);
        form.finish(null, true);
      } else form.block(errorMessageFor(code));
      return;
    }
    if (!relevant() || !form.needsLookup()) return;
    lookupUnavailableUntil = 0;
    if (!lookup.ok) {
      logger?.debug?.("LOOKUP_FAILED", lookup.error.code);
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
    shell.content.append(statusNode(document,
      loadSong ? "このブラウザに保存した提案です。「送信待ちを再送」で再送できます。" :
        "このブラウザに保存した提案です。BMS-IRの譜面ページを開いている間、送信待ちの提案を順番に送信します。"));
    const actions = element(document, "div", { className: "appamada-actions" });
    const retry = element(document, "button", { className: "appamada-submit", type: "button", text: "送信待ちを再送" });
    const refresh = element(document, "button", { className: "appamada-close", type: "button", text: "表示を更新" });
    const backup = element(document, "button", { className: "appamada-close", type: "button", text: "控えを保存" });
    const status = element(document, "div");
    const items = element(document, "div");
    actions.append(retry, refresh, backup);
    shell.content.append(actions, status, items);
    let refreshVersion = 0;
    async function updateList() {
      const version = ++refreshVersion;
      try {
        const { entries, issues, unidentifiedCount, queue } = await outbox.inspect();
        if (activeModal !== shell || version !== refreshVersion) return;
        items.replaceChildren();
        items.append(statusNode(document, `正常な提案：${entries.length}件 ／ 要確認：${issues.filter(issue => issue.blocked).length}件` +
          (issues.some(issue => !issue.blocked) ? ` ／ 記録警告：${issues.filter(issue => !issue.blocked).length}件` : "")));
        if (queue && (queue.blocked || queue.manualOnly || queue.nextAttemptAt > Date.now())) {
          items.append(statusNode(document, `先頭の提案を待っています。${queue.errorCode ? errorMessageFor(queue.errorCode) : ""}${describeRetry(queue)}後続の提案も申請順を保って待機します。`));
        }
        if (unidentifiedCount) items.append(statusNode(document,
          `所有者を確認できない保存データが${unidentifiedCount}件あります。内容の表示・送信・通常の控え出力は行いません。原本は保存領域に残しています。`, "error"));
        for (const issue of issues) {
          const item = element(document, "section", { className: "appamada-saved-item" });
          item.append(facts([[issue.blocked ? "要確認の識別子" : "記録警告の識別子", issue.id], ["理由", errorMessageFor(issue.reason)]]),
            statusNode(document, issue.blocked ? "原本を保全しています。この項目は自動送信しません。控えを保存して確認してください。"
              : "受領記録から送信済みを確認しています。異常な状態記録も原本の控えに含めます。"));
          items.append(item);
        }
        if (!entries.length && !issues.length && !unidentifiedCount) items.append(statusNode(document, "保存した提案はありません。"));
        for (const entry of entries) {
          const item = element(document, "section", { className: "appamada-saved-item" });
          const labels = { change: "難易度変更", new: "新規譜面", delete: "削除" };
          const states = { pending: "送信待ち", sending: "送信結果を確認中", sent: "送信済み", rejected: "受付不可" };
          item.append(facts([
            ["曲名", entry.metadata.title], ["artist", entry.metadata.artist],
            ["提案", `${labels[entry.payload.application_type]}：${entry.payload.proposed_level}`],
            ["状態", states[entry.status]], ["コメント", entry.payload.comment],
          ]));
          if (entry.errorCode && entry.status !== "sent") item.append(statusNode(document, errorMessageFor(entry.errorCode), "error"));
          item.append(statusNode(document, describeRetry(entry)));
          const remove = element(document, "button", { className: "appamada-close", type: "button",
            text: ["sent", "rejected"].includes(entry.status) ? "控えを消す" : "保存を取り消す" });
          const completed = ["sent", "rejected"].includes(entry.status);
          remove.disabled = !completed && (entry.attempts > 0 || !outbox.canCancelUnsent);
          if (remove.disabled) remove.title = entry.attempts > 0
            ? errorMessageFor("OUTBOX_CANNOT_CANCEL") : errorMessageFor("OUTBOX_CANCEL_UNSAFE");
          remove.addEventListener("click", async () => {
            if (completed && !window.confirm(`「${entry.metadata.title}」の完了控え1件をこのブラウザから消します。サーバー上の申請を撤回する操作ではありません。よろしいですか？`)) return;
            try { await outbox.remove(entry.payload.request_id, { kind: completed ? "receipt" : "cancel" }); await updateList(); }
            catch (error) { status.replaceChildren(statusNode(document, errorMessageFor(error.code), "error")); }
          });
          item.append(remove);
          items.append(item);
        }
      } catch (error) { status.replaceChildren(statusNode(document, errorMessageFor(error.code), "error")); }
    }
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      status.replaceChildren(statusNode(document, "保存した提案を確認・送信しています。"));
      try {
        await outbox.flush({ manual: true });
        status.replaceChildren(statusNode(document, loadSong
          ? "送信状況を確認してください。送信待ちの場合は、時間を置いてもう一度お試しください。"
          : "送信状況を確認してください。通信不調や投稿間隔の制限がある場合は、時間を置いて再送します。"));
      } catch (error) { status.replaceChildren(statusNode(document, errorMessageFor(error.code), "error")); }
      retry.disabled = false;
      await updateList();
    });
    refresh.addEventListener("click", () => void updateList());
    backup.addEventListener("click", async () => {
      try {
        const data = await outbox.exportData();
        const link = element(document, "a", { text: "保存した提案の控えをダウンロード" });
        link.href = `data:application/json;charset=utf-8,${encodeURIComponent(data)}`;
        link.download = "appamada-saved-proposals.json";
        status.replaceChildren(link);
      } catch (error) { status.replaceChildren(statusNode(document, errorMessageFor(error.code), "error")); }
    });
    shell.savedRefresh = updateList;
    await updateList();
  }

  const unsubscribe = outbox?.subscribe(() => {
    // Only refresh the saved list; never replace a form the user is editing.
    if (activeModal?.savedRefresh) void activeModal.savedRefresh();
  });

  function showMenu(event, linkedSong) {
    if (event.shiftKey) { closeMenu(); return; }
    event.preventDefault();
    closeMenu();
    const menu = element(document, "div", { className: "appamada-menu" });
    menu.setAttribute("role", "menu");
    menu.append(element(document, "div", { className: "appamada-menu-title", text: "卍 不放逸" }));
    for (const [label, type] of [
      ["難易度変更申請", "change"],
      ["新規譜面申請", "new"],
      ["削除申請(難易度が卍0未満)", "delete"],
    ]) {
      const button = element(document, "button", { text: label, type: "button" });
      button.dataset.action = type;
      button.setAttribute("role", "menuitem");
      button.addEventListener("click", () => void openWorkflow(type, linkedSong));
      menu.append(button);
    }
    if (linkedSong) {
      const link = element(document, "a", { className: "appamada-link", text: "曲ページを新しいタブで開く" });
      link.href = linkedSong.href;
      link.target = "_blank";
      link.rel = "noopener";
      link.setAttribute("role", "menuitem");
      link.addEventListener("click", () => window.setTimeout(() => {
        if (activeMenu === menu) closeMenu();
      }, 0));
      menu.append(link);
    }
    if (outbox) {
      const saved = element(document, "button", { text: "保存した提案", type: "button" });
      saved.dataset.action = "saved";
      saved.setAttribute("role", "menuitem");
      saved.addEventListener("click", () => void showSaved());
      menu.append(saved);
    }
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8));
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
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("scroll", closeMenu, true);
  window.addEventListener("resize", closeMenu);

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
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("resize", closeMenu);
    },
  });
}
