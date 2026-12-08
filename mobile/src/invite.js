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
// (not reached that way). later: a computer that is off but can be chosen all the same - through a relay the new
// device reaches it once it is on (makeInvite: later). A way with no computer that could be included is left out.
// routes: what the connected relays can reach (provider.routes(): [{ id, via }]) - a computer this phone happens to
// dial directly is still reached through the relay by the new device.
export function inviteWays(nodes, routes = []) {
  const computers = nodes.filter(n => n.kind !== "relay");
  const row = (n, reached, relay) => {
    const on = n.status === "online";
    return { id: n.id, name: label(n), kind: n.kind, ok: on && reached, why: !on ? "offline" : reached ? "" : "needsRelay", later: !on && relay };
  };
  const ways = nodes.filter(n => n.kind === "relay" && n.hub && n.status === "online")
    .map(r => ({ relay: r.id, name: label(r), computers: computers.map(n => row(n, n.via.includes(r.id) || routes.some(x => x.id === n.id && x.via === r.id), true)) }));
  ways.push({ relay: "", name: "", computers: computers.map(n => row(n, Boolean(n.hub && n.address && n.port), false)) });
  return ways.filter(w => w.computers.some(c => c.ok));
}

// An invite as a node answered pair.invite (links.js invite()), checked before it goes into the code.
function checked(x, id) {
  const bad = () => Object.assign(new Error("Not a pairing invite."), { code: "invalidData" });
  if (!x || typeof x !== "object" || x.id !== id || !/^[0-9a-f]{64}$/.test(x.key) || typeof x.code !== "string" || !/^[0-9A-Z-]{26,40}$/.test(x.code) || !Number.isFinite(x.expires)) throw bad();
  // also: the computers it will hand the new device on to (links.js invite); none from a node that does not say.
  return { id: x.id, key: x.key, code: x.code, name: typeof x.name === "string" ? x.name.slice(0, 60) : "", kind: x.kind === "host" ? "host" : "desktop", expires: x.expires,
    also: Array.isArray(x.also) ? x.also.filter(y => typeof y === "string") : [] };
}

// makeInvite({ provider, relay, ids, timeout }) -> { ok: true, text, expires, included: [name], later: [name],
// skipped: [{ name, code }] } or { ok: false, code, name, skipped }. relay: a way's relay ("" - directly); ids: the
// computers wanted, in the order they go into the code (at most MAX_NODES). code: an error's code ("outdated": that
// AgentDeck does not give a phone invites yet; "noComputers": nobody gave one).
// later: the wanted computers that are not in the code - off now, or over what a code holds - which the new device
// reaches on its own afterwards: every computer of the code is told of them (pair.invite { also }, src/mesh/grants.js)
// and a desktop among them hands them the new device's key once it is linked with them. That takes a relay (the
// device was never given their address) and a desktop in the code whose AgentDeck knows how ("needsDesktop": none
// does; "tooMany" without a relay).
export async function makeInvite({ provider, relay = "", ids = [], timeout = 10000 }) {
  const nodes = provider.nodes();
  const way = inviteWays(nodes, provider.routes?.() || []).find(w => w.relay === relay);
  const hub = relay ? nodes.find(n => n.id === relay) : null;
  if (!way || (relay && !hub)) return { ok: false, code: "offline", name: hub ? label(hub) : "", skipped: [] };
  const skipped = [], entries = [];
  const all = [...new Set(ids)].map(id => way.computers.find(c => c.id === id)).filter(Boolean);
  // Who of them can hand the new device on: a desktop (a host controls no computer) that is not behind this app.
  const hands = c => { const n = nodes.find(y => y.id === c.id); return n.kind === "desktop" && !n.outdated; };
  // Up to what a code holds, in the order asked for - but with more than that, one that can hand the rest on is
  // among them (the last place is its, when none of the first ones can).
  const on = all.filter(c => c.ok), wanted = on.slice(0, MAX_NODES);
  if (hub && on.length > MAX_NODES && !wanted.some(hands)) {
    const d = on.slice(MAX_NODES).find(hands);
    if (d) wanted[MAX_NODES - 1] = d;
  }
  const rest = all.filter(c => !wanted.includes(c) && (c.ok || c.later));
  for (const c of all) if (!c.ok && !c.later) skipped.push({ name: c.name, code: c.why });
  const holder = wanted.some(hands);
  const later = hub && holder ? rest : [];
  if (!later.length) for (const c of rest) skipped.push({ name: c.name, code: !hub ? (c.ok ? "tooMany" : "offline") : "needsDesktop" });
  const also = later.map(c => c.id);
  const ask = async id => {
    try { return checked(await provider.request(id, "pair.invite", also.length ? { also } : {}, { timeout }), id); }
    catch (e) { throw Object.assign(new Error(e?.message || "failed"), { code: OUTDATED.has(e?.code) ? "outdated" : e?.code || "failed" }); }
  };
  // The relay first: without its invite the code is of no use, and the computers' invites would be spent for nothing.
  let rel = null;
  if (hub) {
    try { rel = await ask(hub.id); } catch (e) { return { ok: false, code: e.code, name: label(hub), skipped }; }
  }
  await Promise.all(wanted.map(async (c, i) => {
    try {
      const x = await ask(c.id), n = nodes.find(y => y.id === c.id);
      entries[i] = { id: x.id, k: pairCode.hexToKey(x.key), c: x.code, n: x.name || c.name, t: x.kind, expires: x.expires, also: x.also, ...(hub ? {} : { a: n.address, p: n.port }) };
    } catch (e) { skipped.push({ name: c.name, code: e.code }); }
  }));
  const list = entries.filter(Boolean);
  if (!list.length) return { ok: false, code: "noComputers", name: "", skipped };
  // Promised only what a desktop of the code keeps: it is paired with that computer (a host hands nobody on).
  const kept = new Set(list.filter(x => x.t === "desktop").flatMap(x => x.also));
  for (const c of later.splice(0)) {
    if (kept.has(c.id)) later.push(c);
    else skipped.push({ name: c.name, code: "needsDesktop" });
  }
  try {
    // fit: twelve long names would make a code the other device's camera cannot read.
    const text = pairCode.encode(pairCode.fit({
      r: rel && { a: hub.address, p: hub.port, id: rel.id, k: pairCode.hexToKey(rel.key), c: rel.code, n: rel.name || label(hub) },
      n: list.map(({ expires, also: _also, ...x }) => x)
    }));
    return { ok: true, text, expires: Math.min(...[rel, ...list].filter(Boolean).map(x => x.expires)), included: list.map(x => x.n || x.id.slice(0, 8)), later: later.map(c => c.name), skipped };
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
