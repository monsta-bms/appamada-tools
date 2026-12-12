const SETTINGS_KEY = "appamada.context-menu-settings.v1";
const LEGACY_LINK_KEY = "appamada.player-link-settings.v1";
const LEGACY_SONG_KEY = "appamada.song-page-settings.v1";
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

function make(document, tag, className, text) {
  const element = document.createElement(tag);
  element.className = `appamada-link-settings${className ? `-${className}` : ""}`;
  if (text) element.textContent = text;
  return element;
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
    position: readPosition(stored?.position),
  };
}

async function readSettings(storage) {
  const stored = await storage?.get(SETTINGS_KEY);
  if (!storage || stored !== undefined) return readState(stored);
  const [links, song] = await Promise.all([storage.get(LEGACY_LINK_KEY), storage.get(LEGACY_SONG_KEY)]);
  // Older split settings are already scoped correctly. Keep one window position.
  return {
    songEnabled: song?.enabled === true,
    linksEnabled: links?.enabled === true,
    hidden: (links?.hidden ?? song?.hidden) === true,
    position: readPosition(links?.position) ?? readPosition(song?.position),
  };
}

export async function installLinkSettings({ document, window, storage, addStyle, onDisable }) {
  let state;
  let savingFailed = false;
  try { state = await readSettings(storage); }
  catch { state = readState(); savingFailed = true; }
  const panel = make(document, "section");
  panel.setAttribute("aria-label", "不放逸 右クリック設定");
  const bar = make(document, "div", "bar");
  const title = make(document, "span", "title", "不放逸 右クリック設定");
  const hide = make(document, "button", "hide", "×");
  hide.type = "button";
  hide.setAttribute("aria-label", "設定を非表示");
  const body = make(document, "div", "body");
  const checkboxes = new Map();
  const explanation = make(document, "div", "explanation");
  explanation.id = "appamada-link-settings-explanation";
  explanation.setAttribute("role", "status");
  explanation.hidden = true;
  let activeQuestion;
  function closeExplanation() {
    activeQuestion?.setAttribute("aria-expanded", "false");
    activeQuestion = undefined;
    explanation.hidden = true;
  }
  function positionExplanation() {
    const { top, bottom } = panel.getBoundingClientRect();
    const below = window.innerHeight - bottom;
    const above = below < 90 && top > below;
    explanation.style.top = above ? "auto" : "calc(100% + 4px)";
    explanation.style.bottom = above ? "calc(100% + 4px)" : "auto";
    explanation.style.maxHeight = Math.max(0, (above ? top : below) - 8) + "px";
  }
  for (const [key, text, description] of [
    ["songEnabled", "譜面個別ページで申請", "譜面ページで曲名かアーティスト名を右クリックすると、不放逸の申請メニューが開きます。"],
    ["linksEnabled", "譜面リンク一覧で申請", "プレイ履歴などの曲名リンクを右クリックすると、譜面ページを開かずに申請できます。"],
  ]) {
    const row = make(document, "div", "row");
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = key;
    label.append(checkbox, text);
    // A sibling of the label, so asking for help never toggles the setting.
    const question = make(document, "button", "question", "[?]");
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
  const help = make(document, "p", "help", "Shift＋右クリックで通常メニュー");
  const notice = make(document, "p", "help");
  notice.setAttribute("role", "status");
  function warn() { notice.textContent = "設定はこのページでのみ保持されます。"; }
  if (!storage || savingFailed) warn();
  body.append(help, notice);
  bar.append(title, hide);
  panel.append(bar, body, explanation);
  document.addEventListener("pointerdown", (event) => {
    if (activeQuestion && !panel.contains(event.target)) closeExplanation();
  }, true);
  panel.addEventListener("focusout", (event) => {
    if (activeQuestion && event.relatedTarget && !panel.contains(event.relatedTarget)) closeExplanation();
  });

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
    const x = Math.max(4, Math.min(position.x, window.innerWidth - rect.width - 4));
    const y = Math.max(4, Math.min(position.y, window.innerHeight - rect.height - 4));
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
    } catch { warn(); }
  }
  window.addEventListener("focus", refreshSettings);
  window.addEventListener("pageshow", (event) => { if (event.persisted) void refreshSettings(); });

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
