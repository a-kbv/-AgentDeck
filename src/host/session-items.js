// What a session left behind, for the panel beside its terminal: the pictures that were pasted into it and the ones
// it looked at, the files it wrote or changed, and the addresses that were named in it. All of it is read from the
// agent's own transcript (Claude Code's and Codex's JSONL), which keeps every line after a compaction and holds the
// pictures themselves as base64 - so nothing here depends on a pasted file still being on the disk. The one exception is
// a picture that was only named in a prompt by its path (a terminal that pastes a path, not the picture) and that the
// agent never opened: it is listed with no key, and shows for as long as its file is there.
//
// The transcript is read once from the start and after that only what was appended. A picture is remembered as where
// its line is (offset, length) and where in the line its block is, never as its bytes: image() reads that one line
// again. Claude Code's "api-request-blob" lines repeat every message and are skipped unparsed; a picture that comes
// twice (a message queued while the agent worked, a line kept by a compaction) is listed once. The files written by
// a Claude session's subagents are in transcripts of their own, beside the session's, and are read as well.
// Everything returned is the transcript's text: the page escapes it.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { readAt, lineChunks } = require("./file-chunks");
const { NOISE_PROMPT } = require("./session-preview");
const { findImagePaths, imageCandidates, isWholePath } = require("../shared/term-links");
// What is kept of each kind, and what an answer of items() and image() must look like to whoever draws it - this
// computer's window, another one's, a phone (shared/session-items-shape.js).
const { IMAGES_MAX, FILES_MAX, LINKS_MAX, IMAGE_BYTES_MAX, LINK_MAX, PATH_MAX, IMAGE_TYPES, KEY, shapeItems, shapeImage } = require("../shared/session-items-shape");

