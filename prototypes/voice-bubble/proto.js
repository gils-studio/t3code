// Variant switcher, copied from the house `prototype` skill; deleted once a variant is chosen.
// ?proto=<id>&v=<variant>&d=<data set>; without ?proto, startPrototype() returns null and nothing mounts.

const PARAM = "proto";
const VARIANT_PARAM = "v";
const DATA_PARAM = "d";
const UI_STATE_KEY = "proto-switcher-ui";

/** Reads the prototype request from a URL (also usable on the server, e.g. Nuxt `useRoute().query`). */
export function readPrototype(url) {
  const params = new URL(url ?? globalThis.location?.href ?? "http://x/").searchParams;
  return {
    id: params.get(PARAM),
    variant: params.get(VARIANT_PARAM),
    data: params.get(DATA_PARAM),
  };
}

/** Builds the link for one variant (and data set), relative to the current page or to `base`. */
export function prototypeLink(id, variant, base, data) {
  const url = new URL(base ?? globalThis.location.href);
  url.searchParams.set(PARAM, id);
  if (variant) url.searchParams.set(VARIANT_PARAM, variant);
  if (data) url.searchParams.set(DATA_PARAM, data);
  return url.toString();
}

/**
 * Options: id, title, variants, data, links, onChange, onData, onReset, top, fullscreen.
 * Without onChange a variant switch reloads; without onData/onReset the bar clears proto storage and reloads.
 */
