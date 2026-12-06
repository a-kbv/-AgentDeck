// What a session left behind (host/session-items.js), as whoever draws it may take it: the limits the host keeps to,
// and the shape of its two answers - the lists, and one picture. The answer is this computer's own or, over a link,
// another one's, whose word is not taken for its shape; so the desktop's main process (main.js) and the phone
// (mobile/src/session-pictures.js) put it through here before any of it reaches a page. Pure; a module for the host,
// the tests and the phone's bundle - so it is kept where the headless host's files are.
const IMAGES_MAX = 400, FILES_MAX = 2000, LINKS_MAX = 1000;   // the newest are kept
const IMAGE_BYTES_MAX = 24 * 1024 * 1024;                     // of one picture's base64
const LINK_MAX = 2000;                                        // of one address
const PATH_MAX = 1024, NAME_MAX = 260;
// Only pictures a page may draw from a data: address without running anything (no SVG).
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
// A listed picture's key: "<offset>.<length>" of its line in the transcript, and where in the line its block is.
const KEY = /^(\d{1,15})\.(\d{1,9})\.([amrco])\.(\d{1,6})(?:\.(\d{1,6}))?$/;

const str = v => (typeof v === "string" ? v : "");
const baseName = p => p.split(/[\x5c/]/).pop() || p;
const text = (v, max) => str(v).slice(0, max);
const count = v => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const whose = v => (v === "user" ? "user" : "session");
const list = (v, max, item) => v.slice(0, max).map(x => (x && typeof x === "object" ? item(x) : null)).filter(Boolean);

// An answer of items() as the page may draw it, whoever gave it: null (nothing to read), { error: "offline" |
// "update" | "failed" }, or the three lists, each no longer than the host keeps and each item with the known fields
// alone, of their types and lengths.
function shapeItems(r) {
  if (r === null || r === undefined) return null;
  if (typeof r !== "object") return { error: "failed" };
  if (r.error) return { error: r.error === "offline" || r.error === "update" ? r.error : "failed" };
  if (![r.images, r.files, r.links].every(Array.isArray)) return { error: "failed" };
  return {
    images: list(r.images, IMAGES_MAX, x => {
      const key = KEY.test(str(x.key)) ? x.key : "", path = text(x.path, PATH_MAX);
      if (!key && !path) return null;
      return { key, at: count(x.at), from: whose(x.from), type: IMAGE_TYPES.has(x.type) ? x.type : "", bytes: count(x.bytes), path, name: text(x.name, NAME_MAX) };
    }),
    files: list(r.files, FILES_MAX, x => {
      const path = text(x.path, PATH_MAX);
      return path ? { path, name: text(x.name, NAME_MAX) || baseName(path), op: x.op === "write" ? "write" : "edit", at: count(x.at), n: Math.max(1, count(x.n)) } : null;
    }),
    links: list(r.links, LINKS_MAX, x => {
      const url = str(x.url);
      if (url.length > LINK_MAX || !/^https?:\/\//i.test(url)) return null;
      try { if (!new URL(url).hostname) return null; } catch { return null; }
      return { url, from: whose(x.from), at: count(x.at) };
    })
  };
}
// One picture of image(), { type, data (base64) }, when it is a picture a page may draw - else null.
function shapePicture(r) {
  const ok = r && typeof r === "object" && IMAGE_TYPES.has(r.type) && typeof r.data === "string" && r.data.length <= IMAGE_BYTES_MAX && /^[A-Za-z0-9+/]*={0,2}$/.test(r.data);
  return ok ? { type: r.type, data: r.data } : null;
}
// The same as the page's data: address, or "" when the answer is not such a picture.
function shapeImage(r) {
  const pic = shapePicture(r);
  return pic ? `data:${pic.type};base64,${pic.data}` : "";
}

if (typeof module === "object" && module.exports) {
  module.exports = { IMAGES_MAX, FILES_MAX, LINKS_MAX, IMAGE_BYTES_MAX, LINK_MAX, PATH_MAX, NAME_MAX, IMAGE_TYPES, KEY, shapeItems, shapePicture, shapeImage };
}