const LINE_BYTES_MAX = 4 * IMAGE_BYTES_MAX;                   // of a line a picture is listed from, and read from again
const LINK_TEXT_MAX = 1024 * 1024;                            // of a text that is looked through for addresses
const CACHE_MAX = 40;
const BLOB = Buffer.from('{"type":"api-request-blob"');
const WRITES = { Write: "write", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit" };
const URL_RE = /https?:\/\/[^\s<>"'`\x5c^{}|\[\]]+/g;
const CODEX_NOISE = /^\s*(<(environment_context|user_instructions|permissions|ide_context|turn_aborted|user_shell_command)|# AGENTS\.md instructions)/i;

const parse = s => { try { return JSON.parse(s); } catch { return null; } };
const time = v => (typeof v === "number" ? v : Date.parse(v) || 0);
const str = v => (typeof v === "string" ? v : "");
const baseName = p => p.split(/[\x5c/]/).pop() || p;

function newState() {
  return { offset: 0, images: [], seen: new Set(), files: new Map(), links: new Map(), tools: new Map(), pasted: [], subs: new Map(), named: new Map(), cwd: "" };
}
// ---------- what a line adds ----------
function addImage(st, at, from, type, data, key, name) {
  if (!IMAGE_TYPES.has(type) || typeof data !== "string" || !data || data.length > IMAGE_BYTES_MAX) return null;
  // A picture is listed only when image() will read its line again: the key's second part is the line's length.
  if (Number(key.split(".")[1]) > LINE_BYTES_MAX) return null;
  const hash = crypto.createHash("sha1").update(data).digest("base64");
  if (st.seen.has(hash)) return null;
  st.seen.add(hash);
  const img = { key, at, from, type, bytes: Math.floor(data.length * 3 / 4), path: str(name), name: name ? baseName(name) : "" };
  // The picture of a path the user named in a prompt is the user's, and stands for that path from now on.
  const named = name && st.named.get(pathKey(name));
  if (named) { img.from = "user"; img.at = named.at; const i = named.key === "" ? st.images.indexOf(named) : -1; if (i >= 0) st.images.splice(i, 1); st.named.set(pathKey(name), img); }
  st.images.push(img);
  if (st.images.length > IMAGES_MAX) st.images.shift();
  return img;
}
// A prompt's text that names pictures by their paths: each is listed as the user's, without a key, until the agent
// reads it (addImage). The paths are found as in a terminal's text (shared/term-links.js: in quotes with blanks, not
// inside a web address, not a file of another kind), and only one that says where the file is gets listed: a whole
// path, or one that stands on the folder the prompt was written in (cwd) when the transcript names that folder. A
// path of the network is never listed: opening it would ask a server the prompt chose.
const isNetPath = p => /^[\x5c/]{2}/.test(p);
const pathKey = p => p.replace(/\x5c/g, "/").toLowerCase();
function addNamed(st, text, at, cwd) {
  if (typeof text !== "string" || text.length > 20000) return;
  const folder = typeof cwd === "string" && cwd.length <= PATH_MAX && isWholePath(cwd) && !isNetPath(cwd) ? cwd : "";
  for (const found of findImagePaths(text)) {
    if (isNetPath(found.path)) continue;
    const p = isWholePath(found.path) ? found.path : folder ? imageCandidates(found.path, folder)[0] : "";
    if (!p || p.length > PATH_MAX || st.named.has(pathKey(p))) continue;
    const img = { key: "", at, from: "user", type: "", bytes: 0, path: p, name: baseName(p) };
    st.named.set(pathKey(p), img);
    st.images.push(img);
    if (st.images.length > IMAGES_MAX) st.images.shift();
    if (st.named.size > 2000) st.named.delete(st.named.keys().next().value);
  }
}
function addFile(st, file, op, at) {
  if (typeof file !== "string" || !file || file.length > 1024) return;
  const f = st.files.get(file);
  if (f) { f.at = Math.max(f.at, at); f.n++; st.files.delete(file); st.files.set(file, f); }
  else st.files.set(file, { path: file, name: baseName(file), op, at, n: 1 });
  if (st.files.size > FILES_MAX) st.files.delete(st.files.keys().next().value);
}
// The text is a transcript's - anyone's: only its first LINK_TEXT_MAX characters are looked through, a run longer
// than an address may be is passed over before anything is done with it, and the punctuation after an address is
// taken off from its end, one character at a time.
const AFTER_LINK = new Set(".,;:!?)*_~'\"");
function addLinks(st, text, from, at) {
  if (typeof text !== "string" || !text.includes("://")) return;
  for (const [m] of (text.length > LINK_TEXT_MAX ? text.slice(0, LINK_TEXT_MAX) : text).matchAll(URL_RE)) {
    if (m.length > LINK_MAX) continue;
    let end = m.length;
    while (end > 0 && AFTER_LINK.has(m[end - 1])) end--;
    const url = m.slice(0, end);
    if (url.length < 12) continue;
    try { if (!new URL(url).hostname) continue; } catch { continue; }
    const l = st.links.get(url);
    if (l) { l.at = Math.max(l.at, at); st.links.delete(url); st.links.set(url, l); }
    else st.links.set(url, { url, from, at });
    if (st.links.size > LINKS_MAX) st.links.delete(st.links.keys().next().value);
  }
}

// Claude Code. where: "<offset>.<length>" of the line; sub: a subagent's transcript, of which only the files count.
const PASTE_SOURCE = /^\[Image: source: (.+)\]$/;
function claudeLine(st, x, where, sub) {
  if (!x || x.isCompactSummary || (x.isSidechain && !sub)) return;
  const at = time(x.timestamp);
  if (x.type === "assistant") {
    for (const b of Array.isArray(x.message?.content) ? x.message.content : []) {
      if (b?.type === "text" && !sub) addLinks(st, b.text, "session", at);
      if (b?.type !== "tool_use") continue;
      const file = str(b.input?.file_path) || str(b.input?.notebook_path);
      if (WRITES[b.name]) addFile(st, file, WRITES[b.name], at);
      if (sub) continue;
      // What a later picture in this call's result is of: the file read, or the tool that took it.
      st.tools.set(b.id, file || "");
      if (st.tools.size > 4000) st.tools.delete(st.tools.keys().next().value);
      if (typeof b.input?.url === "string") addLinks(st, b.input.url, "session", at);
    }
    return;
  }
  if (sub) return;
  if (x.type === "attachment") {
    const p = x.attachment?.prompt;
    if (x.attachment?.type !== "queued_command" || !Array.isArray(p)) return;
    p.forEach((b, i) => {
      if (b?.type === "text") addLinks(st, b.text, "user", at);
      if (b?.type === "image") addImage(st, at, "user", b.source?.media_type, b.source?.data, `${where}.a.${i}`, "");
    });
    return;
  }
  if (x.type !== "user") return;
  const c = x.message?.content;
  const human = !x.origin || x.origin.kind === "human";
  if (typeof c === "string") { if (human && !x.isMeta && !NOISE_PROMPT.test(c)) { addLinks(st, c, "user", at); addNamed(st, c, at, x.cwd); } return; }
  if (!Array.isArray(c)) return;
  // The line after a prompt with pasted pictures names the files they came from, in their order.
  if (x.isMeta) {
    for (const b of c) {
      const m = b?.type === "text" && str(b.text).length <= PATH_MAX + 64 && PASTE_SOURCE.exec(str(b.text).trim()), img = m && st.pasted.shift();
      if (img) { img.path = m[1]; img.name = baseName(m[1]); }
    }
    return;
  }
  const pasted = [];
  c.forEach((b, i) => {
    if (b?.type === "text") { if (human && !NOISE_PROMPT.test(b.text)) { addLinks(st, b.text, "user", at); addNamed(st, b.text, at, x.cwd); } }
    else if (b?.type === "image") { const img = addImage(st, at, "user", b.source?.media_type, b.source?.data, `${where}.m.${i}`, ""); if (img) pasted.push(img); }
    else if (b?.type === "tool_result" && Array.isArray(b.content)) {
      b.content.forEach((r, j) => {
        if (r?.type === "image") addImage(st, at, "session", r.source?.media_type, r.source?.data, `${where}.r.${i}.${j}`, st.tools.get(b.tool_use_id) || "");
      });
    }
  });
  if (pasted.length) st.pasted = pasted;
}
function claudeBlock(x, kind, i, j) {
  const b = kind === "a" ? x?.attachment?.prompt?.[i] : kind === "m" ? x?.message?.content?.[i] : x?.message?.content?.[i]?.content?.[j];
  return b?.type === "image" ? { type: b.source?.media_type, data: b.source?.data } : null;
}

// Codex: a pasted picture is an input_image of a user message (a data: address), after a text that names its file;
// a picture a tool returned is one in a call's output. Files come from the patches that were applied.
const DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,/;
const CODEX_PATH = /<image name=\[[^\]]*\] path="([^"]+)">/;
function codexPicture(b) {
  const m = b?.type === "input_image" && typeof b.image_url === "string" ? DATA_URL.exec(b.image_url.slice(0, 80)) : null;
  return m ? { type: m[1], data: b.image_url.slice(m[0].length) } : null;
}
function codexLine(st, x, where) {
  const p = x?.payload;
  if (!p) return;
  const at = time(x.timestamp);
  // The folder the session works in, said at its start and again with every turn: a prompt's paths stand on it.
  if (x.type === "session_meta" || x.type === "turn_context") { if (typeof p.cwd === "string") st.cwd = p.cwd; return; }
  if (x.type === "event_msg") {
    if (p.type === "user_message") { addLinks(st, p.message, "user", at); addNamed(st, p.message, at, st.cwd); }
    else if (p.type === "agent_message") addLinks(st, p.message, "session", at);
    else if (p.type === "patch_apply_end" && p.success !== false && p.changes && typeof p.changes === "object") {
      for (const [file, change] of Object.entries(p.changes)) if (change?.type !== "delete") addFile(st, file, change?.type === "add" ? "write" : "edit", at);
    }
    return;
  }
  if (x.type !== "response_item") return;
  if (p.type === "message" && Array.isArray(p.content)) {
    let named = "";
    p.content.forEach((b, i) => {
      if (b?.type === "input_text" || b?.type === "output_text") {
        // The line that names a pasted picture's file is that and no more: a long text is not searched for one.
        const m = str(b.text).length <= PATH_MAX + 256 ? CODEX_PATH.exec(str(b.text)) : null;
        if (m) named = m[1];
        else if (!CODEX_NOISE.test(str(b.text))) addLinks(st, b.text, p.role === "user" ? "user" : "session", at);
        return;
      }
      const pic = codexPicture(b);
      if (pic) addImage(st, at, p.role === "user" ? "user" : "session", pic.type, pic.data, `${where}.c.${i}`, named);
      named = "";
    });
  } else if (Array.isArray(p.output)) {
    p.output.forEach((b, i) => { const pic = codexPicture(b); if (pic) addImage(st, at, "session", pic.type, pic.data, `${where}.o.${i}`, ""); });
  }
}
function codexBlock(x, kind, i) {
  return codexPicture(kind === "c" ? x?.payload?.content?.[i] : x?.payload?.output?.[i]);
}

