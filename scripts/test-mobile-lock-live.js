// The app's lock on the real page (docs/MOBILE.md 17): the whole phone app, bundled as mobile/scripts/build.mjs
// bundles it and served with its own index.html and CSP, in a headless test Chrome at a small phone's size, paired
// through its own pair screen with a served desktop behind a relay (scripts/phone-test-rig.js), in Bulgarian. The
// test sets a PIN from Computers -> the lock's screen with touches on the pad, sends the app away and back, restarts
// it, removes and sets the lock again, types wrong PINs into the wait, and takes the "Forgot the PIN" way out.
//
// A browser has no fingerprint: that part is the plugin's (scripts/ios-simulator.js asks it in CI) and lock.js's
// (npm run test:mobile-lock). Everything is in one temporary folder, removed at the end; the user's Chrome is not
// touched. Screenshots go to .tmp/ (git-ignored). Needs Chrome and mobile/node_modules (esbuild): not run in CI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const esbuild = require("../mobile/node_modules/esbuild");
const pairCode = require("../src/mesh/pair-code");
const { withPhone, waitFor, sleep, chromePath, launch, session } = require("./phone-test-rig");

const MOBILE = path.join(__dirname, "../mobile");
const SHOTS = path.join(__dirname, "../.tmp");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const W = 360, H = 640;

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
  const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "agentdeck-lock-live-")));
  const errors = [];
  let server, chrome;
  try {
    const site = await bundle();
    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://x").pathname, file = url === "/" ? "/index.html" : url, body = site[file];
      if (!body) { res.writeHead(404).end("not found"); return; }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" }).end(body);
    });
    await new Promise(r => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}/`;
    await fsp.mkdir(SHOTS, { recursive: true });
    chrome = await launch(await chromePath(), path.join(root, "chrome"));

    await withPhone(async ({ host, relay }) => {
      const entry = inv => ({ id: inv.id, k: pairCode.hexToKey(inv.key), c: inv.code, n: inv.name, t: inv.kind });
      const { t: _kind, ...r } = entry(await host.call(relay.self().id, "pair.invite"));
      const payload = pairCode.encode({ r: { ...r, a: "127.0.0.1", p: relay.self().port }, n: [entry(host.invite())] });

      const page = await session(chrome.control, "about:blank");
      chrome.control.on("event", msg => {
        if (msg.sessionId !== page.sessionId) return;
        const p = msg.params;
        if (msg.method === "Runtime.exceptionThrown") errors.push(`page exception: ${p.exceptionDetails?.exception?.description || p.exceptionDetails?.text}`);
        else if (msg.method === "Runtime.consoleAPICalled" && p.type === "error") errors.push(`console.error: ${p.args.map(a => a.value ?? a.description).join(" ")}`);
      });
      for (const d of ["Runtime.enable", "Page.enable"]) await page.send(d);
      await page.send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 2, mobile: true });
      await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await page.send("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'languages', { get: () => ['bg'] }); Object.defineProperty(navigator, 'language', { get: () => 'bg' });" });
      await page.send("Page.navigate", { url: base });
      const has = expr => page.eval(`!!(${expr})`);
      const until = (expr, label, ms) => waitFor(() => has(expr), label, ms);
      const tap = async expr => {
        const pt = await page.eval(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y); return { x, y, ok: !!hit && (hit === el || el.contains(hit)) }; })()`);
        assert.ok(pt, `on the screen: ${expr}`);
        assert.ok(pt.ok, `not covered: ${expr}`);
        await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pt.x, y: pt.y }] });
        await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await sleep(70);
      };
      const shot = async name => fsp.writeFile(path.join(SHOTS, name), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
      // The pad: a digit at a time with a finger, then the tick where the PIN's length is not known.
      const key = d => tap(`document.querySelector('.lock-screen .pin-key[data-d="${d}"]')`);
      const typePin = async (pin, tick = false) => { for (const d of pin) await key(d); if (tick) await tap("document.querySelector('.lock-screen [data-act=ok]')"); };
      const padSays = () => page.eval("document.querySelector('.lock-screen .lock-state')?.textContent ?? null");
      const padTitle = () => page.eval("document.querySelector('.lock-screen h1')?.textContent ?? null");
      const visible = sel => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && getComputedStyle(el).visibility !== 'hidden'; })()`);
      const toastGone = () => page.eval("document.querySelector('#toast').hidden = true");
      // The app leaves the screen and comes back, as the page sees it (both what the page and what @capacitor/app's
      // browser side read: visibilityState and hidden).
      const away = hidden => page.eval(`Object.defineProperty(document, 'visibilityState', { get: () => '${hidden ? "hidden" : "visible"}', configurable: true }); Object.defineProperty(document, 'hidden', { get: () => ${Boolean(hidden)}, configurable: true }); document.dispatchEvent(new Event('visibilitychange'));`);
      const lockRow = "document.querySelector('.computers [data-act=lock]')";
      const toSettings = async () => {
        await until("document.querySelector('.tabbar [data-tab=computers]')", "the tab bar");
        await tap("document.querySelector('.tabbar [data-tab=computers]')");
        await until(lockRow, "the lock's entry on Computers");
        await tap(lockRow);
        await until("document.querySelector('.lock-settings')", "the lock's screen");
      };

      // ---------- paired; no lock yet ----------
      await until("document.querySelector('details.paste')", "pair screen");
      assert.equal(await has("document.querySelector('.lock-screen')"), false, "no lock set: nothing asked at start");
      await tap("document.querySelector('details.paste summary')");
      await until("document.activeElement?.name === 'text'", "paste field focused");
      await page.send("Input.insertText", { text: payload });
      await tap("document.querySelector('[data-form=paste] button[type=submit]')");
      await until("document.querySelector('[data-act=continue]')", "paired", 30000);
      await tap("document.querySelector('[data-act=continue]')");
      await until("document.querySelector('.tabbar [data-tab=computers]')", "inbox");
      await tap("document.querySelector('.tabbar [data-tab=computers]')");
      await until(lockRow, "the lock's entry");
      assert.equal(await page.eval(`${lockRow}.innerText.trim()`), "Заключване");
      const box = await page.eval("(() => { const r = document.querySelector('.computers .foot-actions').getBoundingClientRect(); return { r: r.right, w: innerWidth, sw: document.documentElement.scrollWidth }; })()");
      assert.ok(box.r <= box.w + 1 && box.sw <= box.w + 1, `the three buttons fit ${JSON.stringify(box)}`);
      await shot("lock-live-computers.png");

      // ---------- a PIN, typed twice ----------
      await tap(lockRow);
      await until("document.querySelector('.lock-settings [data-act=set]')", "the lock's screen, nothing set");
      await shot("lock-live-settings-off.png");
      await tap("document.querySelector('.lock-settings [data-act=set]')");
      await until("document.querySelector('.lock-screen')", "the pad for a new PIN");
      assert.equal(await padTitle(), "Нов ПИН");
      assert.equal(await page.eval("document.querySelector('.lock-screen [data-act=ok]').disabled"), true, "nothing typed: no tick");
      await typePin("482");
      assert.equal(await page.eval("document.querySelector('.lock-screen [data-act=ok]').disabled"), true, "three digits are too few");
      await key("1");
      await shot("lock-live-new-pin.png");
      await tap("document.querySelector('.lock-screen [data-act=ok]')");
      await until("document.querySelector('.lock-screen .lock-sub').textContent.includes('Още веднъж')", "asked again");
      await typePin("4822", true);
      await until("document.querySelector('.lock-screen .lock-state').textContent.includes('не съвпадат')", "another PIN the second time: said");
      await typePin("4821", true);
      await typePin("4821", true);
      await until("!document.querySelector('.lock-screen') && document.querySelector('.lock-settings [data-act=change]')", "the PIN is set");
      assert.equal(await visible("#app"), true, "setting the PIN does not lock the app");
      await toastGone();
      const kept = await page.eval("localStorage.getItem('agentdeck.dev-insecure-keystore.lock')");
      // Not "the text holds no 4821": the salt and the hash are random hex, which has those digits now and then.
      assert.ok(kept && /^[0-9a-f]{64}$/.test(JSON.parse(kept).hash) && !Object.values(JSON.parse(kept)).includes("4821"), "a record is kept, and it holds no PIN");
      assert.equal(await page.eval("document.querySelector('.lock-settings [data-act=bio]').disabled"), true, "no fingerprint in a browser: the row is off");
      await shot("lock-live-settings-on.png");

      // ---------- "at once", then away and back ----------
      await tap("document.querySelector('.lock-settings [data-act=after]')");
      await until("document.querySelector('.sheet.menu')", "the times");
      assert.deepEqual(await page.eval("[...document.querySelectorAll('.sheet.menu .menu-label')].map(x => x.textContent)"), ["веднага", "1 мин", "5 мин", "15 мин"]);
      assert.equal(await page.eval("document.querySelector('.lock-settings [data-act=after] .row-sub').textContent"), "веднага", "a new lock locks at once");
      // A longer time weakens the lock: the PIN is asked for; back to "at once" asks for nothing.
      await sleep(350); // the sheet rises
      await tap("document.querySelectorAll('.sheet.menu .menu-item')[1]");
      await until("document.querySelector('.lock-screen [data-act=cancel]')", "a longer time asks for the PIN");
      await typePin("4821");
      await until("!document.querySelector('.lock-screen') && document.querySelector('.lock-settings [data-act=after] .row-sub').textContent === '1 мин'", "a minute");
      await tap("document.querySelector('.lock-settings [data-act=after]')");
      await until("document.querySelector('.sheet.menu')", "the times again");
      await sleep(350);
      await tap("document.querySelector('.sheet.menu .menu-item')");
      await until("!document.querySelector('.sheet.menu') && document.querySelector('.lock-settings [data-act=after] .row-sub').textContent === 'веднага'", "at once again, nothing asked");
      assert.equal(await has("document.querySelector('.lock-screen')"), false);
      // Locked while a question of the lock's own is open: the keys go to the pad on top only.
      await tap("document.querySelector('.lock-settings [data-act=remove]')");
      await until("document.querySelector('.lock-screen [data-act=cancel]')", "the question before removing");
      await away(true);
      await away(false);
      await until("document.querySelectorAll('.lock-screen').length === 2", "locked over the open question");
      for (const d of "4821") await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: d, text: d });
      await until("document.querySelectorAll('.lock-screen').length === 1 && !document.querySelector('.lock-shut')", "open; the question is still there, unanswered");
      assert.ok(await page.eval("localStorage.getItem('agentdeck.dev-insecure-keystore.lock')"), "the lock was not removed by the PIN typed to unlock");
      assert.equal(await page.eval("JSON.parse(localStorage.getItem('agentdeck.dev-insecure-keystore.lock')).fails"), 0);
      await tap("document.querySelector('.lock-screen [data-act=cancel]')");
      await until("!document.querySelector('.lock-screen')", "the question given up");
      await away(true);
      await sleep(100);
      assert.equal(await has("document.querySelector('.lock-screen')"), false, "nothing changes while it is away");
      await away(false);
      await until("document.querySelector('.lock-screen.lock-shut')", "locked on coming back");
      assert.equal(await padTitle(), "AgentDeck е заключен");
      assert.deepEqual([await visible("#app"), await visible("#toast"), await page.eval("document.body.classList.contains('locked')")], [false, false, true], "nothing of the app shows under the lock");
      assert.equal(await has("document.querySelector('.lock-screen [data-act=bio]')"), false, "no fingerprint key where it is off");
      const fit = await page.eval("(() => { const r = document.querySelector('.lock-box').getBoundingClientRect(); return { t: r.top, b: r.bottom, l: r.left, r: r.right, w: innerWidth, h: innerHeight }; })()");
      assert.ok(fit.t >= 0 && fit.b <= fit.h && fit.l >= 0 && fit.r <= fit.w, `the pad is whole on a small phone ${JSON.stringify(fit)}`);
      await shot("lock-live-locked.png");
      // A key of a keyboard does not reach the screen under it, and a touch where a button of the app was finds nothing.
      await typePin("4820");
      await until("document.querySelector('.lock-screen .lock-state').textContent.includes('Грешен ПИН')", "a wrong PIN is said");
      assert.match(await padSays(), /още 4/);
      assert.equal(await has("document.querySelector('.lock-screen.lock-shut')"), true);
      for (const d of "4821") await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: d, text: d });
      await until("!document.querySelector('.lock-screen')", "the right PIN, from a keyboard, opens it");
      assert.deepEqual([await visible("#app"), await page.eval("document.body.classList.contains('locked')")], [true, false]);
      assert.equal(await has("document.querySelector('.lock-settings')"), true, "the screen that was open is there again");

      // ---------- a restart ----------
      await page.send("Page.navigate", { url: base });
      await until("document.querySelector('.lock-screen.lock-shut')", "locked at start");
      assert.equal(await has("document.querySelector('.tabbar')"), false, "nothing is drawn before the PIN");
      await sleep(600);
      assert.equal(host.nodes().some(n => n.kind === "mobile" && n.name !== "Test phone" && n.status === "online"), false, "and nothing is dialled: the computer does not see the phone");
      await typePin("4821");
      await until("!document.querySelector('.lock-screen') && document.querySelector('.tabbar')", "open: the inbox");
      await waitFor(() => host.nodes().some(n => n.kind === "mobile" && n.name !== "Test phone" && n.status === "online"), "the phone links once it is open");

      // ---------- removing asks for the PIN; then a longer one ----------
      await toSettings();
      await tap("document.querySelector('.lock-settings [data-act=remove]')");
      await until("document.querySelector('.lock-screen [data-act=cancel]')", "asked for the PIN, with a way out");
      await tap("document.querySelector('.lock-screen [data-act=cancel]')");
      await until("!document.querySelector('.lock-screen')", "given up");
      assert.equal(await has("document.querySelector('.lock-settings [data-act=change]')"), true, "still set");
      await tap("document.querySelector('.lock-settings [data-act=remove]')");
      await until("document.querySelector('.lock-screen')", "asked again");
      await typePin("4821");
      await until("!document.querySelector('.lock-screen') && document.querySelector('.lock-settings [data-act=set]')", "removed");
      assert.equal(await page.eval("localStorage.getItem('agentdeck.dev-insecure-keystore.lock')"), null);
      await toastGone();
      await tap("document.querySelector('.lock-settings [data-act=set]')");
      await until("document.querySelector('.lock-screen')", "a new PIN");
      await typePin("135790", true);
      await typePin("135790", true);
      await until("!document.querySelector('.lock-screen') && document.querySelector('.lock-settings [data-act=change]')", "a six-digit PIN");

      // ---------- wrong PINs into the wait; the way out ----------
      await page.send("Page.navigate", { url: base });
      await until("document.querySelector('.lock-screen.lock-shut')", "locked at start again");
      assert.equal(await page.eval("document.querySelectorAll('.lock-screen .pin-dots i').length"), 6, "as many dots as the PIN has digits");
      for (let i = 0; i < 5; i++) {
        await typePin("000000");
        await until(`document.querySelector('.lock-screen .lock-state').textContent.trim() && !document.querySelector('.lock-screen .pin-dots i.on')`, `wrong PIN ${i + 1} answered`);
      }
      await until("document.querySelector('.lock-screen .lock-state').textContent.includes('Опитай пак след 0:')", "the fifth costs a wait");
      assert.equal(await page.eval("[...document.querySelectorAll('.lock-screen .pin-key[data-d]')].every(b => b.disabled)"), true, "the keys are off meanwhile");
      await shot("lock-live-wait.png");
      await page.send("Page.navigate", { url: base });
      await until("document.querySelector('.lock-screen .lock-state')?.textContent.includes('Опитай пак след 0:')", "a restart gives no new tries");
      await tap("document.querySelector('.lock-screen [data-act=forgot]')");
      await until("document.querySelector('.lock-ask')", "what forgetting the PIN costs");
      await shot("lock-live-forgot.png");
      await tap("document.querySelector('.lock-ask [data-v=\"0\"]')");
      await until("!document.querySelector('.lock-ask')", "not now");
      assert.equal(await has("document.querySelector('.lock-screen.lock-shut')"), true);
      await tap("document.querySelector('.lock-screen [data-act=forgot]')");
      await until("document.querySelector('.lock-ask')", "asked again");
      await tap("document.querySelector('.lock-ask [data-v=\"1\"]')");
      await until("!document.querySelector('.lock-screen') && document.querySelector('details.paste')", "unpaired: the pair screen");
      assert.deepEqual(await page.eval("['lock', 'identity', 'peers'].map(k => localStorage.getItem('agentdeck.dev-insecure-keystore.' + k))"), [null, null, null], "the lock, the key and the computers are gone");
      assert.equal(await visible("#app"), true);
    });
    assert.deepEqual(errors, [], "no error in the page");
    console.log("mobile lock live (bg, 360x640): a PIN set with the pad (typed twice, a mismatch said), no PIN kept, locked on coming back and at start (nothing shown, nothing dialled), wrong PIN, a keyboard's keys, removing asks for the PIN, a six-digit PIN, five wrong PINs then a wait that survives a restart, Forgot unpairs - passed");
  } finally {
    if (chrome) await chrome.stop();
    if (server) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
