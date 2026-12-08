// A picture on its way to a computer (the terminal's "Send a picture"): a phone's photo is several megabytes and
// several thousand pixels wide, more than an agent needs and slow over a mobile link, so a large one is drawn
// smaller and saved as JPEG here first. What a host takes is 10 MB (src/host/paste.js); what leaves here is a few
// hundred kilobytes.
const MAX_SIDE = 2000;           // px on the longer side
const QUALITY = 0.85;            // of the JPEG
const KEEP_BYTES = 1024 * 1024;  // a picture this small, no wider than MAX_SIDE and of a kind agents read goes as it is
const AS_IT_IS = /^image\/(png|jpeg|webp|gif)$/;

// The size a picture of w x h is drawn at: its longer side at most `max`, never enlarged.
export function fitSize(w, h, max = MAX_SIDE) {
  const k = Math.min(1, max / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), k };
}
// The name a picture is saved under on the computer: its own, with the extension of what it became.
export function pictureName(name, jpeg, now = Date.now()) {
  const base = String(name || "").split(/[\\/]/).pop().replace(/\.[^.]*$/, "") || `picture-${now}`;
  const ext = jpeg ? "jpg" : (String(name || "").match(/\.([a-z0-9]+)$/i)?.[1] || "png").toLowerCase();
  return `${base}.${ext}`;
}

// file: a File from an <input type="file">. -> { blob, name }: the file itself when it is small enough already,
// else a smaller JPEG of it. A file the WebView cannot draw (not a picture, or a format it does not know) is refused.
export async function shrink(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw Object.assign(new Error("not a picture"), { code: "notPicture" }); }
  try {
    const size = fitSize(bmp.width, bmp.height);
    if (size.k === 1 && file.size <= KEEP_BYTES && AS_IT_IS.test(file.type)) return { blob: file, name: pictureName(file.name, false) };
    const canvas = document.createElement("canvas");
    canvas.width = size.w;
    canvas.height = size.h;
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff"; // JPEG has no transparency: what was clear is white, not black
    g.fillRect(0, 0, size.w, size.h);
    g.drawImage(bmp, 0, 0, size.w, size.h);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", QUALITY));
    if (!blob) throw Object.assign(new Error("not a picture"), { code: "notPicture" });
    return { blob, name: pictureName(file.name, true) };
  } finally { bmp.close?.(); }
}

// A picture is capped by its bytes, and a few bytes can stand for a great many pixels: one of more than this is not
// drawn (64 megapixels are 256 MB once decoded - above any phone camera's photo).
export const IMAGE_PIXELS = 64e6;
// The pixels a picture's file says it has, read from its first bytes - before anything is decoded (a small PNG can
// say it is 30000 x 30000). bytes: a Uint8Array of the file, or of its start. -> { w, h }, or null for what is not a
// PNG, JPEG, GIF or WebP, or is cut short of where the size stands.
export function pictureSize(bytes) {
  const b = bytes, n = b?.length || 0;
  const be16 = i => (b[i] << 8) | b[i + 1], le16 = i => b[i] | (b[i + 1] << 8), le24 = i => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const be32 = i => b[i] * 0x1000000 + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
  const is = (i, s) => i + s.length <= n && [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  const size = (w, h) => (w > 0 && h > 0 ? { w, h } : null);
  if (n >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && is(12, "IHDR")) return size(be32(16), be32(20));
  if (n >= 10 && (is(0, "GIF87a") || is(0, "GIF89a"))) return size(le16(6), le16(8));
  if (n >= 30 && is(0, "RIFF") && is(8, "WEBP")) {
    if (is(12, "VP8X")) return size(1 + le24(24), 1 + le24(27));
    if (is(12, "VP8L") && b[20] === 0x2f) return size(1 + (((b[22] & 0x3f) << 8) | b[21]), 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | (b[22] >> 6)));
    if (is(12, "VP8 ") && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return size(le16(26) & 0x3fff, le16(28) & 0x3fff);
    return null;
  }
  if (n >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // The segments one after another, to the frame's header (SOF0-15, which are not the tables DHT, JPG and DAC).
    for (let i = 2; i + 3 < n;) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
      if (m === 0xd9 || m === 0xda) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return i + 8 < n ? size(be16(i + 7), be16(i + 5)) : null;
      i += 2 + be16(i + 2);
    }
  }
  return null;
}
// May it be drawn: its size is known and within what is drawn.
export const drawable = bytes => { const s = pictureSize(bytes); return Boolean(s) && s.w * s.h <= IMAGE_PIXELS; };

// A picture made small for a list (the session's pictures, screens/pictures.js): its longer side at most `side` px,
// as a JPEG over the viewer's dark ground where it was clear. -> a Blob; a picture the WebView cannot draw rejects.
// The picture is decoded whole for it: the caller looks at its size first (drawable).
export async function thumbnail(blob, side = 360) {
  const bmp = await createImageBitmap(blob);
  try {
    const size = fitSize(bmp.width, bmp.height, side);
    const canvas = document.createElement("canvas");
    canvas.width = size.w;
    canvas.height = size.h;
    const g = canvas.getContext("2d");
    g.fillStyle = "#090b10";
    g.fillRect(0, 0, size.w, size.h);
    g.drawImage(bmp, 0, 0, size.w, size.h);
    const out = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.8));
    if (!out) throw Object.assign(new Error("not a picture"), { code: "notPicture" });
    return out;
  } finally { bmp.close?.(); }
}

// A blob's bytes as base64 (what files.put takes).
export function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(",") + 1));
    r.onerror = () => reject(r.error || new Error("read failed"));
    r.readAsDataURL(blob);
  });
}

// "640 KB", "1.2 MB".
export const sizeText = bytes => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