// ---------- reading ----------
// The complete lines of file from `from` on, each given to line(buffer, offset); -> where the next reading starts.
async function readLines(file, from, line) {
  const fh = await fs.promises.open(file, "r");
  try {
    const { size } = await fh.stat();
    let pos = from > size ? 0 : from;
    for await (const chunk of lineChunks(fh, pos, size)) {
      for (let a = 0; a < chunk.length;) {
        const nl = chunk.indexOf(10, a);
        if (nl > a) line(chunk.subarray(a, nl), pos + a);
        a = nl + 1;
      }
      pos += chunk.length;
    }
    return pos;
  } finally { await fh.close(); }
}
const isBlob = buf => buf.length > BLOB.length && buf.compare(BLOB, 0, BLOB.length, 0, BLOB.length) === 0;

async function subagentFiles(file) {
  const dir = path.join(file.slice(0, -".jsonl".length), "subagents");
  try { return (await fs.promises.readdir(dir)).filter(f => f.endsWith(".jsonl")).map(f => path.join(dir, f)); } catch { return []; }
}
const cache = new Map();   // transcript -> state
const pending = new Map();
async function read(agent, file) {
  const size = (await fs.promises.stat(file)).size;
  let st = cache.get(file);
  if (!st || size < st.offset) st = newState(); // rewritten, not appended to
  cache.delete(file);
  cache.set(file, st);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  const add = agent === "Codex" ? codexLine : claudeLine;
  if (size > st.offset) {
    st.offset = await readLines(file, st.offset, (buf, at) => {
      if (!isBlob(buf)) add(st, parse(buf.toString("utf8")), `${at}.${buf.length}`, false);
    });
  }
  if (agent === "Claude") {
    for (const sub of await subagentFiles(file)) {
      // Only a line that calls a tool can name a written file: the rest is not parsed.
      st.subs.set(sub, await readLines(sub, st.subs.get(sub) || 0, buf => {
        if (!isBlob(buf) && buf.includes('"tool_use"')) claudeLine(st, parse(buf.toString("utf8")), "", true);
      }).catch(() => st.subs.get(sub) || 0));
    }
  }
  return st;
}
const newest = list => list.sort((a, b) => b.at - a.at);

