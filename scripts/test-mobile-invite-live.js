// "Add another device" on the real page (docs/MOBILE.md 4.1): the whole phone app, bundled as mobile/scripts/build.mjs
// bundles it and served with its own index.html and CSP, in a headless test Chrome at a phone's size, paired through
// its own pair screen with a served desktop behind a relay (scripts/phone-test-rig.js). The test goes Computers ->
// "Add another device" -> "Show the code", then reads the QR code off the screen as a camera would (the picture's
// pixels, decoded by the app's own scanner library) and pairs a second device with what it read.
//
// Everything is in one temporary folder, removed at the end. The user's Chrome and profile are not touched.
// Screenshots go to .tmp/ (git-ignored). Needs Chrome and mobile/node_modules (esbuild, jsqr): not run in CI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { pathToFileURL } = require("node:url");
const { WebSocket } = require("ws");
const esbuild = require("../mobile/node_modules/esbuild");
const jsQRModule = require("../mobile/node_modules/jsqr");
const pairCode = require("../src/mesh/pair-code");
const noise = require("../src/mesh/noise");
const { withPhone, waitFor, sleep, chromePath, launch, session } = require("./phone-test-rig");

const jsQR = jsQRModule.default || jsQRModule;
const MOBILE = path.join(__dirname, "../mobile");
const SHOTS = path.join(__dirname, "../.tmp");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

async function bundle() {
  const r = await esbuild.build({
    absWorkingDir: MOBILE, entryPoints: { app: "src/main.js", style: "src/style.css" }, outdir: path.join(os.tmpdir(), "unused"),
    bundle: true, format: "iife", target: ["chrome100", "safari15"], minify: false, write: false, logLevel: "silent"
  });
  const files = { "/index.html": await fsp.readFile(path.join(MOBILE, "static/index.html")), "/icon.svg": await fsp.readFile(path.join(MOBILE, "static/icon.svg")) };
  for (const f of r.outputFiles) files["/" + path.basename(f.path)] = Buffer.from(f.contents);
  return files;
}

