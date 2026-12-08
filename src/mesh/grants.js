// A phone's access to the computers its pairing code could not carry (docs/MOBILE.md 4.2): the ones that were off
// when the code was made, and the ones over what a code holds. The node the phone paired with by that code keeps a
// grant - "this phone was also meant to reach that computer" - and, once it is linked with that computer, hands it
// the phone's key (links.js: peers.adopt). What the phone must then know of the computer, to dial it, waits here as
// an offer until the phone has taken it (peers.offers).
//
// <dir>/grants.json: { grants: [{ phone, key, name, target, expires }], offers: [{ phone, node: { id, key, name,
// kind }, expires }] }. On disk, unlike the invites: the computer may come back days later, and this node restarts
// meanwhile. Both go after ttlMs, and at once when the phone or the computer is forgotten here.
const fs = require("node:fs");
const path = require("node:path");
const { writeSync } = require("../shared/atomic-file");

const GRANT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_GRANTS = 512;
const ID = /^[0-9a-f]{64}$/;
const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const text = v => (typeof v === "string" ? v.slice(0, 60) : "");

function createGrants({ dir, now = Date.now, ttlMs = GRANT_TTL_MS }) {
  const file = path.join(dir, "grants.json");
  let grants = [], offers = [];
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    grants = (Array.isArray(saved?.grants) ? saved.grants : [])
      .filter(g => isObj(g) && ID.test(g.phone) && ID.test(g.key) && ID.test(g.target) && Number.isFinite(g.expires))
      .map(g => ({ phone: g.phone, key: g.key, name: text(g.name), target: g.target, expires: g.expires }));
    offers = (Array.isArray(saved?.offers) ? saved.offers : [])
      .filter(o => isObj(o) && ID.test(o.phone) && isObj(o.node) && ID.test(o.node.id) && ID.test(o.node.key) && Number.isFinite(o.expires))
      .map(o => ({ phone: o.phone, node: { id: o.node.id, key: o.node.key, name: text(o.node.name), kind: o.node.kind === "host" ? "host" : "desktop" }, expires: o.expires }));
  } catch {}
  const save = () => writeSync(file, JSON.stringify({ grants, offers }, null, 2), { mode: 0o600 });
  // What is past its time goes; -> did anything.
  function prune() {
    const t = now(), before = grants.length + offers.length;
    grants = grants.filter(g => g.expires > t);
    offers = offers.filter(o => o.expires > t);
    return grants.length + offers.length !== before;
  }
  const changed = () => { prune(); save(); };

  return {
    // The phone { id, key, name } is also meant to reach these computers.
    add(phone, targets) {
      for (const target of new Set(targets)) {
        if (!ID.test(target) || target === phone.id) continue;
        grants = grants.filter(g => !(g.phone === phone.id && g.target === target));
        grants.push({ phone: phone.id, key: phone.key, name: text(phone.name), target, expires: now() + ttlMs });
      }
      while (grants.length > MAX_GRANTS) grants.shift();
      changed();
    },
    // Is the phone still meant to reach that computer (a grant may go while it is being carried out).
    has(phone, target) { return grants.some(g => g.phone === phone && g.target === target && g.expires > now()); },
    // The grants waiting for the computer `target` (all of them when omitted).
    pending(target) {
      if (prune()) save();
      return grants.filter(g => !target || g.target === target).map(g => ({ ...g }));
    },
    // The computer took the phone: the grant is done, and the phone is owed the computer's { id, key, name, kind }.
    done(phone, node) {
      grants = grants.filter(g => !(g.phone === phone && g.target === node.id));
      offers = offers.filter(o => !(o.phone === phone && o.node.id === node.id));
      offers.push({ phone, node: { id: node.id, key: node.key, name: text(node.name), kind: node.kind === "host" ? "host" : "desktop" }, expires: now() + ttlMs });
      changed();
    },
    // The grant cannot be carried out by this node (the computer does not let it, or said no for good).
    drop(phone, target) {
      const before = grants.length;
      grants = grants.filter(g => !(g.phone === phone && g.target === target));
      if (grants.length !== before) changed();
    },
    // What the phone is owed. got: the ids it has by now - those offers are done with. not: the computers its user
    // forgot there - nothing is offered of them, and no promise for them is carried out.
    offers(phone, got = [], not = []) {
      const has = new Set([...got, ...not]), no = new Set(not), before = offers.length + grants.length;
      offers = offers.filter(o => !(o.phone === phone && has.has(o.node.id)));
      grants = grants.filter(g => !(g.phone === phone && no.has(g.target)));
      if (prune() || offers.length + grants.length !== before) save();
      return offers.filter(o => o.phone === phone).map(o => ({ ...o.node }));
    },
    // A phone forgotten here is owed nothing and is vouched for nowhere; a computer forgotten here is neither a
    // target nor something to offer.
    forgetPhone(id) {
      const before = grants.length + offers.length;
      grants = grants.filter(g => g.phone !== id);
      offers = offers.filter(o => o.phone !== id);
      if (grants.length + offers.length !== before) changed();
    },
    forgetNode(id) {
      const before = grants.length + offers.length;
      grants = grants.filter(g => g.target !== id);
      offers = offers.filter(o => o.node.id !== id);
      if (grants.length + offers.length !== before) changed();
    },
    size: () => ({ grants: grants.length, offers: offers.length })
  };
}

module.exports = { createGrants, GRANT_TTL_MS, MAX_GRANTS };