// session: { agent, id, file } as the scan found it. -> { images, files, links }, newest first, or null when the
// agent keeps no transcript that can be read this way (OpenCode) or there is none yet.
function items(session) {
  if (!session?.file || (session.agent !== "Claude" && session.agent !== "Codex")) return Promise.resolve(null);
  const key = session.file;
  if (pending.has(key)) return pending.get(key);
  const job = read(session.agent, session.file).then(st => ({
    images: newest(st.images.map(i => ({ ...i }))),
    files: newest([...st.files.values()].map(f => ({ ...f }))),
    links: newest([...st.links.values()].map(l => ({ ...l })))
  }), e => { if (e?.code === "ENOENT") return null; throw e; }).finally(() => pending.delete(key));
  pending.set(key, job);
  return job;
}
// One picture of items(): key as it was listed. -> { type, data } (data: base64), or null when the line is no
// longer that picture (the transcript was rewritten).
async function image(session, key) {
  const m = KEY.exec(str(key));
  if (!m || !session?.file || (session.agent !== "Claude" && session.agent !== "Codex")) return null;
  // The key is the caller's word: memory is taken only for a line that items() could have listed a picture from,
  // and that is in the transcript as it is now.
  const from = Number(m[1]), len = Number(m[2]);
  if (len > LINE_BYTES_MAX) return null;
  let buf;
  const fh = await fs.promises.open(session.file, "r").catch(() => null);
  if (!fh) return null;
  try {
    if (from + len > (await fh.stat()).size) return null;
    buf = await readAt(fh, from, len);
  } finally { await fh.close(); }
  const x = parse(buf.toString("utf8"));
  const b = session.agent === "Codex" ? codexBlock(x, m[3], Number(m[4])) : claudeBlock(x, m[3], Number(m[4]), Number(m[5] || 0));
  return b && IMAGE_TYPES.has(b.type) && typeof b.data === "string" && b.data.length <= IMAGE_BYTES_MAX ? { type: b.type, data: b.data } : null;
}

module.exports = { items, image, shapeItems, shapeImage, _test: { cache, addLinks, newState } };
