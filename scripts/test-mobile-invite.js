// "Add another device" on the phone (mobile/src/invite.js, docs/MOBILE.md 4.1): a paired phone asks its relay and
// computers for one-time invites and makes the pairing code itself. A relay R (relay only) and desktops A and B on
// loopback; the "phones" are the app's own provider (mobile/src/provider-relay.js) in Node. What this pins:
//   * the ways: one per online relay with the computers behind it; "directly" only for computers the phone dials;
//   * a code made by a paired phone pairs a second device with the relay and both computers, once;
//   * a computer that is offline, or that gives a phone no invites (an older AgentDeck), is left out and named; a
//     relay that gives none fails the whole code before any computer is asked;
//   * without a relay the code carries the computer's own address, and pairs;
//   * a computer that is off can be chosen (through a relay): it is not in the code, and the computers of the code
//     are told it is wanted too; so are the ones over a code's size; with no desktop in the code to hand the device
//     on, they are named as left out;
//   * the QR picture: drawn for the smallest and the largest code, and (where jsQR is installed) read back.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { WebSocket } = require("ws");
const qrcode = require("qrcode-generator");
const { createLinks } = require("../src/mesh/links");
const pairCode = require("../src/mesh/pair-code");
const noise = require("../src/mesh/noise");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentdeck-mobile-invite-"));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wait = async (f, what, ms = 30000) => { for (let i = 0; i < ms / 50; i++) { if (f()) return; await sleep(50); } throw new Error(`timeout: ${what}`); };
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const node = (name, { kind = "desktop", relayOnly = false, port = 0 } = {}) => {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, "node.json"), JSON.stringify({ port }));
  return createLinks({ dir: path.join(root, name), defaultName: name, kind, version: "test", api: method => ({ answered: `${name}:${method}` }), relayOnly, discover: false, log: () => {} });
};
const entry = (inv, extra = {}) => ({ id: inv.id, k: pairCode.hexToKey(inv.key), c: inv.code, n: inv.name, t: inv.kind, ...extra });