export function startPrototype({
  id,
  title,
  variants,
  data = [],
  links = [],
  onChange,
  onData,
  onReset,
  top = false,
  fullscreen = true,
}) {
  if (typeof window === "undefined") return null;
  const url = new URL(location.href);
  if (url.searchParams.get(PARAM) !== id) return null;
  if (!variants?.length) throw new Error(`startPrototype(${id}): needs at least one variant`);

  const keys = variants.map((v) => v.key);
  let current = keys.includes(url.searchParams.get(VARIANT_PARAM))
    ? url.searchParams.get(VARIANT_PARAM)
    : keys[0];
  const dataKeys = data.map((d) => d.key);
  let currentData = dataKeys.includes(url.searchParams.get(DATA_PARAM))
    ? url.searchParams.get(DATA_PARAM)
    : (dataKeys[0] ?? null);
  writeUrl(current);

  const ui = { hidden: false, top, pos: null, ...readUiState() };
  const host = document.createElement("proto-switcher");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>${css}</style>
    <div class="bar" role="toolbar" aria-label="Prototype: ${escapeHtml(title)}">
      <div class="variants"${variants.length > 1 ? "" : " hidden"}>${variants
        .map(
          (v, i) =>
            `<button type="button" class="variant" data-key="${escapeHtml(v.key)}" title="${i < 9 ? `Key ${i + 1}` : ""}">${escapeHtml(v.label)}</button>`,
        )
        .join("")}</div>
      <div class="data"${data.length > 1 ? "" : " hidden"}><span class="data-label">Data</span>${data
        .map(
          (d) =>
            `<button type="button" class="datum" data-datum="${escapeHtml(d.key)}">${escapeHtml(d.label)}</button>`,
        )
        .join("")}</div>
      <div class="links"${links.length ? "" : " hidden"}>${links
        .map(
          (l, i) =>
            `<button type="button" class="link" data-link="${i}">${escapeHtml(l.label)} →</button>`,
        )
        .join("")}</div>
      <div class="foot">
        <span class="grip" aria-hidden="true" title="Drag to move">⠿</span>
        <p class="note" aria-live="polite"><span class="title">${escapeHtml(title)}</span> <span class="text"></span></p>
        <div class="tools">
          <button type="button" class="icon" data-action="reset" aria-label="Reset to start state" title="Reset">↺</button>
          <button type="button" class="icon" data-action="move" aria-label="Move bar to the other edge" title="Other edge">⇅</button>
          <button type="button" class="icon" data-action="hide" aria-label="Hide bar" title="Hide (\\)">✕</button>
        </div>
      </div>
    </div>
    <button type="button" class="handle" aria-label="Show prototype bar"></button>`;
  document.body.append(host);

  const bar = root.querySelector(".bar");
  const handle = root.querySelector(".handle");
  const note = root.querySelector(".note .text");

  function render() {
    const variant = variants.find((v) => v.key === current);
    for (const button of root.querySelectorAll(".variant")) {
      button.setAttribute("aria-pressed", String(button.dataset.key === current));
    }
    for (const button of root.querySelectorAll(".datum")) {
      button.setAttribute("aria-pressed", String(button.dataset.datum === currentData));
    }
    const datum = data.find((d) => d.key === currentData);
    note.textContent = [variant.note, datum?.note]
      .filter(Boolean)
      .map((n) => `· ${n}`)
      .join(" ");
    bar.hidden = ui.hidden;
    handle.hidden = !ui.hidden;
    handle.textContent = variants.length > 1 ? `Proto · ${variant.label}` : "Proto";
    host.classList.toggle("top", ui.top);
    host.classList.toggle("free", !!ui.pos);
    if (ui.pos) place(ui.pos.x, ui.pos.y);
    else host.style.cssText = ui.top ? "top:0;bottom:auto" : "bottom:0;top:auto";
  }

  /** Puts the bar (or the hidden handle) at x, y, kept fully on screen. */
  function place(x, y) {
    const box = (ui.hidden ? handle : bar).getBoundingClientRect();
    const left = Math.round(Math.min(Math.max(8, x), Math.max(8, innerWidth - box.width - 8)));
    const top = Math.round(Math.min(Math.max(8, y), Math.max(8, innerHeight - box.height - 8)));
    host.style.cssText = `left:0;top:0;right:auto;bottom:auto;transform:translate(${left}px,${top}px)`;
    return { x: left, y: top };
  }

  function select(key) {
    if (!keys.includes(key) || key === current) return;
    current = key;
    writeUrl(key);
    const variant = variants.find((v) => v.key === key);
    if (variant.reload || !onChange) {
      location.reload();
      return;
    }
    render();
    onChange(key);
    window.dispatchEvent(new CustomEvent("proto:variant", { detail: { id, variant: key } }));
  }

  async function selectData(key) {
    if (!dataKeys.includes(key) || key === currentData) return;
    currentData = key;
    writeUrl(current);
    render();
    window.dispatchEvent(new CustomEvent("proto:data", { detail: { id, data: key } }));
    if (onData) return onData(key);
    clearStorage();
    location.reload();
  }

  async function reset() {
    if (onReset) return onReset();
    clearStorage();
    location.reload();
  }

  function setUi(patch) {
    Object.assign(ui, patch);
    try {
      sessionStorage.setItem(UI_STATE_KEY, JSON.stringify(ui));
    } catch {}
    render();
  }

  // Drag by the title, the note, the grip or the hidden handle; buttons keep their taps.
  let drag = null;
  let dragged = false;
  root.addEventListener("pointerdown", (event) => {
    const button = event.target.closest("button");
    if ((button && button !== handle) || event.button > 0) return;
    const box = (ui.hidden ? handle : bar).getBoundingClientRect();
    drag = {
      id: event.pointerId,
      dx: event.clientX - box.left,
      dy: event.clientY - box.top,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
    try {
      event.target.setPointerCapture(event.pointerId);
    } catch {}
  });
  root.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
    drag.moved = true;
    host.classList.add("free", "dragging");
    drag.pos = place(event.clientX - drag.dx, event.clientY - drag.dy);
  });
  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    host.classList.remove("dragging");
    if (drag.moved) {
      dragged = true;
      setTimeout(() => (dragged = false), 0);
      setUi({ pos: drag.pos });
    }
    drag = null;
  };
  root.addEventListener("pointerup", endDrag);
  root.addEventListener("pointercancel", endDrag);
  const onResize = () => ui.pos && place(ui.pos.x, ui.pos.y);
  window.addEventListener("resize", onResize);

  root.addEventListener("click", (event) => {
    const target = event.target.closest("button");
    if (!target || dragged) return;
    if (target.dataset.key) select(target.dataset.key);
    else if (target.dataset.datum) selectData(target.dataset.datum);
    else if (target.dataset.link) links[Number(target.dataset.link)].go();
    else if (target.dataset.action === "reset") reset();
    else if (target.dataset.action === "move") setUi({ top: ui.pos ? ui.top : !ui.top, pos: null });
    else if (target.dataset.action === "hide") setUi({ hidden: true });
    else if (target === handle) setUi({ hidden: false });
  });

  function onKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    const index = Number(event.key) - 1;
    if (index >= 0 && index < keys.length && index < 9) select(keys[index]);
    else if (event.key === "\\") setUi({ hidden: !ui.hidden });
  }
  window.addEventListener("keydown", onKey);

  render();
  window.dispatchEvent(new CustomEvent("proto:variant", { detail: { id, variant: current } }));
  const stopFilling = fullscreen ? fillScreenOnFirstTap() : () => {};

  function writeUrl(key) {
    const next = new URL(location.href);
    next.searchParams.set(PARAM, id);
    next.searchParams.set(VARIANT_PARAM, key);
    if (currentData) next.searchParams.set(DATA_PARAM, currentData);
    // Keep history.state: client routers (Vue Router, Next) store their own state there.
    history.replaceState(history.state, "", next);
  }

  function clearStorage() {
    for (const store of [localStorage, sessionStorage]) {
      for (const key of Object.keys(store))
        if (key.startsWith(`proto:${id}:`)) store.removeItem(key);
    }
  }

  return {
    id,
    get variant() {
      return current;
    },
    get data() {
      return currentData;
    },
    select,
    selectData,
    reset,
    /** Namespaced key for anything the prototype stores, so it never touches real data. */
    storageKey: (name) => `proto:${id}:${name}`,
    destroy() {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      stopFilling();
      host.remove();
    },
  };
}

/**
 * Whether the first tap should fill the screen: a touch phone in a browser tab (not the installed app, which
 * fills it already, nor a frame such as a canvas tile) where the page may ask for full screen.
 */
export function wantsFullscreen({ coarse, standalone, framed, supported }) {
  return coarse && !standalone && !framed && supported;
}

/**
 * The browser tab's own bars cost a phone screen ~140px of height (360x617 in Chrome on a 360x760 phone).
 * Full screen gives the prototype the height the installed app has. Asked on the first tap (full screen
 * needs one); a tap the page ignores is fine too. Once per page: after the user leaves it with back, it stays left.
 */
function fillScreenOnFirstTap() {
  const root = document.documentElement;
  const want = wantsFullscreen({
    coarse: matchMedia("(pointer: coarse)").matches,
    standalone: matchMedia("(display-mode: standalone), (display-mode: fullscreen)").matches,
    framed: window.top !== window,
    supported: typeof root.requestFullscreen === "function" && document.fullscreenEnabled !== false,
  });
  if (!want) return () => {};
  const fill = () => {
    stop();
    if (!document.fullscreenElement)
      root.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
  };
  // pointerup of a touch and click both carry the user activation full screen needs
  const stop = () => {
    window.removeEventListener("pointerup", fill, true);
    window.removeEventListener("click", fill, true);
  };
  window.addEventListener("pointerup", fill, true);
  window.addEventListener("click", fill, true);
  return stop;
}

function readUiState() {
  try {
    return JSON.parse(sessionStorage.getItem(UI_STATE_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function isTyping(target) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
  );
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const css = `
:host { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647; display: flex; justify-content: center;
  pointer-events: none; font: 500 14px/1.3 system-ui, sans-serif; color-scheme: light dark;
  --bg: #fbfaf8; --fg: #1d1c1a; --muted: #6b6862; --line: #dcd8d1; --accent: #1d1c1a; --on-accent: #fbfaf8; }
@media (prefers-color-scheme: dark) {
  :host { --bg: #23221f; --fg: #f1efeb; --muted: #a39f97; --line: #3b3935; --accent: #f1efeb; --on-accent: #23221f; }
}
.bar, .handle { pointer-events: auto; background: var(--bg); color: var(--fg); border: 1px solid var(--line);
  box-shadow: 0 6px 20px rgb(0 0 0 / .14); }
.bar { margin: 8px; margin-bottom: calc(8px + env(safe-area-inset-bottom)); padding: 6px; border-radius: 14px;
  max-width: calc(100vw - 16px); box-sizing: border-box; }
:host(.top) .bar { margin-top: calc(8px + env(safe-area-inset-top)); margin-bottom: 8px; }
.bar[hidden], .handle[hidden], .variants[hidden], .data[hidden], .links[hidden] { display: none; }
:host(.free) { right: auto; bottom: auto; display: block; }
:host(.free) .bar, :host(.free) .handle { margin: 0; }
:host(.dragging) .bar, :host(.dragging) .handle { box-shadow: 0 12px 32px rgb(0 0 0 / .24); cursor: grabbing; }
.grip, .note, .handle { touch-action: none; cursor: grab; }
.grip { flex: none; display: grid; place-items: center; width: 28px; min-height: 44px; color: var(--muted); font-size: 16px; user-select: none; }
.note { user-select: none; }
.links { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; justify-content: safe center; padding: 4px 0 2px; }
.link { flex: none; min-height: 36px; padding: 0 10px; font-size: 13px; color: var(--muted); border-color: var(--line); border-style: dashed; }
.variants { display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; justify-content: safe center; padding-bottom: 2px; }
.variant { flex: none; }
.data { display: flex; align-items: center; gap: 4px; overflow-x: auto; scrollbar-width: none; justify-content: safe center; padding: 4px 0 2px; }
.data-label { flex: none; padding: 0 4px; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
.datum { flex: none; min-height: 36px; padding: 0 10px; font-size: 13px; border-color: var(--line); }
.datum[aria-pressed="true"] { background: var(--line); border-color: var(--muted); }
.foot { display: flex; align-items: center; gap: 4px; }
.title { color: var(--fg); }
.tools { display: flex; flex: none; }
button { font: inherit; color: inherit; background: transparent; border: 1px solid transparent; border-radius: 10px;
  min-height: 44px; min-width: 44px; padding: 0 12px; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; }
.variant { border-color: var(--line); }
.variant[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.icon { padding: 0; font-size: 18px; color: var(--muted); }
.note { flex: 1; margin: 0 8px; color: var(--muted); font-size: 13px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.handle { margin: 8px; margin-bottom: calc(8px + env(safe-area-inset-bottom)); border-radius: 12px; margin-left: auto; margin-right: 8px; }
:host(.top) .handle { margin-top: calc(8px + env(safe-area-inset-top)); }
`;
