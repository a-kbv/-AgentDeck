// A phone reaches later the computers its pairing code could not carry (docs/MOBILE.md 4.2; src/mesh/grants.js,
// links.js pair.invite { also }, peers.adopt, peers.offers, web-client.js takeOffers): a relay R (relay only), desktops
// A, B and C and a resource host H on loopback, "phones" played by web-client.js over `ws`. What this pins:
//   * C is off when the code is made: the tablet pairs with R, A and B; when C is back, a desktop that holds the grant
//     hands C the tablet's key, the tablet hears of C and uses it - without a new code;
//   * a computer over what a code holds (it is on) is reached the same way, at once;
//   * the grant is kept on disk: the desktop that holds it is restarted before C is back;
//   * a phone forgotten before C is back is not brought to C; one forgotten everywhere after it is gone from C too;
//   * peers.adopt: only from a computer that may control the node, only a phone, only under the key its id is made
//     of, never over another key; peers.offers: only for the phone itself, and done with once the phone has them;
//   * two computers back at the same moment are both reached; an invite says which computers it keeps a grant for;
//   * a host holds no power over a desktop: its grant is given up, not tried for ever; what a host says it has to
//     offer is not taken by the phone (it asks desktops only);
//   * a grant goes after its time.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { WebSocket } = require("ws");
const { createLinks } = require("../src/mesh/links");
const { createWebClient } = require("../src/mesh/web-client");
const { createGrants } = require("../src/mesh/grants");
const pairCode = require("../src/mesh/pair-code");
const noise = require("../src/mesh/noise");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentdeck-grants-"));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wait = async (f, what, ms = 30000) => { for (let i = 0; i < ms / 50; i++) { if (await f()) return; await sleep(50); } throw new Error(`timeout: ${what}`); };
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const node = (name, { kind = "desktop", relayOnly = false, port = 0, grantTtlMs = 0 } = {}) => {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  if (!fs.existsSync(path.join(root, name, "node.json"))) fs.writeFileSync(path.join(root, name, "node.json"), JSON.stringify({ port }));
  return createLinks({ dir: path.join(root, name), defaultName: name, kind, version: "test", api: method => ({ answered: `${name}:${method}` }), relayOnly, discover: false, log: () => {}, grantTtlMs });
};
const phoneOf = (name, keypair = noise.generateKeypair(), onPeersChanged = () => {}, more = {}) => createWebClient({ WebSocket, keypair, name, version: "test", onPeersChanged, ...more });
const entry = inv => ({ id: inv.id, k: pairCode.hexToKey(inv.key), c: inv.code, n: inv.name, t: inv.kind });
const hexKey = kp => Buffer.from(kp.publicKey).toString("hex");
// A phone's call just after a computer was restarted: its link may be the old one, closing under the call.
const soon = async (ph, id, method, params) => {
  for (let i = 0; ; i++) {
    try { return await ph.call(id, method, params); } catch (e) {
      if (i > 80 || !["closed", "offline", "timeout"].includes(e?.code)) throw e;
      ph.retryNow();
      await sleep(250);
    }
  }
};
const grantsOf = name => { try { return JSON.parse(fs.readFileSync(path.join(root, name, "grants.json"), "utf8")); } catch { return { grants: [], offers: [] }; } };