(async () => {
  const { createRelayProvider } = await import(pathToFileURL(path.join(__dirname, "../mobile/src/provider-relay.js")).href);
  const { inviteWays, makeInvite, qrPath, MAX_NODES } = await import(pathToFileURL(path.join(__dirname, "../mobile/src/invite.js")).href);
  const all = [], phones = [];
  const phoneOf = name => {
    const p = createRelayProvider({ WebSocket, keypair: noise.generateKeypair(), name, version: "test" });
    phones.push(p);
    return p;
  };
  const paired = rows => rows.map(x => [x.name, x.kind, x.state, x.error]);
  try {
    const rPort = await freePort();
    const r = node("R", { kind: "host", relayOnly: true, port: rPort });
    const a = node("A"), b = node("B");
    all.push(r, a, b);
    const selfR = await r.start(), selfA = await a.start(), selfB = await b.start();
    for (const x of [a, b]) await x.pair("127.0.0.1", rPort, r.self().code);
    await a.pair("127.0.0.1", selfB.port, b.self().code);
    await wait(() => a.online(selfR.id) && a.online(selfB.id) && b.online(selfR.id), "the computers linked");

    // ---------- the first phone, added from the desktop ----------
    const { t: _t, ...relayNode } = entry(await a.call(selfR.id, "pair.invite"));
    const first = phoneOf("Phone");
    await first.start();
    assert.deepEqual(inviteWays(first.nodes()), [], "nothing paired: no way to make a code");
    await first.pairAll(pairCode.encode({ r: { a: "127.0.0.1", p: rPort, ...relayNode }, n: [entry(a.invite()), entry(await a.call(selfB.id, "pair.invite"))] }));
    await wait(() => first.nodes().length === 3 && first.nodes().every(n => n.status === "online"), "the phone linked with R, A and B");

    // ---------- the ways ----------
    let ways = inviteWays(first.nodes());
    assert.deepEqual(ways.map(w => [w.relay, w.name, w.computers.map(c => [c.name, c.ok, c.why]).sort()]), [[selfR.id, "R", [["A", true, ""], ["B", true, ""]]]], "through the relay; nothing is dialled directly");

    // ---------- a code made on the phone pairs a tablet ----------
    const made = await makeInvite({ provider: first, relay: selfR.id, ids: [selfB.id, selfA.id] });
    assert.equal(made.ok, true, JSON.stringify(made));
    assert.deepEqual([made.included, made.skipped], [["B", "A"], []], "in the order asked for");
    assert.ok(made.expires > Date.now() + 9 * 60 * 1000 && made.expires <= Date.now() + 10 * 60 * 1000, "ten minutes");
    const p = pairCode.decode(made.text);
    assert.deepEqual([p.r.a, p.r.p, p.r.id, p.r.n], ["127.0.0.1", rPort, selfR.id, "R"], "the relay as this phone dials it");
    assert.deepEqual(p.n.map(x => [x.id, x.t, x.a]), [[selfB.id, "desktop", undefined], [selfA.id, "desktop", undefined]]);
    const tablet = phoneOf("Tablet");
    await tablet.start();
    assert.deepEqual(paired(await tablet.pairAll(made.text)), [["R", "relay", "paired", ""], ["B", "desktop", "paired", ""], ["A", "desktop", "paired", ""]]);
    await wait(() => tablet.nodes().every(n => n.status === "online"), "the tablet linked");
    assert.equal((await tablet.request(selfB.id, "sessions.list")).answered, "B:sessions.list", "the tablet uses B");
    assert.equal(a.peers().get(tablet.id)?.kind, "mobile", "A knows the tablet as a phone");
    await sleep(1100);
    const third = phoneOf("Third");
    await third.start();
    assert.deepEqual((await third.pairAll(made.text)).map(x => x.error), ["inviteExpired", "inviteExpired", "inviteExpired"], "the code works once");
    // A device added this way may add the next one.
    assert.equal((await makeInvite({ provider: tablet, relay: selfR.id, ids: [selfA.id] })).ok, true);

    // ---------- a computer that gives a phone no invites; a relay that gives none ----------
    const asked = [];
    const refusing = (...ids) => ({ nodes: () => first.nodes(), request: (id, method, ...rest) => {
      asked.push(id);
      return ids.includes(id) && method === "pair.invite" ? Promise.reject(Object.assign(new Error("no"), { code: "notAllowed" })) : first.request(id, method, ...rest);
    } });
    const partly = await makeInvite({ provider: refusing(selfB.id), relay: selfR.id, ids: [selfA.id, selfB.id] });
    assert.deepEqual([partly.ok, partly.included, partly.skipped], [true, ["A"], [{ name: "B", code: "outdated" }]]);
    assert.deepEqual(pairCode.decode(partly.text).n.map(x => x.id), [selfA.id]);
    asked.length = 0;
    assert.deepEqual(await makeInvite({ provider: refusing(selfR.id), relay: selfR.id, ids: [selfA.id, selfB.id] }), { ok: false, code: "outdated", name: "R", skipped: [] });
    assert.deepEqual(asked, [selfR.id], "no computer's invite is spent on a code that cannot be made");
    assert.deepEqual(await makeInvite({ provider: refusing(selfA.id, selfB.id), relay: selfR.id, ids: [selfA.id, selfB.id] }),
      { ok: false, code: "noComputers", name: "", skipped: [{ name: "A", code: "outdated" }, { name: "B", code: "outdated" }] });
    assert.deepEqual(await makeInvite({ provider: first, relay: "", ids: [selfA.id] }), { ok: false, code: "offline", name: "", skipped: [] }, "no such way");

    // ---------- without a relay: the computer's own address ----------
    const lan = phoneOf("Lan phone");
    await lan.start();
    await lan.pairAll(pairCode.encode({ r: null, n: [entry(a.invite(), { a: "127.0.0.1", p: selfA.port })] }));
    await wait(() => lan.nodes().some(n => n.id === selfA.id && n.status === "online"), "the phone linked with A directly");
    const lanWays = inviteWays(lan.nodes());
    assert.deepEqual(lanWays.map(w => [w.relay, w.computers.filter(c => c.ok).map(c => c.name)]), [["", ["A"]]], "A is dialled directly");
    const direct = await makeInvite({ provider: lan, relay: "", ids: lanWays[0].computers.map(c => c.id) });
    assert.equal(direct.ok, true, JSON.stringify(direct));
    const d = pairCode.decode(direct.text);
    assert.deepEqual([d.r, d.n.map(x => [x.id, x.a, x.p])], [null, [[selfA.id, "127.0.0.1", selfA.port]]]);
    const lanTablet = phoneOf("Lan tablet");
    await lanTablet.start();
    assert.deepEqual(paired(await lanTablet.pairAll(direct.text)), [["A", "desktop", "paired", ""]]);

    // ---------- a computer that went away ----------
    await b.stop();
    await wait(() => first.nodes().find(n => n.id === selfB.id)?.status !== "online", "B seen offline");
    ways = inviteWays(first.nodes());
    assert.deepEqual(ways[0].computers.find(c => c.id === selfB.id), { id: selfB.id, name: "B", kind: "desktop", ok: false, why: "offline", later: true }, "off, and still to be chosen: reached later");
    // B is not in the code; A - a desktop of the code - is told that B is wanted too (scripts/test-phone-grants.js
    // follows that to the end).
    const told = [];
    const listening = { nodes: () => first.nodes(), request: (id, method, params, ...rest) => { told.push([id, params]); return first.request(id, method, params, ...rest); } };
    const without = await makeInvite({ provider: listening, relay: selfR.id, ids: [selfA.id, selfB.id] });
    assert.deepEqual([without.ok, without.included, without.later, without.skipped], [true, ["A"], ["B"], []]);
    assert.deepEqual(told, [[selfR.id, { also: [selfB.id] }], [selfA.id, { also: [selfB.id] }]]);
    assert.deepEqual(pairCode.decode(without.text).n.map(x => x.id), [selfA.id]);
    // Without a relay there is no way to a computer that is off: it cannot be chosen.
    assert.equal(inviteWays(lan.nodes())[0].computers.every(c => !c.later), true);

    // ---------- more computers than a code holds (a made-up provider) ----------
    const hex = n => n.toString(16).padStart(2, "0").repeat(32);
    const many = [{ id: hex(1), name: "Relay", kind: "relay", status: "online", hub: true, address: "relay.example.org", port: 7421, via: [] },
      ...Array.from({ length: MAX_NODES + 2 }, (_, i) => ({ id: hex(i + 2), name: `PC${i}`, kind: "desktop", status: "online", hub: false, via: [hex(1)] }))];
    const fake = { nodes: () => many, request: async (id, _method, params) => ({ also: params?.also || [], id, key: hex(parseInt(id.slice(0, 2), 16) + 100), name: many.find(n => n.id === id).name, kind: "desktop", code: "0123-4567-89AB-CDEF-GHJK-MNPQ-RS", expires: Date.now() + 600000 }) };
    const big = await makeInvite({ provider: fake, relay: hex(1), ids: many.slice(1).map(n => n.id) });
    assert.deepEqual([big.ok, big.included.length, big.later, big.skipped], [true, MAX_NODES, [`PC${MAX_NODES}`, `PC${MAX_NODES + 1}`], []], "the ones over the code's size are reached right after it");
    // No desktop in the code that could hand the device on (only hosts, or an AgentDeck behind this app): said.
    for (const patch of [{ kind: "headless" }, { outdated: true }]) {
      const hosts = { ...fake, nodes: () => many.map(n => (n.kind === "relay" ? n : { ...n, ...patch })) };
      const none = await makeInvite({ provider: hosts, relay: hex(1), ids: many.slice(1).map(n => n.id) });
      assert.deepEqual([none.ok, none.included.length, none.later, none.skipped.map(x => x.code)], [true, MAX_NODES, [], ["needsDesktop", "needsDesktop"]]);
    }
    // A desktop of the code that is not paired with the computer keeps nothing of it: not promised.
    const strangers = { ...fake, request: async (id, method, params) => ({ ...(await fake.request(id, method, params)), also: (params?.also || []).slice(0, 1) }) };
    const half = await makeInvite({ provider: strangers, relay: hex(1), ids: many.slice(1).map(n => n.id) });
    assert.deepEqual([half.later, half.skipped], [[`PC${MAX_NODES}`], [{ name: `PC${MAX_NODES + 1}`, code: "needsDesktop" }]]);
    // Hosts first and more than a code holds: the desktop that can hand the rest on takes the last place.
    const mixed = { ...fake, nodes: () => many.map((n, i) => (n.kind === "relay" || i === MAX_NODES + 2 ? n : { ...n, kind: "headless" })), request: async (id, m, p) => ({ ...(await fake.request(id, m, p)), kind: id === many[MAX_NODES + 2].id ? "desktop" : "host" }) };
    const led = await makeInvite({ provider: mixed, relay: hex(1), ids: many.slice(1).map(n => n.id) });
    assert.deepEqual([led.ok, led.included.length, led.included.at(-1), led.later, led.skipped], [true, MAX_NODES, `PC${MAX_NODES + 1}`, [`PC${MAX_NODES - 1}`, `PC${MAX_NODES}`], []]);
    // A computer this phone dials directly is in the relay's way all the same, when the relay has a route to it.
    const near = [many[0], { ...many[1], hub: true, address: "192.168.1.5", port: 7421, via: [] }];
    assert.deepEqual(inviteWays(near).map(w => w.relay), [""]);
    assert.deepEqual(inviteWays(near, [{ id: many[1].id, via: hex(1) }]).map(w => [w.relay, w.computers[0].ok]), [[hex(1), true], ["", true]]);
    // Twelve long names: cut, so that the code stays one a camera reads (pair-code.js fit).
    const named = { ...fake, nodes: () => many.map(n => ({ ...n, name: "Компютърът на бюрото в голямата стая ".repeat(2).slice(0, 60) })) };
    const long = await makeInvite({ provider: { ...named, request: async (id, m, p) => ({ ...(await fake.request(id, m, p)), name: named.nodes()[0].name }) }, relay: hex(1), ids: many.slice(1).map(n => n.id) });
    assert.equal(long.ok, true);
    assert.ok(long.text.length <= pairCode.FIT_TEXT, `${long.text.length} characters`);
    assert.ok(pairCode.decode(long.text).n.every(x => x.n.length > 0 && named.nodes()[0].name.startsWith(x.n)));
    const wrong = await makeInvite({ provider: { ...fake, request: async id => ({ ...(await fake.request(id)), id: hex(99) }) }, relay: hex(1), ids: [hex(2)] });
    assert.deepEqual([wrong.ok, wrong.code], [false, "invalidData"], "an answer that names another node is no invite");

    // ---------- the picture ----------
    let jsQR = null;
    try { jsQR = require("../mobile/node_modules/jsqr"); jsQR = jsQR.default || jsQR; } catch {}
    for (const text of [direct.text, made.text, big.text]) {
      const qr = qrPath(qrcode, text);
      assert.ok(qr && qr.size >= 21 + 8 && qr.path.startsWith("M"), "drawn, with the quiet zone");
      if (!jsQR) continue;
      // Dark on white, 4 px a module: what a camera would see.
      const k = 4, side = qr.size * k, px = new Uint8ClampedArray(side * side * 4).fill(255);
      for (const m of qr.path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
        for (let y = m[2] * k; y < (Number(m[2]) + 1) * k; y++) for (let x = m[1] * k; x < (Number(m[1]) + 1) * k; x++) px.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
      }
      assert.equal(jsQR(px, side, side, { inversionAttempts: "dontInvert" })?.data, text, "the app's own scanner reads it back");
    }
    assert.equal(qrPath(qrcode, "x".repeat(5000)), null, "what fits no code is not drawn");

    console.log(`mobile invite: ways (relay / direct), a code made on a paired phone pairs a tablet once (and the tablet makes the next), an outdated computer left out, an outdated relay fails before any computer is asked, no relay, an offline computer, more than ${MAX_NODES} computers, a forged answer, the QR picture${jsQR ? " read back by jsQR" : " (jsQR not installed: not read back)"} - passed`);
  } finally {
    for (const p of phones) { try { p.stop(); } catch {} }
    for (const x of all) { try { await x.stop(); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
