// "Add another device" (docs/MOBILE.md 4.1): this phone asks the relay and the computers it is paired with for
// one-time invites (pair.invite) and puts them into one pairing code - the same text "Add phone" on a desktop makes
// (src/mesh/pair-code.js) - which a tablet or another phone scans from this screen. No DOM and no Capacitor here.
//
// The phone has no invite of its own (nothing pairs with a phone); the code names the relay as this phone dials it
// and the computers behind it, or, without a relay, the computers this phone dials directly.
import * as pairCode from "../../src/mesh/pair-code.js";

export const MAX_NODES = pairCode.MAX_NODES;
// A node that knows pair.invite but not from a phone (notAllowed), or not at all: an AgentDeck from before this.
const OUTDATED = new Set(["notAllowed", "unknownMethod", "unpaired"]);

const label = n => n.name || n.id.slice(0, 8);

// The ways a new device could reach the computers, from the provider's nodes (provider-relay.js nodes()):
// [{ relay: id | "", name, computers: [{ id, name, kind, ok, why }] }] - one per relay that is online, then
// "directly" (relay "") when a computer is dialled at its own address. why (when not ok): "offline", or "needsRelay"
// (not reached that way). A way with no computer that could be included is left out.
export function inviteWays(nodes) {
  const computers = nodes.filter(n => n.kind !== "relay");
  const row = (n, reached) => ({ id: n.id, name: label(n), kind: n.kind, ok: n.status === "online" && reached, why: n.status !== "online" ? "offline" : reached ? "" : "needsRelay" });
  const ways = nodes.filter(n => n.kind === "relay" && n.hub && n.status === "online")
    .map(r => ({ relay: r.id, name: label(r), computers: computers.map(n => row(n, n.via.includes(r.id))) }));
  ways.push({ relay: "", name: "", computers: computers.map(n => row(n, Boolean(n.hub && n.address && n.port))) });
  return ways.filter(w => w.computers.some(c => c.ok));
}

// An invite as a node answered pair.invite (links.js invite()), checked before it goes into the code.
function checked(x, id) {
  const bad = () => Object.assign(new Error("Not a pairing invite."), { code: "invalidData" });
  if (!x || typeof x !== "object" || x.id !== id || !/^[0-9a-f]{64}$/.test(x.key) || typeof x.code !== "string" || !/^[0-9A-Z-]{26,40}$/.test(x.code) || !Number.isFinite(x.expires)) throw bad();
  return { id: x.id, key: x.key, code: x.code, name: typeof x.name === "string" ? x.name.slice(0, 60) : "", kind: x.kind === "host" ? "host" : "desktop", expires: x.expires };
}

// makeInvite({ provider, relay, ids, timeout }) -> { ok: true, text, expires, included: [name], skipped: [{ name,
// code }] } or { ok: false, code, name, skipped }. relay: a way's relay ("" - directly); ids: the computers wanted,
// in the order they go into the code (at most MAX_NODES; the rest is skipped with "tooMany"). code: an error's code
// ("outdated": that AgentDeck does not give a phone invites yet; "noComputers": nobody gave one).
export async function makeInvite({ provider, relay = "", ids = [], timeout = 10000 }) {
  const nodes = provider.nodes();
  const way = inviteWays(nodes).find(w => w.relay === relay);
  const hub = relay ? nodes.find(n => n.id === relay) : null;
  if (!way || (relay && !hub)) return { ok: false, code: "offline", name: hub ? label(hub) : "", skipped: [] };
  const ask = async id => {
    try { return checked(await provider.request(id, "pair.invite", {}, { timeout }), id); }
    catch (e) { throw Object.assign(new Error(e?.message || "failed"), { code: OUTDATED.has(e?.code) ? "outdated" : e?.code || "failed" }); }
  };
  const skipped = [], entries = [];
  const wanted = [...new Set(ids)].map(id => way.computers.find(c => c.id === id)).filter(Boolean);
  for (const c of wanted.splice(MAX_NODES)) skipped.push({ name: c.name, code: "tooMany" });
  // The relay first: without its invite the code is of no use, and the computers' invites would be spent for nothing.
  let rel = null;
  if (hub) {
    try { rel = await ask(hub.id); } catch (e) { return { ok: false, code: e.code, name: label(hub), skipped }; }
  }
  await Promise.all(wanted.map(async (c, i) => {
    if (!c.ok) return void skipped.push({ name: c.name, code: c.why });
    try {
      const x = await ask(c.id), n = nodes.find(y => y.id === c.id);
      entries[i] = { id: x.id, k: pairCode.hexToKey(x.key), c: x.code, n: x.name || c.name, t: x.kind, expires: x.expires, ...(hub ? {} : { a: n.address, p: n.port }) };
    } catch (e) { skipped.push({ name: c.name, code: e.code }); }
  }));
  const list = entries.filter(Boolean);
  if (!list.length) return { ok: false, code: "noComputers", name: "", skipped };
  try {
    const text = pairCode.encode({
      r: rel && { a: hub.address, p: hub.port, id: rel.id, k: pairCode.hexToKey(rel.key), c: rel.code, n: rel.name || label(hub) },
      n: list.map(({ expires, ...x }) => x)
    });
    return { ok: true, text, expires: Math.min(...[rel, ...list].filter(Boolean).map(x => x.expires)), included: list.map(x => x.n || x.id.slice(0, 8)), skipped };
  } catch (e) {
    return { ok: false, code: e?.code || "failed", name: "", skipped };
  }
}

// The code as a QR picture: { size, path } - `size` modules a side with the quiet zone, `path` the dark ones as an
// SVG path - or null when the text does not fit one. The text is all in the QR alphanumeric set (pair-code.js), so
// it is drawn in that mode; level M, and L where M would go past version 20 (as the desktop's dialog does).
// qrcode: the encoder (qrcode-generator), handed in so that this file stays free of the bundle's packages.
export function qrPath(qrcode, text) {
  const make = level => { const qr = qrcode(0, level); qr.addData(text, "Alphanumeric"); qr.make(); return qr; };
  let qr = null;
  try { qr = make("M"); if (qr.getModuleCount() > 17 + 4 * 20) qr = make("L"); } catch { try { qr = make("L"); } catch { qr = null; } }
  if (!qr) return null;
  const n = qr.getModuleCount(), q = 4;
  let path = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) path += `M${x + q} ${y + q}h1v1h-1z`;
  return { size: n + 2 * q, path };
}