(async () => {
  const all = [], phones = [];
  try {
    const rPort = await freePort(), cPort = await freePort(), dPort = await freePort();
    const r = node("R", { kind: "host", relayOnly: true, port: rPort });
    let a = node("A"), b = node("B"), c = node("C", { port: cPort }), d = node("D", { port: dPort });
    const h = node("H", { kind: "host" });
    all.push(r, a, b, c, d, h);
    const selfR = await r.start(), selfA = await a.start(), selfB = await b.start(), selfC = await c.start(), selfD = await d.start(), selfH = await h.start();
    for (const x of [a, b, c, d, h]) await x.pair("127.0.0.1", rPort, r.self().code);
    // The desktops know one another (each may control the others); H is a host: it may be used, it controls nothing.
    await a.pair("127.0.0.1", selfB.port, b.self().code);
    await a.pair("127.0.0.1", cPort, c.self().code);
    await b.pair("127.0.0.1", cPort, c.self().code);
    await a.pair("127.0.0.1", dPort, d.self().code);
    await h.pair("127.0.0.1", cPort, c.self().code);
    await a.pair("127.0.0.1", selfH.port, h.self().code);
    await wait(() => [selfR, selfB, selfC, selfD, selfH].every(s => a.online(s.id)) && b.online(selfC.id) && h.online(selfC.id), "the computers linked");
    const relayNode = async () => { const { t: _t, ...x } = entry(await a.call(selfR.id, "pair.invite")); return { a: "127.0.0.1", p: rPort, ...x }; };

    // ---------- peers.adopt: who may, and what ----------
    const stray = noise.generateKeypair(), strayId = noise.idOf(stray.publicKey), strayKey = hexKey(stray);
    await assert.rejects(h.call(selfC.id, "peers.adopt", { id: strayId, key: strayKey, name: "x" }), e => e.code === "notAllowed", "a host may not bring a phone to a desktop");
    await assert.rejects(h.call(selfR.id, "peers.adopt", { id: strayId, key: strayKey }), e => e.code === "notAllowed", "nor to the relay");
    await assert.rejects(a.call(selfC.id, "peers.adopt", { id: strayId, key: hexKey(noise.generateKeypair()) }), e => e.code === "invalidData", "the id must be made of the key");
    await assert.rejects(a.call(selfC.id, "peers.adopt", { id: selfB.id, key: strayKey }), e => e.code === "invalidData", "a computer's id is no phone's");
    await assert.rejects(a.call(selfC.id, "peers.adopt", { id: "zz", key: 5 }), e => e.code === "invalidData");
    assert.equal(c.peers().get(strayId), null, "nothing was added by any of that");
    const took = await a.call(selfC.id, "peers.adopt", { id: strayId, key: strayKey, name: "Stray" });
    assert.deepEqual(took, { id: selfC.id, key: Buffer.from(c.identity().noise.publicKey).toString("hex"), name: "C", kind: "desktop" });
    assert.deepEqual([c.peers().get(strayId).kind, c.peers().get(strayId).key, c.peers().get(strayId).name], ["mobile", strayKey, "Stray"]);
    assert.deepEqual(await b.call(selfC.id, "peers.adopt", { id: strayId, key: strayKey, name: "Other name" }), took, "again: the same answer");
    assert.equal(c.peers().get(strayId).name, "Stray", "and nothing changed");
    // A phone adopted this way links like a paired one, and is forgotten like one.
    const strayPhone = phoneOf("Stray", stray);
    phones.push(strayPhone);
    strayPhone.start();
    await assert.rejects(strayPhone.call(selfC.id, "peers.offers"), e => e.code === "offline", "it knows no computer yet");
    assert.equal((await a.call(selfC.id, "peers.revoke", { id: strayId })).removed, true);

    // ---------- the first phone, and a code made while C is off ----------
    const phone = phoneOf("Phone");
    phones.push(phone);
    phone.start();
    await pairCode.pairAll(phone, pairCode.encode({ r: await relayNode(), n: [entry(a.invite()), entry(await a.call(selfB.id, "pair.invite")), entry(await a.call(selfC.id, "pair.invite"))] }));
    await wait(() => [selfR, selfA, selfB, selfC].every(s => phone.online(s.id)), "the phone linked");
    assert.deepEqual(await phone.call(selfA.id, "peers.offers", { got: [] }), [], "nothing is owed to a phone that was promised nothing");
    await assert.rejects(a.call(selfB.id, "peers.offers"), e => e.code === "notAllowed", "offers are a phone's");
    await assert.rejects(phone.call(selfC.id, "peers.adopt", { id: strayId, key: strayKey }), e => e.code === "notAllowed", "a phone brings nobody in this way");

    await c.stop();
    await wait(() => !a.online(selfC.id) && !b.online(selfC.id) && !phone.online(selfC.id), "C is off");
    // What the phone's "Add another device" asks: invites from the relay, A and B, each told that C is wanted too. A
    // computer that is not this node's peer, the node itself, a phone and nonsense in `also` are dropped unsaid.
    const also = [selfC.id, selfA.id, selfB.id, phone.id, "f".repeat(64), "nonsense", 7];
    // The answer says what was kept, so that nothing is promised that nobody can carry out.
    assert.deepEqual((await phone.call(selfA.id, "pair.invite", { also })).also, [selfC.id, selfB.id], "A keeps the computers it is paired with");
    assert.deepEqual((await phone.call(selfR.id, "pair.invite", { also })).also, [], "a relay keeps none");
    assert.deepEqual((await phone.call(selfA.id, "pair.invite")).also, []);
    const text = pairCode.encode({ r: await (async () => { const { t: _t, ...x } = entry(await phone.call(selfR.id, "pair.invite", { also })); return { a: "127.0.0.1", p: rPort, ...x }; })(),
      n: [entry(await phone.call(selfA.id, "pair.invite", { also })), entry(await phone.call(selfB.id, "pair.invite", { also }))] });
    // The tablet's storage can be made to fail: what it could not save it must not say it has.
    let tabletSaves = true;
    const tablet = phoneOf("Tablet", undefined, () => (tabletSaves ? Promise.resolve() : Promise.reject(new Error("the storage is full"))));
    phones.push(tablet);
    tablet.start();
    assert.deepEqual((await pairCode.pairAll(tablet, text)).map(x => [x.name, x.ok]), [["R", true], ["A", true], ["B", true]]);
    await wait(() => [selfR, selfA, selfB].every(s => tablet.online(s.id)), "the tablet linked");
    // A was told of C, itself and B: itself is dropped, B is on (and has the tablet already: done), C waits.
    await wait(() => JSON.stringify(grantsOf("A").grants.map(g => [g.phone, g.target])) === JSON.stringify([[tablet.id, selfC.id]]), "A holds the grant for C only");
    await wait(() => JSON.stringify(grantsOf("B").grants.map(g => g.target)) === JSON.stringify([selfC.id]), "B holds it too");
    assert.deepEqual(grantsOf("R").grants, [], "the relay holds none: no computer lets it bring anybody in");
    assert.equal(tablet.peers().some(p => p.id === selfC.id), false, "the tablet does not know C yet");

    // ---------- the holder restarts; C comes back ----------
    await a.stop();
    a = node("A");
    all.push(a);
    await a.start();
    await wait(() => a.online(selfR.id) && a.online(selfB.id), "A is back");
    tabletSaves = false;
    c = node("C", { port: cPort });
    all.push(c);
    await c.start();
    await wait(() => c.peers().get(tablet.id)?.kind === "mobile", "C took the tablet on a desktop's word");
    assert.equal(c.peers().get(tablet.id).key, tablet.key);
    await wait(() => tablet.online(selfC.id), "the tablet reached C by itself");
    // It could not save C: the offer stays with the computers, to be made again.
    await new Promise(done => setTimeout(done, 700));
    assert.ok(grantsOf("A").offers.concat(grantsOf("B").offers).some(o => o.phone === tablet.id && o.node.id === selfC.id), "an offer the phone could not save is kept for it");
    tabletSaves = true;
    assert.equal((await tablet.call(selfC.id, "sessions.list")).answered, "C:sessions.list", "and uses it");
    assert.equal(tablet.nodes().find(n => n.id === selfC.id).name, "C");
    await wait(() => !grantsOf("A").grants.length && !grantsOf("B").grants.length, "the grants are done");
    // A was restarted: the tablet links with it again on its own, and asks then.
    tablet.retryNow();
    await wait(() => tablet.online(selfA.id) && tablet.online(selfB.id), "the tablet linked with A again", 60000);
    // (B, whose offer the tablet could not save then, is asked again when it links next - here by hand.)
    const got = () => ({ got: tablet.peers().map(p => p.id) });
    await wait(async () => (await tablet.call(selfA.id, "peers.offers", got()).catch(() => [0])).length === 0 && (await tablet.call(selfB.id, "peers.offers", got()).catch(() => [0])).length === 0
      && !grantsOf("A").offers.length && !grantsOf("B").offers.length, "once the tablet has C the offers are done with");

    // ---------- a computer over what a code holds: on, and reached at once ----------
    phone.retryNow();
    await wait(() => [selfA, selfB, selfC].every(x => phone.online(x.id)), "the first phone linked with A and C again", 60000);
    const text2 = pairCode.encode({ r: await relayNode(), n: [entry(await soon(phone, selfA.id, "pair.invite", { also: [selfD.id, selfC.id] }))] });
    const second = phoneOf("Second");
    phones.push(second);
    second.start();
    await pairCode.pairAll(second, text2);
    await wait(() => second.online(selfD.id) && second.online(selfC.id), "D and C, which were not in the code, reached at once");
    assert.equal((await second.call(selfD.id, "sessions.list")).answered, "D:sessions.list");

    // ---------- two computers back at the same moment: neither is missed ----------
    await Promise.all([c.stop(), d.stop()]);
    await wait(() => !a.online(selfC.id) && !a.online(selfD.id), "C and D are off");
    const both = phoneOf("Both");
    phones.push(both);
    both.start();
    await pairCode.pairAll(both, pairCode.encode({ r: await relayNode(), n: [entry(await soon(phone, selfA.id, "pair.invite", { also: [selfC.id, selfD.id] }))] }));
    await wait(() => both.online(selfA.id) && grantsOf("A").grants.length === 2, "A holds both grants");
    c = node("C", { port: cPort });
    d = node("D", { port: dPort });
    all.push(c, d);
    await Promise.all([c.start(), d.start()]);
    await wait(() => both.online(selfC.id) && both.online(selfD.id), "both reached, though they came back together", 60000);
    assert.deepEqual(grantsOf("A").grants, []);
    phone.retryNow();
    await wait(() => phone.online(selfA.id) && phone.online(selfC.id), "the first phone linked again");

    // ---------- a computer the user forgot on the phone is not brought back by another's promise ----------
    const fickleKeys = noise.generateKeypair();
    let fickleKept = [], fickleRefused = [];
    const fickleOf = () => phoneOf("Fickle", fickleKeys, list => { fickleKept = list; }, { peers: fickleKept, refused: fickleRefused, onRefusedChanged: list => { fickleRefused = list; } });
    let fickle = fickleOf();
    phones.push(fickle);
    fickle.start();
    const codeWithD = async () => pairCode.encode({ r: await relayNode(), n: [entry(await soon(phone, selfA.id, "pair.invite", { also: [selfD.id] }))] });
    await pairCode.pairAll(fickle, await codeWithD());
    await wait(() => fickle.online(selfD.id), "D, which was not in the code, reached");
    fickle.forget(selfD.id, { refuse: true });
    assert.equal(fickle.peers().some(p => p.id === selfD.id), false);
    assert.deepEqual(fickleRefused.map(r => r.id), [selfD.id], "what was forgotten is kept, to be refused later");
    // Restarted, and promised D again by a computer that knows nothing of the Forget.
    await fickle.stop();
    fickle = fickleOf();
    phones.push(fickle);
    fickle.start();
    await pairCode.pairAll(fickle, await codeWithD());
    await wait(() => fickle.online(selfA.id), "it linked with A again");
    await sleep(1500);
    assert.equal(fickle.peers().some(p => p.id === selfD.id), false, "a forgotten computer is not taken back on another's word");
    await wait(() => !grantsOf("A").grants.some(g => g.phone === fickle.id) && !grantsOf("A").offers.some(o => o.phone === fickle.id), "and what was held for it there is dropped");
    // Paired with by its own code, it is the user's choice again.
    await fickle.pairVia(selfD.id, (await a.call(selfD.id, "pair.invite")).code, { invite: true });
    assert.deepEqual(fickleRefused, []);
    await wait(() => fickle.online(selfD.id), "paired again by a code, it is back");

    // ---------- forgotten before the computer is back: not brought to it ----------
    await d.stop();
    await wait(() => !a.online(selfD.id), "D is off");
    const text3 = pairCode.encode({ r: await relayNode(), n: [entry(await soon(phone, selfA.id, "pair.invite", { also: [selfD.id] }))] });
    const lost = phoneOf("Lost");
    phones.push(lost);
    lost.start();
    await pairCode.pairAll(lost, text3);
    await wait(() => lost.online(selfA.id), "the lost phone linked with A");
    assert.deepEqual(grantsOf("A").grants.map(g => [g.phone, g.target]), [[lost.id, selfD.id]]);
    await a.forgetPhone(lost.id, { settleMs: 200 });
    assert.deepEqual(grantsOf("A").grants, [], "forgetting the phone drops what was promised to it");
    d = node("D", { port: dPort });
    all.push(d);
    await d.start();
    await wait(() => a.online(selfD.id), "D is back");
    await sleep(1500);
    assert.equal(d.peers().get(lost.id), null, "a forgotten phone is not brought to the computer that was away");
    // Forgotten everywhere after it was brought: gone from the computer that took it on a desktop's word, too.
    await a.forgetPhone(second.id, { settleMs: 200 });
    assert.deepEqual([c.peers().get(second.id), d.peers().get(second.id)], [null, null]);
    assert.equal(grantsOf("A").offers.some(o => o.phone === second.id), false);

    // ---------- a host's grant is given up; a relay's word is not taken ----------
    const text4 = pairCode.encode({ r: await relayNode(), n: [entry(await soon(phone, selfA.id, "pair.invite")), entry(await a.call(selfH.id, "pair.invite", { also: [selfC.id] }))] });
    const viaHost = phoneOf("Via host");
    phones.push(viaHost);
    viaHost.start();
    await pairCode.pairAll(viaHost, text4);
    await wait(() => viaHost.online(selfH.id), "paired with the host");
    await wait(() => grantsOf("H").grants.length === 0, "the host gives up a grant it has no power to carry out");
    assert.equal(c.peers().get(viaHost.id), null);

    // What a host (or a relay) says it has to offer is not taken: the phone asks only desktops. H is made to hold an
    // offer no host could have earned.
    await h.stop();
    fs.writeFileSync(path.join(root, "H", "grants.json"), JSON.stringify({ grants: [], offers: [{ phone: viaHost.id, node: { id: selfD.id, key: Buffer.from(d.identity().noise.publicKey).toString("hex"), name: "D", kind: "desktop" }, expires: Date.now() + 3600000 }] }));
    const h2 = node("H", { kind: "host" });
    all.push(h2);
    await h2.start();
    await wait(() => { viaHost.retryNow(); return viaHost.online(selfH.id); }, "the phone linked with the host again", 60000);
    assert.equal((await soon(viaHost, selfH.id, "peers.offers", { got: [] })).length, 1, "the host does hold an offer");
    await sleep(1500);
    assert.equal(viaHost.peers().some(x => x.id === selfD.id), false, "and the phone did not take it");

    // ---------- a grant goes after its time ----------
    let clock = 1000;
    const dir = path.join(root, "store");
    fs.mkdirSync(dir);
    const store = createGrants({ dir, now: () => clock, ttlMs: 500 });
    store.add({ id: "1".repeat(64), key: "2".repeat(64), name: "P" }, ["3".repeat(64), "3".repeat(64), "1".repeat(64), "bad"]);
    assert.deepEqual(store.pending().map(g => g.target), ["3".repeat(64)], "once, never the phone itself, nothing that is no id");
    // A computer the phone's user forgot: what is promised of it goes, another phone's promise and another computer's stay.
    store.add({ id: "1".repeat(64), key: "2".repeat(64), name: "P" }, ["5".repeat(64)]);
    store.add({ id: "6".repeat(64), key: "7".repeat(64), name: "Q" }, ["5".repeat(64)]);
    assert.equal(store.has("1".repeat(64), "5".repeat(64)), true);
    assert.deepEqual(store.offers("1".repeat(64), [], ["5".repeat(64)]), []);
    assert.deepEqual([store.has("1".repeat(64), "5".repeat(64)), store.has("1".repeat(64), "3".repeat(64)), store.has("6".repeat(64), "5".repeat(64))], [false, true, true]);
    store.offers("6".repeat(64), [], ["5".repeat(64)]);
    assert.deepEqual(store.pending().map(g => g.target), ["3".repeat(64)]);
    store.done("1".repeat(64), { id: "3".repeat(64), key: "4".repeat(64), name: "C", kind: "desktop" });
    assert.deepEqual([store.pending(), store.offers("1".repeat(64))], [[], [{ id: "3".repeat(64), key: "4".repeat(64), name: "C", kind: "desktop" }]]);
    assert.deepEqual(createGrants({ dir, now: () => clock }).offers("1".repeat(64)).length, 1, "read again from the file");
    clock += 600;
    assert.deepEqual(store.offers("1".repeat(64)), [], "an offer nobody took goes too");
    fs.writeFileSync(path.join(dir, "grants.json"), "{ not json");
    assert.deepEqual(createGrants({ dir }).size(), { grants: 0, offers: 0 }, "a damaged file is no grants");

    console.log("phone grants: peers.adopt (who may, a phone's id and key only), a tablet paired while C was off reaches C when it is back - the holder restarted meanwhile -, a computer over the code's size reached at once, a forgotten phone not brought back (and gone everywhere when forgotten later), a host's grant given up, expiry and a damaged file - passed");
  } finally {
    for (const p of phones) { try { p.stop(); } catch {} }
    for (const x of all) { try { await x.stop(); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
