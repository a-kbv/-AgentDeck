// A picture's path in a terminal's text (workspace-ui.js makes it a link that opens the picture): where such paths
// are in a line, and which whole paths of the terminal's computer one of them may mean; at the end, how the line a
// row is part of is read from xterm's buffer. Pure; a classic script of the manager's page, and a module for the
// tests, for the host, which finds the pictures a prompt names in the same way (host/session-items.js) - so it is
// kept where the headless host's files are - and for the phone, where a tap on such a path shows the picture too
// (mobile/src/term-pictures.js).
//
// An agent seldom writes the whole path. It names a folder once ("The pictures are in .ai/shots/:") and then the
// files alone, and it may work in another folder than the terminal started in (a worktree it names somewhere near).
// So a path that is not whole is tried in the terminal's folder first, and then with the folders the lines around it
// name - the nearest first, and only a few: each try is a question to that computer.
const TERM_IMAGE_EXT = "png|jpe?g|gif|webp|bmp";
// Where a picture's extension stands in a word; what follows it decides whether the path ends there.
const TERM_IMAGE_AT = new RegExp(String.raw`\.(?:${TERM_IMAGE_EXT})`, "gi");
// What stands in quotes, or a word up to a blank or a quote. Every hovered row goes through this, so a line is read
// once: no part of it is tried again from each of its characters.
const TERM_IMAGE_SPAN = /"([^"]*)"|'([^']*)'|[^\s"'`<>|]+/g;
// The parts of a word that may be a path each: brackets, "*", "?", "," and ";" stand between them.
const TERM_IMAGE_PIECE = /[^*?()[\]{},;]+/g;
const TERM_PATH_MAX = 1024;  // a longer word is no path, whatever it ends with
// A word of a line, or what stands in quotes: a folder's path with blanks in it is written so ("D:\My Projects\app").
const TERM_PATH_WORD = /"([^"]+)"|'([^']+)'|[^\s"'`<>|*?()[\]{},;]+/g;
const TERM_CANDIDATES = 8;   // whole paths asked about for one click
const TERM_FOLDERS = 6;      // folders taken from the picture's own line and the lines around
// Of those, the most the picture's own line gives. It is read first, and a line that names many files ("changed
// src/a/x.js, src/b/y.js, ... and proof.png") would else take every place: the folder that a line above names for the
// picture would not be tried at all.
const TERM_OWN_FOLDERS = 3;

const isImagePath = p => new RegExp(String.raw`\.(?:${TERM_IMAGE_EXT})$`, "i").test(p);
// A whole path: a drive's (D:\x, D:/x), a root's (/x) or the home's (~, ~/x).
const isWholePath = p => /^(?:[A-Za-z]:[\\/]|\/|~(?:[\\/]|$))/.test(p);
const isUrl = p => /^[a-z][a-z0-9+.-]*:\/\//i.test(p);

