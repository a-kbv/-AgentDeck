// "Pictures": the pictures of one session - the ones pasted into it and the ones the agent looked at (a screenshot it
// took, a file it read) - newest first, as the desktop's "Session" panel lists them. They are read from the session's
// own transcript on its computer (session-pictures.js), so they are all there after a compaction and whether or not
// a pasted file is still on the disk. Opened from the session's terminal ("More") and from its messages.
// A tile: the picture small, its file's name when it has one, whose it is ("yours": pasted or named in a prompt) and
// when. A tap opens it whole in the viewer (viewer.js: two fingers zoom). A picture comes whole from the computer,
// so a tile's picture is asked for only while the tile is in view, one at a time, and made small here before it is
// kept; a large one shows its size and is read when it is tapped. A picture that a prompt only named by its path is
// a file of that computer: it stands as a picture's sign and is read from there when tapped, as in "Files".
// The list is asked again when the session moved on (the store's change), not on a timer; what is shown stays where
// it was scrolled to.
// params: node, agent, id; title - the session's, until the computer lists it.
import { t, ago, errorText } from "../i18n.js";
import { esc, baseName } from "../util.js";
import { icon } from "../icons.js";
import { header, wireBack } from "./parts.js";
import { createRemoteFiles, bytesText, kindOf, failure } from "../files.js";
import { nativeFiles } from "../files-native.js";
import { createSessionPictures, createQueue, sigOf, thumbByItself } from "../session-pictures.js";
import { thumbnail, drawable } from "../picture.js";
import { openViewer } from "./viewer.js";

const SIGN = "sign"; // in place of a thumbnail's address: the picture is there, but is not made small - its sign stands
const RELOAD_MS = 5000; // the list is asked again at most this often

