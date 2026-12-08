// The pictures of a session (screens/pictures.js): the ones pasted into it and the ones the agent looked at, as its
// computer lists them from the session's own transcript (sessions.items, src/host/session-items.js) - the list the
// desktop's "Session" panel shows. A picture kept in the transcript is asked for by its key (sessions.image) and
// comes whole, in one message of up to 12 MB of base64: over a mobile link that is the cost here, so
//   * a thumbnail is asked for only for a picture in view, one at a time, the one that came into view last first
//     (createQueue), and not at all for a picture larger than THUMB_MAX_BYTES - that one waits for a tap;
//   * the pictures that came whole are kept, up to KEEP_BYTES of them, so the one whose thumbnail was just drawn
//     opens at once.
// Another computer's answer is only its word: it goes through the shapes the desktop uses
// (src/shared/session-items-shape.js) before anything is drawn. No DOM here (scripts/test-mobile-pictures.js).
import { shapeItems, shapePicture } from "../../src/shared/session-items-shape.js";
import { fromBase64 } from "./forward.js";
import { failure } from "./files.js";

export const THUMB_MAX_BYTES = 3 * 1024 * 1024;
const KEEP_BYTES = 24 * 1024 * 1024;
const LIST_MS = 30000, PICTURE_MS = 120000;

// The agents whose transcript can be read this way.
export const canList = agent => agent === "Claude" || agent === "Codex";

// What the screen shows for an answer of sessions.items, or for the error it failed with:
// { state, images } - state: "" (the list), "none" (no transcript to read yet), "update" (that computer's AgentDeck
// has no sessions.items), "offline", "failed".
export function listOf(answer, error = null) {
  if (error) return { state: error.code === "unknownMethod" ? "update" : error.code === "offline" ? "offline" : "failed", images: [] };
  const r = shapeItems(answer);
  if (!r) return { state: "none", images: [] };
  if (r.error) return { state: r.error, images: [] };
  return { state: "", images: r.images };
}
// Two lists that would be drawn the same: nothing is drawn again, and what is shown stays where it was scrolled to.
// The name and the path are part of it: a pasted picture gets them later, under the same key and time.
export const sigOf = list => `${list.state}|${list.images.length}|${list.images.map(i => JSON.stringify([i.key || "", i.path || "", i.name || "", i.at])).join(",")}`;
// Whether a picture's thumbnail is asked for by itself.
export const thumbByItself = img => Boolean(img.key) && img.bytes > 0 && img.bytes <= THUMB_MAX_BYTES;

// One at a time, the one asked for last first; drop(key) gives up one that has not started (it went out of view).
// load(key) -> its result. A result is kept (get() gives it again); a failure is not - the next get() asks anew.
export function createQueue(load) {
  const jobs = new Map(), waiting = [];
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    while (waiting.length) {
      const job = waiting.pop();
      try { job.resolve(await load(job.key)); } catch (e) { jobs.delete(job.key); job.reject(e); }
    }
    running = false;
  }
  return {
    get(key) {
      let job = jobs.get(key);
      if (!job) {
        job = { key };
        job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
        job.promise.catch(() => {}); // whoever asked hears of it; a job nobody waits for any more fails quietly
        jobs.set(key, job);
        waiting.push(job);
        run();
      }
      return job.promise;
    },
    drop(key) {
      const i = waiting.findIndex(job => job.key === key);
      if (i < 0) return;
      const [job] = waiting.splice(i, 1);
      jobs.delete(key);
      job.reject(failure("cancelled"));
    },
    clear() {
      for (const job of waiting.splice(0)) { jobs.delete(job.key); job.reject(failure("cancelled")); }
      jobs.clear();
    }
  };
}

// provider: the link (request(node, method, params, { timeout })); node, agent, id: the session.
export function createSessionPictures({ provider, node, agent, id }) {
  const kept = new Map(); // key -> { type, bytes }, the one used last at the end
  const coming = new Map(); // key -> the answer that is on its way: a tile tapped while its thumbnail loads asks once
  let keptBytes = 0;
  async function ask(key) {
    const r = shapePicture(await provider.request(node, "sessions.image", { agent, id, key }, { timeout: PICTURE_MS }));
    if (!r) return null;
    let bytes;
    try { bytes = fromBase64(r.data); } catch { return null; }
    const pic = { type: r.type, bytes };
    if (bytes.length <= KEEP_BYTES && !kept.has(key)) {
      kept.set(key, pic);
      keptBytes += bytes.length;
      while (keptBytes > KEEP_BYTES) {
        const [old, gone] = kept.entries().next().value;
        kept.delete(old);
        keptBytes -= gone.bytes.length;
      }
    }
    return pic;
  }
  return {
    // -> what listOf makes of the answer.
    async list() {
      try { return listOf(await provider.request(node, "sessions.items", { agent, id }, { timeout: LIST_MS })); } catch (e) { return listOf(null, e); }
    },
    // One picture by its key -> { type, bytes (Uint8Array) }, or null when it is no longer that picture there (the
    // transcript was rewritten) or is none a page may draw.
    picture(key) {
      const have = kept.get(key);
      if (have) { kept.delete(key); kept.set(key, have); return Promise.resolve(have); }
      if (!coming.has(key)) coming.set(key, ask(key).finally(() => coming.delete(key)));
      return coming.get(key);
    }
  };
}
