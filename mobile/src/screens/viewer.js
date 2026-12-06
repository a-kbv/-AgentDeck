// A file looked at on the phone - text, markdown or a picture - over the whole app: of "Files" (screens/files.js), a
// picture a terminal's text names (screens/terminal.js) and a picture of a session (screens/pictures.js). It opens at
// once and says that it reads; closing it stops the reading. It is a .sheet-backdrop element, as every sheet: the
// phone's Back closes it (main.js), and the screen under it stays as it is - a terminal stays attached.
// A picture opens at the screen's width. Two fingers zoom it, about the point between them; a double tap goes to
// its own size (or twice the width, for a small one) and back; zoomed, one finger moves it about.
import { t, errorText } from "../i18n.js";
import { esc } from "../util.js";
import { iconBtn } from "../icons.js";
import { header } from "./parts.js";
import { renderMarkdown } from "../markdown.js";
import { bytesText, failure } from "../files.js";

// A picture is capped by its bytes, and a few bytes can stand for a great many pixels: one of more than this is not
// drawn (64 megapixels are 256 MB once decoded - above any phone camera's photo).
const IMAGE_PIXELS = 64e6;
const DOUBLE_MS = 320, ZOOM_MAX = 6; // ZOOM_MAX: of the picture's own size, or of the screen's width if that is more

// A .sheet-backdrop of its own: Back and Escape close it (close() is also what main.js's click on it does).
export function overlay(cls, html, onClose) {
  const ov = document.createElement("div");
  ov.className = `sheet-backdrop ${cls}`;
  ov.innerHTML = html;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    ov.remove();
    onClose?.();
  };
  ov.addEventListener("click", e => { if (e.target === ov) close(); });
  ov.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); close(); } });
  document.body.append(ov);
  return { ov, close, get closed() { return closed; } };
}

// The picture `img` in the scrolling `body`: fitted to its width, zoomed by two fingers and a double tap.
// -> what undoes it.
function zoomable(body, img) {
  const natural = img.naturalWidth || 1;
  const fit = () => Math.max(1, Math.min(natural, body.clientWidth));
  const most = () => Math.max(natural, fit()) * ZOOM_MAX;
  let width = fit(), fitted = true, pinch = null, lastTap = null;
  // at: the point of the view ({ x, y } from its corner) that stays over the same point of the picture.
  function set(next, at = { x: body.clientWidth / 2, y: body.clientHeight / 2 }) {
    next = Math.max(fit(), Math.min(most(), next));
    const k = next / width, left = body.scrollLeft, top = body.scrollTop;
    width = next;
    fitted = next <= fit() + 0.5;
    img.style.width = `${Math.round(width)}px`;
    body.scrollLeft = (left + at.x) * k - at.x;
    body.scrollTop = (top + at.y) * k - at.y;
  }
  const point = (touch, r = body.getBoundingClientRect()) => ({ x: touch.clientX - r.left, y: touch.clientY - r.top });
  const start = e => {
    if (e.touches.length !== 2) { pinch = null; return; }
    const a = point(e.touches[0]), b = point(e.touches[1]);
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, width };
    lastTap = null;
  };
  const move = e => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const a = point(e.touches[0]), b = point(e.touches[1]);
    set(pinch.width * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  };
  const end = e => {
    if (pinch) { if (!e.touches.length) pinch = null; return; }
    if (e.touches.length || e.changedTouches.length !== 1) return;
    const at = point(e.changedTouches[0]), now = Date.now();
    if (lastTap && now - lastTap.t < DOUBLE_MS && Math.hypot(at.x - lastTap.x, at.y - lastTap.y) < 40) {
      lastTap = null;
      e.preventDefault(); // no zoom of the browser's own
      set(fitted ? Math.max(natural, fit() * 2) : fit(), at);
    } else lastTap = { ...at, t: now };
  };
  const scrolled = () => { lastTap = null; }; // a finger that moved the picture did not tap it
  const mouse = e => { const r = body.getBoundingClientRect(); set(fitted ? Math.max(natural, fit() * 2) : fit(), { x: e.clientX - r.left, y: e.clientY - r.top }); };
  // The phone turned: a fitted picture is fitted again, a zoomed one stays within what the new width allows.
  const ro = new ResizeObserver(() => set(fitted ? fit() : width));
  body.addEventListener("touchstart", start, { passive: true });
  body.addEventListener("touchmove", move, { passive: false });
  body.addEventListener("touchend", end, { passive: false });
  body.addEventListener("touchcancel", () => { pinch = null; lastTap = null; }, { passive: true });
  body.addEventListener("scroll", scrolled, { passive: true });
  body.addEventListener("dblclick", mouse);
  ro.observe(body);
  img.style.width = `${Math.round(width)}px`;
  return () => ro.disconnect();
}

// what: { name, sub - a line under it (text), path - the file's whole path, said under the header when the name alone
// does not say where it is, download - what "Download" does (none: no such button) }.
// read({ signal, onProgress }) -> { kind: "image", blob } | { kind: "markdown" | "text", text }; what it rejects with
// is said in the viewer. onClose: when it closed, however. -> { close(), closed }.
export function openViewer({ name, sub = "", path = "", download = null }, read, { onClose } = {}) {
  const stop = new AbortController();
  let url = "", unzoom = null;
  const v = overlay("files-viewer", `<div class="viewer" role="dialog" aria-modal="true" aria-label="${esc(name)}">
    ${header(name, { back: true, sub: esc(sub), actions: download ? iconBtn("download", t("files.download"), 'data-act="download"') : "" })}
    ${path ? `<p class="viewer-path">${esc(path)}</p>` : ""}
    <div class="viewer-body"><p class="empty"><i class="spinner accent"></i> <span>${esc(t("files.loading"))}</span></p></div></div>`,
  () => { stop.abort(); unzoom?.(); if (url) URL.revokeObjectURL(url); onClose?.(); });
  const out = v.ov.querySelector(".viewer-body");
  v.ov.querySelector("[data-act='back']").onclick = v.close;
  const dl = v.ov.querySelector("[data-act='download']");
  if (dl) dl.onclick = () => { v.close(); download(); };
  v.ov.querySelector("[data-act='back']").focus();
  (async () => {
    try {
      const r = await read({
        signal: stop.signal,
        onProgress: pr => { const say = out.querySelector(".empty span"); if (say && pr.total > 256 * 1024) say.textContent = `${t("files.loading")} ${t("files.progress", { done: bytesText(pr.bytes), total: bytesText(pr.total) })}`; }
      });
      if (v.closed) return;
      if (r.kind === "image") {
        // Loaded apart from the page first: its size in pixels is known once its head is read, and one that is too
        // many of them is never put where it would be drawn.
        url = URL.createObjectURL(r.blob);
        const img = new Image();
        img.alt = name;
        img.draggable = false;
        await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(failure("notPicture")); img.src = url; });
        if (v.closed) return;
        if (img.naturalWidth * img.naturalHeight > IMAGE_PIXELS) throw failure("tooBigToView");
        out.innerHTML = `<div class="viewer-image"></div>`;
        out.firstElementChild.append(img);
        out.classList.add("zooms");
        unzoom = zoomable(out, img);
      } else if (r.kind === "markdown") out.innerHTML = `<div class="md viewer-md">${renderMarkdown(r.text)}</div>`;
      else {
        out.innerHTML = `<pre class="viewer-text"></pre>`;
        out.firstElementChild.textContent = r.text;
      }
    } catch (err) {
      if (!v.closed && err?.code !== "cancelled") out.innerHTML = `<p class="empty">${esc(errorText(err))}</p>`;
    }
  })();
  return v;
}
