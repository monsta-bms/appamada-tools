const SETTINGS_KEY = "appamada.player-link-settings.v1";
const SONG_SETTINGS_KEY = "appamada.song-page-settings.v1";
const STYLE = `
.appamada-link-settings,.appamada-link-settings-launcher{position:fixed;right:12px;top:min(180px,32vh);z-index:11990;box-sizing:border-box;color:#222;background:#fff;border:1px solid #777;font:13px/1.4 system-ui,"Segoe UI",sans-serif;color-scheme:light}
.appamada-link-settings{width:min(240px,calc(100vw - 16px));box-shadow:0 3px 14px #0005}
.appamada-link-settings[hidden],.appamada-link-settings-launcher[hidden]{display:none!important}
.appamada-link-settings-bar{display:flex;justify-content:space-between;align-items:center;min-height:32px;background:#eef0f2;border-bottom:1px solid #ccc;cursor:move;touch-action:none;user-select:none}
.appamada-link-settings-title{padding:4px 8px;font-weight:600}
.appamada-link-settings .appamada-link-settings-hide{align-self:stretch;width:36px;min-height:32px;padding:0;border:0;background:transparent;color:#222;font:20px system-ui;cursor:pointer}
.appamada-link-settings .appamada-link-settings-hide:hover{background:#a51d2d;color:#fff}
.appamada-link-settings-launcher{padding:5px 9px;cursor:pointer}
.appamada-link-settings-body{padding:9px;overflow:auto;max-height:calc(100dvh - 58px)}
.appamada-link-settings-body label{display:flex;align-items:center;gap:6px;cursor:pointer}
.appamada-link-settings-body input{appearance:auto;margin:0;accent-color:#244f91}
.appamada-link-settings-help{margin:6px 0 0;color:#444}
`;

function make(document, tag, className, text) {
  const element = document.createElement(tag);
  element.className = `appamada-link-settings${className ? `-${className}` : ""}`;
  if (text) element.textContent = text;
  return element;
}

function readPosition(value) {
  return Number.isFinite(value?.x) && Number.isFinite(value?.y) ? { x: value.x, y: value.y } : null;
}

export async function installLinkSettings({ document, window, storage, addStyle, onDisable, songPage = false }) {
  const key = songPage ? SONG_SETTINGS_KEY : SETTINGS_KEY;
  const scope = songPage ? "譜面個別ページの申請" : "曲リンクの申請";
  let stored;
  let savingFailed = false;
  try { stored = await storage?.get(key); } catch { savingFailed = true; }
  const state = { enabled: typeof stored?.enabled === "boolean" ? stored.enabled : songPage, hidden: stored?.hidden === true,
    position: readPosition(stored?.position) };
  const panel = make(document, "section");
  panel.setAttribute("aria-label", "不放逸 右クリック設定");
  const bar = make(document, "div", "bar");
  const title = make(document, "span", "title", "不放逸 右クリック設定");
  const hide = make(document, "button", "hide", "×");
  hide.type = "button";
  hide.setAttribute("aria-label", "設定を非表示");
  const body = make(document, "div", "body");
  const label = document.createElement("label");
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = state.enabled;
  label.append(checkbox, songPage ? "曲名・artistの右クリックで申請" : "曲リンクの右クリックで申請");
  const help = make(document, "p", "help", "Shift＋右クリックで通常のメニュー。");
  const notice = make(document, "p", "help");
  notice.setAttribute("role", "status");
  function warn() { notice.textContent = "設定はこのページでのみ保持されます。"; }
  if (!storage || savingFailed) warn();
  body.append(label, help, notice);
  bar.append(title, hide);
  panel.append(bar, body);

  const launcher = make(document, "button", "launcher", "不放逸");
  launcher.type = "button";
  if (typeof addStyle === "function") addStyle(STYLE);
  else {
    const style = document.createElement("style");
    style.textContent = STYLE;
    document.head.append(style);
  }
  document.body.append(panel, launcher);

  let pending = Promise.resolve();
  function save() {
    if (!storage) return;
    const snapshot = { ...state };
    pending = pending.then(() => storage.set(key, snapshot)).catch(warn);
  }

  function place(node, position) {
    if (!position) return null;
    const rect = node.getBoundingClientRect();
    const x = Math.max(4, Math.min(position.x, window.innerWidth - rect.width - 4));
    const y = Math.max(4, Math.min(position.y, window.innerHeight - rect.height - 4));
    Object.assign(node.style, { left: `${x}px`, top: `${y}px`, right: "auto" });
    return { x, y };
  }

  function render() {
    panel.hidden = state.hidden;
    launcher.hidden = !state.hidden;
    launcher.setAttribute("aria-label", `不放逸の設定を表示（${scope}：${state.enabled ? "オン" : "オフ"}）`);
    place(state.hidden ? launcher : panel, state.position);
  }

  let drag;
  function finishDrag() {
    if (!drag) return;
    const current = drag;
    drag = null;
    if (bar.hasPointerCapture?.(current.id)) bar.releasePointerCapture(current.id);
    if (current.moved) save();
  }

  bar.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag || event.target.closest?.("button")) return;
    const rect = panel.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top, moved: false };
    bar.setPointerCapture?.(event.pointerId);
  });
  window.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    state.position = place(panel, { x: event.clientX - drag.x, y: event.clientY - drag.y });
    drag.moved = true;
  });
  const finishPointer = (event) => { if (drag?.id === event.pointerId) finishDrag(); };
  window.addEventListener("pointerup", finishPointer);
  window.addEventListener("pointercancel", finishPointer);
  bar.addEventListener("lostpointercapture", finishPointer);
  window.addEventListener("blur", finishDrag);
  window.addEventListener("resize", render);

  function setHidden(hidden) {
    finishDrag();
    state.hidden = hidden;
    render();
    (hidden ? launcher : checkbox).focus();
    save();
  }
  hide.addEventListener("click", () => setHidden(true));
  launcher.addEventListener("click", () => setHidden(false));
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    setHidden(true);
  });
  checkbox.addEventListener("change", () => {
    state.enabled = checkbox.checked;
    if (!state.enabled) onDisable();
    render();
    save();
  });
  render();
  return Object.freeze({ isEnabled: () => state.enabled });
}