export function render(el, ctx, p) {
  const { store } = ctx, nodeName = store.nodeName(p.node);
  const pics = createSessionPictures({ provider: store.provider, node: p.node, agent: p.agent, id: p.id });
  const files = createRemoteFiles({ provider: store.provider, node: p.node, plugin: nativeFiles(), whenOnline: ms => store.whenOnline(p.node, ms) });
  const urls = new Map(); // a picture's key -> the blob: address of its thumbnail ("" when it is gone)
  // A thumbnail: the picture whole from the computer, made small, kept as a blob: address.
  const thumbs = createQueue(async key => {
    const pic = await pics.picture(key);
    if (!pic) return "";
    // Not one of more pixels than the viewer draws (a few bytes can say a great many), nor one whose size its bytes
    // do not say: the tile keeps the picture's sign, and a tap answers as the viewer does.
    if (!drawable(pic.bytes)) return SIGN;
    const small = await thumbnail(new Blob([pic.bytes], { type: pic.type })).catch(() => null);
    return small ? URL.createObjectURL(small) : "";
  });
  let left = false, list = null, sig = "", asking = false, askedAt = 0, timer = 0, seenAt = -1, viewer = null;
  const item = () => store.item(p.node, p.agent, p.id);
  const online = () => store.nodes().some(n => n.id === p.node && n.online);

  el.classList.add("pictures");
  el.innerHTML = `${header(t("pictures.title"), { back: true, sub: esc([item()?.title || p.title || "", nodeName].filter(Boolean).join(" · ")) })}<main class="body pics"></main>`;
  wireBack(el, ctx);
  const body = el.querySelector(".pics");

  // A tile's picture is asked for when it comes into view, and given up when it leaves before its turn.
  const watcher = new IntersectionObserver(seen => {
    for (const e of seen) {
      const tile = e.target, img = list?.images[Number(tile.dataset.i)];
      if (!img || !thumbByItself(img) || urls.has(img.key)) continue;
      if (e.isIntersecting) thumbs.get(img.key).then(url => thumbCame(img.key, url), err => { if (err?.code !== "cancelled") thumbFailed(img.key); });
      else thumbs.drop(img.key);
    }
  }, { root: body, rootMargin: "150px" });
  const thumbOf = key => body.querySelector(`.pic[data-key="${CSS.escape(key)}"] .pic-thumb`);
  function thumbCame(key, url) {
    // The screen was left while it was on its way: nobody will draw it.
    if (left) { if (url && url !== SIGN) URL.revokeObjectURL(url); return; }
    urls.set(key, url);
    show(key, url);
  }
  // It could not be read now (the link went): the picture's sign stays, and a tap asks for it again.
  function thumbFailed(key) {
    const thumb = left ? null : thumbOf(key);
    if (thumb) thumb.innerHTML = icon("image");
  }
  function show(key, url) {
    const thumb = thumbOf(key), tile = thumb?.parentElement;
    if (!thumb) return;
    if (!url) { tile.classList.add("gone"); thumb.innerHTML = `<small>${esc(t("pictures.gone"))}</small>`; return; }
    if (url === SIGN) { thumb.innerHTML = icon("image"); return; }
    thumb.innerHTML = `<img alt="" draggable="false">`;
    thumb.firstElementChild.src = url;
  }
  const nameOf = img => img.name || t(img.from === "user" ? "pictures.pasted" : "pictures.shown");
  function tileHtml(img, i) {
    // In the tile until its picture comes: a spinner for one that is on its way, its size for one that waits for a
    // tap (large), a picture's sign for a file that is read from its path.
    const waits = !img.key ? icon("image") : thumbByItself(img) ? `<i class="spinner"></i>` : `${icon("image")}<small>${esc(img.bytes ? bytesText(img.bytes) : "")}</small>`;
    return `<button class="pic" type="button" data-i="${i}" data-key="${esc(img.key)}" aria-label="${esc(nameOf(img))}">
      <span class="pic-thumb">${waits}</span><span class="pic-name">${esc(nameOf(img))}</span>
      <span class="pic-meta"><span class="pic-from${img.from === "user" ? " user" : ""}">${esc(t(img.from === "user" ? "pictures.yours" : "pictures.session"))}</span>${img.at ? esc(ago(img.at)) : ""}</span></button>`;
  }
  function draw() {
    if (left) return;
    watcher.disconnect();
    const say = text => { body.innerHTML = `<p class="empty">${text}</p>`; };
    if (!list) return say(online() ? `<i class="spinner accent"></i> ${esc(t("pictures.loading"))}` : esc(t("session.offline")));
    if (list.state === "offline") return say(esc(t("session.offline")));
    if (list.state === "update") return say(esc(t("pictures.update", { name: nodeName })));
    if (list.state === "none") return say(esc(t("pictures.none")));
    if (list.state) return say(esc(t("pictures.failed")));
    if (!list.images.length) return say(esc(t("pictures.empty")));
    const top = body.scrollTop;
    body.innerHTML = `<div class="pic-grid">${list.images.map(tileHtml).join("")}</div>`;
    body.scrollTop = top;
    for (const tile of body.querySelectorAll(".pic")) {
      const img = list.images[Number(tile.dataset.i)];
      if (urls.has(img.key)) show(img.key, urls.get(img.key));
      else if (thumbByItself(img)) watcher.observe(tile);
    }
  }

  async function load() {
    if (asking || left) return;
    if (!online()) { if (!list) draw(); return; }
    asking = true;
    askedAt = Date.now();
    seenAt = item()?.updatedAt ?? -1;
    const next = await pics.list();
    asking = false;
    if (left) return;
    // The computer went while it was asked: what was listed before stays.
    if (next.state === "offline" && list && !list.state) return;
    const nextSig = sigOf(next);
    if (nextSig === sig) return;
    sig = nextSig;
    list = next;
    draw();
  }

  // A picture kept in the transcript is no file: it is read by its key. One a prompt only named is a file there.
  function open(img) {
    if (viewer && !viewer.closed) return;
    const done = { onClose: () => { viewer = null; } };
    if (img.key) {
      viewer = openViewer({ name: nameOf(img), sub: [img.bytes ? bytesText(img.bytes) : "", nodeName].filter(Boolean).join(" · "), path: img.path }, async () => {
        const pic = await pics.picture(img.key);
        if (!pic) throw failure("pictureGone");
        return { kind: "image", blob: new Blob([pic.bytes], { type: pic.type }) };
      }, done);
      return;
    }
    const name = img.name || baseName(img.path);
    viewer = openViewer({ name, sub: nodeName, path: img.path }, async opts => {
      if (kindOf(name) !== "image") throw failure("notPicture");
      const entry = await files.stat(img.path);
      if (entry.dir) throw failure("fileMissing");
      return files.preview(img.path, { name, size: entry.size }, opts);
    }, done);
  }
  body.addEventListener("click", e => {
    const tile = e.target.closest(".pic"), img = tile && list?.images[Number(tile.dataset.i)];
    if (img) open(img);
  });

  // The session moved on, or its computer came back: the list is asked again - not more often than every RELOAD_MS.
  let wasOnline = online();
  const off = store.on("change", () => {
    const up = online(), cameBack = up && !wasOnline;
    wasOnline = up;
    if (!up) { if (!list) draw(); return; }
    if (!cameBack && (item()?.updatedAt ?? -1) === seenAt && list) return;
    clearTimeout(timer);
    const wait = cameBack ? 0 : askedAt + RELOAD_MS - Date.now();
    if (wait <= 0) load(); else timer = setTimeout(load, wait);
  });
  draw();
  load();

  return () => {
    left = true;
    off();
    clearTimeout(timer);
    watcher.disconnect();
    thumbs.clear();
    viewer?.close();
    for (const url of urls.values()) if (url && url !== SIGN) URL.revokeObjectURL(url);
  };
}
