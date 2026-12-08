// Pictures on the phone: a tap on a picture's path in a terminal's text (mobile/src/term-pictures.js) and the
// pictures of a session (mobile/src/session-pictures.js). What this pins:
//   * pictureAt: the path under a tapped cell - anywhere on it, a cell beside it in its row within the reach and no
//     further, never a word that is no picture's path; a path the terminal wrapped over two rows is one path from
//     either row; a wide character before it (two cells) does not shift where it is; with it come the path's own
//     line without it and the lines around, the nearest first - what the paths asked about are made of;
//   * candidates and locate: the paths are asked about in order and no further than the first that is a file; a
//     folder of that name is no picture; "not there" goes on to the next, any other failure is the answer for all
//     of them; once the user went on nothing more is asked and nothing opens;
//   * listOf: another computer's answer is shaped before it is drawn - nothing to read, an older AgentDeck, offline,
//     an answer that is no list; only the known fields of a picture get through;
//   * thumbByItself: a thumbnail is asked for by itself only for a picture kept in the transcript and small enough;
//   * createQueue: one request at a time, the one asked for last first; one that left the view before its turn is
//     given up; a result is kept, a failure is asked for anew;
//   * createSessionPictures: a picture is taken only as a picture a page may draw (no SVG, base64 alone), comes as
//     bytes, and is not asked for twice - neither once it came nor while it is on its way.
// The lines are xterm's own: a terminal that is written to and never opened, as in test-mobile-select.js.
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

globalThis.self = globalThis; // xterm's bundle asks for the page's global
const { Terminal } = require("@xterm/xterm");
const { Unicode11Addon } = require("@xterm/addon-unicode11");