// Where a web address starts in a word (-1: nowhere). What follows to the word's end is the address's own - its
// folders, its "?name=shot.png" - and no file of the terminal's computer. A file: address is a path, and is none.
function webAddressAt(word) {
  const www = word.search(/(?:^|[([{=,;:@])www\./i), at = word.indexOf("://");
  let from = at;
  while (from > 0 && /[A-Za-z0-9+.-]/.test(word[from - 1])) from--;
  while (from < at && !/[A-Za-z]/.test(word[from])) from++;
  const scheme = at > 0 && from < at && !/^file$/i.test(word.slice(from, at)) ? from : -1;
  const host = www < 0 ? -1 : www + (/^w/i.test(word[www]) ? 0 : 1);
  return scheme < 0 ? host : host < 0 ? scheme : Math.min(scheme, host);
}

// raw, which stands at `start` of the whole text, is a picture's path once a file: address and the "@" of a mention
// are taken off it.
function addImagePath(out, raw, start) {
  let path = raw.replace(/^@/, "");
  if (/^file:\/\//i.test(path)) {
    // A path written as an address: "%20" is a blank, and so on for any character.
    path = path.replace(/^file:\/\/(?:localhost)?/i, "").replace(/^\/([A-Za-z]:[\\/])/, "$1");
    try { path = decodeURIComponent(path); } catch {}
  } else if (isUrl(path)) return;
  if (!path.replace(/[\\/.]/g, "").length) return;
  out.push({ start, end: start + raw.length, path });
}

// The pictures' paths in one word, which is at base of the whole text.
function findInWord(word, base, out) {
  if (word.length > TERM_PATH_MAX) return;
  const web = webAddressAt(word);
  for (const m of (web < 0 ? word : word.slice(0, web)).matchAll(TERM_IMAGE_PIECE)) {
    const piece = m[0];
    // The path ends with the last extension that the piece's end, a ":" ("a.png:12:3"), a "!" or a sentence's full
    // stop follows: "a.png.bak" and "a.pngx" are other files.
    let end = 0, ext = 0;
    for (const e of piece.matchAll(TERM_IMAGE_AT)) {
      const next = e.index + e[0].length;
      if (next === piece.length || piece[next] === ":" || piece[next] === "!" || (piece[next] === "." && next + 1 === piece.length)) { end = next; ext = e[0].length; }
    }
    if (!end) continue;
    // An option's or a variable's value ("--out=shots/a.png"): the path is what follows the "=".
    const from = isWholePath(piece) || /^@?file:\/\//i.test(piece) ? 0 : piece.lastIndexOf("=", end) + 1;
    if (end - from > ext) addImagePath(out, piece.slice(from, end), base + m.index + from);
  }
}

function findInText(text, base, out) {
  for (const m of text.matchAll(TERM_IMAGE_SPAN)) {
    const quoted = m[1] ?? m[2];
    if (quoted === undefined) { findInWord(m[0], base + m.index, out); continue; }
    // In quotes: one path when it reads as one (whole, from "." on, or without a blank), else the words of a
    // sentence, as any others ("saved to shots/a.png").
    const one = quoted.length <= TERM_PATH_MAX && isImagePath(quoted) && (isWholePath(quoted) || /^\.{1,2}[\\/]/.test(quoted) || !/\s/.test(quoted));
    if (one && webAddressAt(quoted) < 0) addImagePath(out, quoted, base + m.index + 1);
    else if (!one) findInText(quoted, base + m.index + 1, out);
  }
}

// -> [{ start, end, path }]: the pictures' paths in `text`; start and end are where the path itself is (without its
// quotes), path is it as a path (a file: address and the "@" of a mention taken off).
function findImagePaths(text) {
  const out = [];
  findInText(String(text), 0, out);
  return out;
}

// The folders the lines name, in the lines' order (give them the nearest line first): whole paths, and ones that
// read as a folder of the project (".ai/shots/", "docs/img/a.png" -> its folder). A word such as "and/or" is none.
// most: how many are taken.
function findFolders(lines, most = TERM_FOLDERS) {
  const out = [];
  for (const line of lines) {
    for (const m of String(line).matchAll(TERM_PATH_WORD)) {
      if (out.length >= most) return out;
      // In quotes: one path when it reads as one (whole, or from "." on), else the words of a sentence, as any others.
      const quoted = m[1] ?? m[2];
      if (quoted !== undefined && !(quoted.length <= 260 && (isWholePath(quoted) || /^\.{1,2}[\\/]/.test(quoted)))) {
        for (const f of findFolders([quoted], most)) if (out.length < most && !out.includes(f)) out.push(f);
        continue;
      }
      let p = (quoted ?? m[0]).replace(/^@/, "").replace(/[:.!]+$/, "");
      if (!/[\\/]/.test(p) || isUrl(p)) continue;
      const whole = isWholePath(p), parts = p.split(/[\\/]/).filter(Boolean);
      if (!whole && !/^\./.test(p) && !/[\\/]$/.test(p) && parts.length < 3) continue;
      // A file's name at its end: the folder it is in.
      if (/\.[A-Za-z0-9]{1,5}$/.test(parts.at(-1) || "") && !/[\\/]$/.test(p)) p = p.replace(/[\\/][^\\/]*$/, "") || (p.startsWith("/") ? "/" : "");
      p = p.length > 1 && !/^[A-Za-z]:[\\/]$/.test(p) ? p.replace(/[\\/]+$/, "") : p;
      if (p && p !== "." && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

// -> the whole paths `path` may mean on a computer whose terminal started in `cwd`, the likeliest first. near: the
// lines around the path, the nearest first. own: the path's own line without the path, when the caller has it - its
// folders come before those of the lines around ("in shots/qa/: a.png, b.png"), and are only a part of them all.
function imageCandidates(path, cwd, near = [], own = "") {
  if (isWholePath(path)) return [path];
  const sep = /^[A-Za-z]:/.test(cwd) || cwd.includes("\\") ? "\\" : "/";
  const join = (base, rel) => `${base.replace(/[\\/]+$/, "")}${sep}${rel.replace(/^(?:\.[\\/])+/, "").replace(/^[\\/]+/, "").replace(/[\\/]/g, sep)}`;
  const mine = own ? findFolders([own], TERM_OWN_FOLDERS) : [];
  const folders = [...mine, ...findFolders(near).filter(f => !mine.includes(f))].slice(0, TERM_FOLDERS);
  const whole = folders.filter(isWholePath), inside = folders.filter(f => !isWholePath(f));
  const out = [];
  const add = p => { if (out.length < TERM_CANDIDATES && !out.includes(p)) out.push(p); };
  if (cwd) add(join(cwd, path));
  for (const f of folders) {
    if (isWholePath(f)) add(join(f, path));
    else if (cwd) add(join(join(cwd, f), path));
  }
  for (const w of whole) for (const f of inside) add(join(join(w, f), path));
  return out;
}

// ---------- a terminal's buffer (xterm's): the line a row is part of, and the lines around it ----------
// For the desktop's panes (workspace-ui.js) and the phone's terminal (mobile/src/term-pictures.js) alike: the phone
// draws the terminal at the host's size, so its rows are wrapped and painted as the desktop's are.
const TERM_IMAGE_ROWS = 20;               // rows one wrapped line may take here
const TERM_IMAGE_NEAR = { above: 40, below: 15 };
// Paths that are certainly not there; any other answer (offline, a computer without "Files") is said as it is.
const TERM_IMAGE_ABSENT = new Set(["fileMissing", "notFile", "notFolder", "folderNotAbsolute", "invalidData", "networkPath", "fileDenied"]);
// Whether the buffer's row goes on from the one above: it has the terminal's mark of a wrapped row, and the last cell
// of the row above holds something. The mark alone is not enough: a program that paints the whole screen (Claude
// Code's full-screen view) writes new text over a row and leaves the mark of what was wrapped there before. A row the
// terminal really wrapped is full to its last column, and a row painted anew ends in cells that were erased or never
// written, so the test is that cell's code: none for an erased or untouched cell, while a blank that was written has
// one, as any character - a wrapped path with a blank at the row's end stays one line. A real wrap leaves that cell
// empty in one case only: a wide character that did not fit went to the next row whole, which is then seen by the
// row beginning with a wide character after a written cell.
// The limit: a painted row that is written to its last column (a frame, text padded with written blanks) still joins
// the marked row under it. A folder it names is then found as one of the picture's own line.
function isTermRowJoined(buf, row) {
  const line = buf.getLine(row), above = row > 0 ? buf.getLine(row - 1) : null;
  if (!line?.isWrapped || !above) return false;
  // No width: the second half of a wide character, which has no code of its own.
  const written = x => { const cell = above.getCell(x); return Boolean(cell && (!cell.getWidth() || cell.getCode())); };
  return written(above.length - 1) || (line.getCell(0)?.getWidth() === 2 && written(above.length - 2));
}
// The line the buffer's row `row` (from 0) is part of: its text, and for each character the row and the columns of
// its cell (a wide character takes two, so the text's offsets are not columns).
function readTermLine(term, row) {
  const buf = term.buffer.active;
  let first = row, last = row;
  while (first > 0 && row - first < TERM_IMAGE_ROWS && isTermRowJoined(buf, first)) first--;
  while (last - row < TERM_IMAGE_ROWS && isTermRowJoined(buf, last + 1)) last++;
  let text = "";
  const cells = [];
  for (let r = first; r <= last; r++) {
    const line = buf.getLine(r);
    for (let x = 0; line && x < line.length; x++) {
      const cell = line.getCell(x), width = cell?.getWidth();
      if (!width) continue;
      const chars = cell.getChars() || " ";
      text += chars;
      for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, end: x + width, y: r + 1 });
    }
  }
  return { text, cells, first, last };
}
// The lines around the rows first..last, the nearest first. A line the terminal wrapped is one line here too: a long
// path that goes on in the next row is a whole path.
function readTermNear(term, first, last) {
  const buf = term.buffer.active, lines = [];
  let from = Math.max(0, first - TERM_IMAGE_NEAR.above);
  for (let n = 0; from > 0 && n < TERM_IMAGE_ROWS && isTermRowJoined(buf, from); n++) from--;
  for (let r = from; r <= last + TERM_IMAGE_NEAR.below + TERM_IMAGE_ROWS; r++) {
    const line = buf.getLine(r);
    if (!line) break;
    const text = line.translateToString(!isTermRowJoined(buf, r + 1));
    if (isTermRowJoined(buf, r) && lines.length) lines.at(-1).text += text;
    else if (r > last + TERM_IMAGE_NEAR.below) break;
    else lines.push({ text, row: r });
  }
  const away = l => (l.row < first ? first - l.row : l.row - last);
  return lines.filter(l => (l.row < first || l.row > last) && l.text.trim()).sort((a, b) => away(a) - away(b)).map(l => l.text);
}

if (typeof module === "object" && module.exports) {
  module.exports = { findImagePaths, findFolders, imageCandidates, isImagePath, isWholePath, isTermRowJoined, readTermLine, readTermNear, TERM_IMAGE_ABSENT };
}