async function main() {
  const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "agentdeck-invite-live-")));
  const errors = [];
  let server, chrome, tablet;
  try {
    const site = await bundle();
    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://x").pathname, file = url === "/" ? "/index.html" : url, body = site[file];
      if (!body) { res.writeHead(404).end("not found"); return; }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" }).end(body);
    });
    await new Promise(r => server.listen(0, "127.0.0.1", r));
    await fsp.mkdir(SHOTS, { recursive: true });
    chrome = await launch(await chromePath(), path.join(root, "chrome"));

    await withPhone(async ({ host, relay }) => {
      const entry = inv => ({ id: inv.id, k: pairCode.hexToKey(inv.key), c: inv.code, n: inv.name, t: inv.kind });
      // A fresh code for every page: an invite works once.
      const freshPayload = async () => {
        const { t: _kind, ...r } = entry(await host.call(relay.self().id, "pair.invite"));
        return pairCode.encode({ r: { ...r, a: "127.0.0.1", p: relay.self().port }, n: [entry(host.invite())] });
      };

      for (const [lang, w, h] of [["en", 390, 844], ["bg", 360, 640]]) {
        const page = await session(chrome.control, "about:blank");
        chrome.control.on("event", msg => {
          if (msg.sessionId !== page.sessionId) return;
          const p = msg.params;
          if (msg.method === "Runtime.exceptionThrown") errors.push(`page exception: ${p.exceptionDetails?.exception?.description || p.exceptionDetails?.text}`);
          else if (msg.method === "Runtime.consoleAPICalled" && p.type === "error") errors.push(`console.error: ${p.args.map(a => a.value ?? a.description).join(" ")}`);
        });
        for (const d of ["Runtime.enable", "Page.enable"]) await page.send(d);
        await page.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 2, mobile: true });
        await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(navigator, 'languages', { get: () => ['${lang}'] }); Object.defineProperty(navigator, 'language', { get: () => '${lang}' });` });
        await page.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });
        const has = expr => page.eval(`!!(${expr})`);
        const until = (expr, label, ms) => waitFor(() => has(expr), `${lang}: ${label}`, ms);
        const tap = async expr => {
          const pt = await page.eval(`(() => { const el = ${expr}; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
          await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [pt] });
          await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await sleep(80);
        };
        const shot = async name => fsp.writeFile(path.join(SHOTS, name), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));

        // ---------- paired as a user pairs: the pasted text (the second page finds the phone paired: one profile) ----------
        await until("document.querySelector('details.paste, .tabbar')", "the app started");
        if (await has("document.querySelector('details.paste')")) {
        await tap("document.querySelector('details.paste summary')");
        await until("document.activeElement?.name === 'text'", "paste field focused");
        await page.send("Input.insertText", { text: await freshPayload() });
        await tap("document.querySelector('[data-form=paste] button[type=submit]')");
        await until("document.querySelector('[data-act=continue]')", "paired", 30000);
        await tap("document.querySelector('[data-act=continue]')");
        }

        // ---------- Computers -> Add another device ----------
        await until("document.querySelector('.tabbar [data-tab=computers]')", "inbox");
        await tap("document.querySelector('.tabbar [data-tab=computers]')");
        await until("document.querySelector('[data-open]') && document.querySelector('.node-row .dot.st-idle')", "the computer online");
        await until("document.querySelector('[data-act=invite]')", "the row that adds a device");
        await shot(`invite-live-${lang}-computers.png`);
        await tap("document.querySelector('[data-act=invite]')");
        await until("document.querySelector('.invite input[type=checkbox]:checked')", "the computer ticked");
        assert.equal(await has("document.querySelector('.invite input[type=radio]')"), false, "one way: nothing to choose");
        await shot(`invite-live-${lang}-choose.png`);
        // Unticked, there is nothing to make a code of.
        await tap("document.querySelector('.invite input[type=checkbox]')");
        await until("document.querySelector('[data-act=make]').disabled", "no computer: the button is off");
        await tap("document.querySelector('.invite input[type=checkbox]')");
        await until("!document.querySelector('[data-act=make]').disabled", "ticked again");
        await tap("document.querySelector('[data-act=make]')");
        await until("document.querySelector('.invite-qr svg')", "the code drawn", 20000);
        await shot(`invite-live-${lang}-code.png`);

        // ---------- on the screen ----------
        const box = await page.eval(`(() => { const r = document.querySelector('.invite-qr').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: innerWidth, h: innerHeight, sw: document.documentElement.scrollWidth }; })()`);
        assert.ok(box.l >= 0 && box.r <= box.w + 1 && box.sw <= box.w + 1, `${lang}: the code fits the width ${JSON.stringify(box)}`);
        assert.ok(box.t >= 0 && box.b <= box.h, `${lang}: the whole code is on the screen without scrolling ${JSON.stringify(box)}`);
        assert.ok(box.r - box.l >= 220, `${lang}: big enough to scan`);
        assert.equal(await page.eval("(document.body.innerText.match(/\\b(invite|err|common)\\.[a-z][A-Za-z]+\\b/g) || []).join()"), "", `${lang}: no raw text key`);
        assert.match(await page.eval("document.querySelector('[data-left]').textContent"), /^(10:00|9:\d\d)$/, "the time left");

        // ---------- read off the screen, as a camera reads it ----------
        const shotPng = await page.eval(`(async () => {
          const svg = document.querySelector('.invite-qr svg'), side = 900;
          const img = new Image();
          img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
          await img.decode();
          const c = document.createElement('canvas'); c.width = c.height = side;
          const g = c.getContext('2d'); g.drawImage(img, 0, 0, side, side);
          const d = g.getImageData(0, 0, side, side).data;
          let s = ''; for (let i = 0; i < d.length; i += 4) s += d[i] < 128 ? '1' : '0';
          return s;
        })()`);
        const side = 900, px = new Uint8ClampedArray(side * side * 4).fill(255);
        for (let i = 0; i < shotPng.length; i++) if (shotPng[i] === "1") px.fill(0, i * 4, i * 4 + 3);
        const read = jsQR(px, side, side, { inversionAttempts: "dontInvert" })?.data;
        assert.ok(read?.startsWith("AGENTDECK-PAIR:2:"), `${lang}: the code on the screen is read`);
        if (lang === "en") {
          const { createRelayProvider } = await import(pathToFileURL(path.join(__dirname, "../mobile/src/provider-relay.js")).href);
          tablet = createRelayProvider({ WebSocket, keypair: noise.generateKeypair(), name: "Tablet", version: "test" });
          await tablet.start();
          const rows = await tablet.pairAll(read);
          assert.deepEqual(rows.map(x => [x.kind, x.state, x.error]), [["relay", "paired", ""], ["desktop", "paired", ""]], "a second device pairs with what the screen showed");
          await waitFor(() => tablet.online(host.self().id), "the tablet linked to the computer");
          assert.ok(host.nodes().some(n => n.id === tablet.id && n.kind === "mobile"), "the computer lists it as a phone");
        }
        await tap("document.querySelector('[data-act=done]')");
        await until("document.querySelector('[data-act=invite]')", "back at the computers");
      }
    });
    assert.deepEqual(errors, [], "no error in the page");
    console.log("mobile invite live: Computers -> Add another device -> the code on the screen (en 390x844, bg 360x640), whole and wide enough, read back from the picture, a second device paired with it - passed");
  } finally {
    try { tablet?.stop(); } catch {}
    if (chrome) await chrome.stop();
    if (server) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