const src = p => pathToFileURL(path.join(__dirname, "../mobile/src", p)).href;
async function termOf(data, cols, rows = 8) {
  const term = new Terminal({ cols, rows, scrollback: 50, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  await new Promise(done => term.write(data, done));
  return term;
}
const rejects = async (job, code, why) => assert.equal(await job.then(() => "", e => e?.code), code, why);

(async () => {
  const { pictureAt, candidates, locate } = await import(src("term-pictures.js"));
  const { listOf, sigOf, thumbByItself, createQueue, createSessionPictures, canList, THUMB_MAX_BYTES } = await import(src("session-pictures.js"));
  const at = (col, row) => ({ col, row });

  // ---------- pictureAt ----------
  //                        0         1         2         3
  //                        0123456789012345678901234567890123456789
  let term = await termOf("The shots are in .ai/shots/:\r\n\r\nSaved login.png and menu.jpg today\r\nNothing here", 40);
  assert.equal(pictureAt(term, at(0, 2)), null, "a word that is no path");
  assert.equal(pictureAt(term, at(3, 3)), null, "a line without pictures");
  assert.equal(pictureAt(term, at(6, 2)).path, "login.png", "the path's first cell");
  assert.equal(pictureAt(term, at(14, 2)).path, "login.png", "its last cell");
  assert.equal(pictureAt(term, at(15, 2)), null, "the blank after it, with no reach");
  assert.equal(pictureAt(term, at(15, 2), 1).path, "login.png", "one cell beside it, within the reach");
  assert.equal(pictureAt(term, at(5, 2), 1).path, "login.png", "one cell before it");
  assert.equal(pictureAt(term, at(17, 2), 1), null, "further than the reach from either path");
  assert.equal(pictureAt(term, at(19, 2), 1).path, "menu.jpg", "the blank before the next path is that path's");
  assert.equal(pictureAt(term, at(6, 1), 1), null, "the row above is not the path's row");
  let hit = pictureAt(term, at(8, 2));
  assert.equal(hit.own.trimEnd(), "Saved   and menu.jpg today", "the path's own line, without it (and with the row's blank cells)");
  assert.deepEqual(hit.near, ["Nothing here", "The shots are in .ai/shots/:"], "the lines around, the nearest first, the blank one left out");
  assert.deepEqual(candidates(hit, "D:\\Work\\app").slice(0, 2), ["D:\\Work\\app\\login.png", "D:\\Work\\app\\.ai\\shots\\login.png"], "the terminal's folder, then the folder the lines name");
  assert.deepEqual(candidates({ path: "/tmp/a.png", near: [], own: "" }, "/home/me"), ["/tmp/a.png"], "a whole path is asked about as it is");

  // A path the terminal wrapped: one path, from either of its rows.
  term = await termOf("see D:\\Work\\app\\shots\\after.png now", 20);
  assert.equal(pictureAt(term, at(6, 0)).path, "D:\\Work\\app\\shots\\after.png");
  assert.equal(pictureAt(term, at(2, 1)).path, "D:\\Work\\app\\shots\\after.png", "its second row");
  assert.equal(pictureAt(term, at(11, 1)), null, "the word after it on the second row");
  // A wide character before the path takes two cells: the path is where it is drawn.
  term = await termOf("✅ a.png", 20);
  assert.equal(pictureAt(term, at(2, 0)), null, "the blank after the wide character");
  assert.equal(pictureAt(term, at(3, 0)).path, "a.png");
  assert.equal(pictureAt(term, at(7, 0)).path, "a.png");
  assert.equal(pictureAt(term, at(8, 0)), null);
  assert.equal(pictureAt(term, at(0, 5)), null, "a row with nothing on it");

  // ---------- locate ----------
  const asked = [];
  const stat = answers => async p => { asked.push(p); const r = answers[p]; if (!r) throw Object.assign(new Error("gone"), { code: "fileMissing" }); if (r.code) throw r; return r; };
  asked.length = 0;
  assert.deepEqual(await locate(["a", "b", "c"], stat({ b: { dir: false, size: 12 }, c: { dir: false, size: 5 } })), { path: "b", size: 12 });
  assert.deepEqual(asked, ["a", "b"], "asked in order, and no further than the first that is a file");
  asked.length = 0;
  assert.equal(await locate(["a", "b"], stat({ a: { dir: true, size: 0 } })), null, "a folder of that name is no picture");
  assert.deepEqual(asked, ["a", "b"]);
  asked.length = 0;
  await rejects(locate(["a", "b", "c"], stat({ b: Object.assign(new Error("x"), { code: "unknownMethod" }), c: { dir: false, size: 1 } })), "unknownMethod", "a computer without Files is said so once");
  assert.deepEqual(asked, ["a", "b"], "and not asked again");
  for (const code of ["fileMissing", "notFile", "fileDenied", "networkPath"]) {
    assert.deepEqual(await locate(["a", "b"], stat({ a: Object.assign(new Error("x"), { code }), b: { dir: false, size: 3 } })), { path: "b", size: 3 }, `${code}: the next path is asked about`);
  }
  asked.length = 0;
  let gone = false;
  await rejects(locate(["a", "b", "c"], async p => { asked.push(p); gone = true; return { dir: false, size: 1 }; }, () => gone), "cancelled", "the user went on: a file that was found opens nothing");
  gone = false;
  asked.length = 0;
  await rejects(locate(["a", "b", "c"], async p => { asked.push(p); gone = true; throw Object.assign(new Error("gone"), { code: "fileMissing" }); }, () => gone), "cancelled");
  assert.deepEqual(asked, ["a"], "and nothing more is asked");
  assert.equal(await locate([], stat({})), null, "no path to ask about");

  // ---------- listOf ----------
  assert.deepEqual(listOf(null), { state: "none", images: [] });
  assert.deepEqual(listOf(null, { code: "unknownMethod" }), { state: "update", images: [] });
  assert.deepEqual(listOf(null, { code: "offline" }), { state: "offline", images: [] });
  assert.deepEqual(listOf(null, { code: "timeout" }), { state: "failed", images: [] });
  for (const bad of ["x", 7, { images: [] }, { images: "x", files: [], links: [] }]) assert.equal(listOf(bad).state, "failed", JSON.stringify(bad));
  const list = listOf({
    images: [
      { key: "10.200.m.0", at: 5, from: "user", type: "image/png", bytes: 900, path: "", name: "", extra: "<b>" },
      { key: "../../etc", at: 4, from: "x", type: "image/svg+xml", bytes: -1, path: "D:\\a\\b.png", name: "b.png" },
      { key: "", path: "" }, null, "x"
    ], files: [], links: []
  });
  assert.deepEqual(list, {
    state: "",
    images: [
      { key: "10.200.m.0", at: 5, from: "user", type: "image/png", bytes: 900, path: "", name: "" },
      { key: "", at: 4, from: "session", type: "", bytes: 0, path: "D:\\a\\b.png", name: "b.png" }
    ]
  }, "the known fields alone, a key only as the host makes one, an item with neither key nor path left out");
  assert.equal(sigOf(list), sigOf(listOf({ images: list.images, files: [{ path: "x" }], links: [] })), "the same pictures: nothing to draw again");
  assert.notEqual(sigOf(list), sigOf(listOf({ images: list.images.slice(1), files: [], links: [] })));
  assert.notEqual(sigOf(listOf(null)), sigOf(listOf(null, { code: "offline" })));

  assert.equal(thumbByItself({ key: "1.2.m.0", bytes: 900 }), true);
  assert.equal(thumbByItself({ key: "1.2.m.0", bytes: THUMB_MAX_BYTES + 1 }), false, "a large one waits for a tap");
  assert.equal(thumbByItself({ key: "", bytes: 900, path: "D:\\a.png" }), false, "a file named by its path is read when it is opened");
  assert.deepEqual(["Claude", "Codex", "OpenCode", ""].map(canList), [true, true, false, false]);

  // ---------- createQueue ----------
  const started = [], gates = new Map();
  const queue = createQueue(key => { started.push(key); return new Promise((resolve, reject) => gates.set(key, { resolve, reject })); });
  const turn = () => new Promise(r => setTimeout(r, 0));
  const a = queue.get("a"), b = queue.get("b"), c = queue.get("c"), d = queue.get("d");
  assert.equal(queue.get("a"), a, "asked for twice: one request");
  await turn();
  assert.deepEqual(started, ["a"], "one at a time");
  queue.drop("c");
  await rejects(c, "cancelled", "given up before its turn");
  queue.drop("a"); // running already: it goes on
  gates.get("a").resolve("A");
  assert.equal(await a, "A");
  await turn();
  assert.deepEqual(started, ["a", "d"], "then the one asked for last");
  gates.get("d").reject(Object.assign(new Error("x"), { code: "offline" }));
  await rejects(d, "offline");
  await turn();
  assert.deepEqual(started, ["a", "d", "b"]);
  gates.get("b").resolve("B");
  assert.equal(await b, "B");
  assert.equal(await queue.get("a"), "A", "a result is kept");
  const again = queue.get("d");
  await turn();
  assert.deepEqual(started, ["a", "d", "b", "d"], "a failure is asked for anew");
  gates.get("d").resolve("D");
  assert.equal(await again, "D");
  const late = queue.get("e"), later = queue.get("f");
  await turn();
  queue.clear();
  await rejects(later, "cancelled", "the screen was left: what waited is given up");
  gates.get("e").resolve("E");
  assert.equal(await late, "E");

  // ---------- createSessionPictures ----------
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64");
  const requests = [];
  const answers = {
    "1.9.m.0": { type: "image/png", data: png },
    "2.9.m.0": { type: "image/svg+xml", data: png },
    "3.9.m.0": { type: "image/png", data: "AAAA\" onerror=\"x" },
    "4.9.m.0": null
  };
  const provider = {
    async request(node, method, params, opts) {
      requests.push([node, method, params.key || "", opts.timeout > 0]);
      if (method === "sessions.items") return { images: [{ key: "1.9.m.0", at: 1, from: "user", type: "image/png", bytes: 7 }], files: [], links: [] };
      return answers[params.key];
    }
  };
  const pics = createSessionPictures({ provider, node: "n1", agent: "Claude", id: "s1" });
  assert.deepEqual((await pics.list()).images.map(i => i.key), ["1.9.m.0"]);
  const pic = await pics.picture("1.9.m.0");
  assert.equal(pic.type, "image/png");
  assert.deepEqual([...pic.bytes], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3], "the picture's bytes");
  assert.equal(await pics.picture("1.9.m.0"), pic, "kept: the one whose thumbnail was drawn opens at once");
  assert.equal(requests.filter(r => r[2] === "1.9.m.0").length, 1, "and is not asked for twice");
  const [once, twice] = await Promise.all([pics.picture("4.9.m.0"), pics.picture("4.9.m.0")]);
  assert.deepEqual([once, twice, requests.filter(r => r[2] === "4.9.m.0").length], [null, null, 1], "asked for again while it is on its way: one request");
  assert.equal(await pics.picture("2.9.m.0"), null, "no SVG");
  assert.equal(await pics.picture("3.9.m.0"), null, "base64 alone");
  assert.equal(await pics.picture("4.9.m.0"), null, "no longer that picture there");
  assert.deepEqual(requests[0], ["n1", "sessions.items", "", true]);
  const failing = createSessionPictures({ provider: { request: async () => { throw Object.assign(new Error("x"), { code: "unknownMethod" }); } }, node: "n1", agent: "Claude", id: "s1" });
  assert.equal((await failing.list()).state, "update", "an older AgentDeck there is said so, not thrown");

  // ---------- a picture's size, from its first bytes ----------
  const { pictureSize, drawable, IMAGE_PIXELS } = await import(src("picture.js"));
  const u32 = v => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const pngOf = (w, h) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...u32(w), ...u32(h), 8, 6, 0, 0, 0]);
  assert.deepEqual(pictureSize(pngOf(640, 480)), { w: 640, h: 480 });
  assert.deepEqual(pictureSize(pngOf(30000, 30000)), { w: 30000, h: 30000 });
  assert.deepEqual([drawable(pngOf(8000, 8000)), drawable(pngOf(30000, 30000)), 8000 * 8000 <= IMAGE_PIXELS], [true, false, true], "a small file of very many pixels is not drawn");
  assert.deepEqual(pictureSize(Uint8Array.from([...Buffer.from("GIF89a"), 0x20, 0x03, 0x58, 0x02])), { w: 800, h: 600 });
  // A JPEG: an APP0 segment and a table come before the frame's header.
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9, 0xff, 0xc2, 0, 11, 8, 0x0b, 0xb8, 0x0f, 0xa0, 3, 0, 0]);
  assert.deepEqual(pictureSize(jpeg), { w: 4000, h: 3000 });
  const riff = (kind, rest) => Uint8Array.from([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP"), ...Buffer.from(kind), 0, 0, 0, 0, ...rest]);
  assert.deepEqual(pictureSize(riff("VP8X", [0, 0, 0, 0, 0xff, 0x03, 0, 0xff, 0x01, 0, 0, 0])), { w: 1024, h: 512 });
  assert.deepEqual(pictureSize(riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0xe0, 0x01, 0, 0])), { w: 640, h: 480 });
  assert.deepEqual(pictureSize(riff("VP8L", [0x2f, 0x7f, 0xc2, 0x77, 0x00, 0, 0, 0, 0, 0, 0, 0])), { w: 640, h: 480 });
  for (const not of [new Uint8Array(0), Uint8Array.from(Buffer.from("<svg xmlns=")), pngOf(640, 480).slice(0, 20), jpeg.slice(0, 16), pngOf(0, 480), Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])]) {
    assert.equal(pictureSize(not), null);
    assert.equal(drawable(not), false, "what does not say its size is not drawn");
  }

  console.log("mobile pictures: the path under a tap, the paths asked about, a session's list as it may be drawn, thumbnails one at a time, a picture's bytes - passed");
})().catch(e => { console.error(e); process.exit(1); });
