// The app's QR scanner on a code of twelve computers (mobile/src/screens/scan.js, src/mesh/pair-code.js MAX_NODES): the
// whole phone app in a headless test Chrome whose camera is a made-up one playing a 1920x1080 picture of the code -
// the largest code there is (a relay with a domain name and twelve computers, 125 modules a side), sitting in the
// viewfinder's frame, a little turned and blurred. The app's own "Scan" must read it and list all thirteen nodes.
// Then the same code small in the frame (under four pixels a module), to know how much room there is.
//
// Everything is in one temporary folder, removed at the end. Needs Chrome and mobile/node_modules: not run in CI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const qrcode = require("qrcode-generator");
const esbuild = require("../mobile/node_modules/esbuild");
const pairCode = require("../src/mesh/pair-code");
const { waitFor, chromePath, launch, session } = require("./phone-test-rig");

const MOBILE = path.join(__dirname, "../mobile");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const hex = n => n.toString(16).padStart(2, "0").repeat(32);

// A camera frame (the Y plane, 1920x1080) with the code in its middle, `fill` of the frame's height wide, turned by
// `angle` and softened: what a hand-held tablet sees of a phone's screen.
function picture(text, { fill, angle, blur }) {
  const q = qrcode(0, "L"); q.addData(text, "Alphanumeric"); q.make();
  const n = q.getModuleCount(), quiet = 4, W = 1920, H = 1080, size = H * fill, ppm = size / (n + 2 * quiet);
  let luma = new Float32Array(W * H);
  const cx = W / 2, cy = H / 2, cos = Math.cos(angle), sin = Math.sin(angle);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let acc = 0;
    for (let s = 0; s < 4; s++) {
      const px = x + (s % 2 ? 0.75 : 0.25) - cx, py = y + (s > 1 ? 0.75 : 0.25) - cy;
      const u = (px * cos + py * sin + size / 2) / ppm - quiet, v = (-px * sin + py * cos + size / 2) / ppm - quiet;
      const inside = u >= -quiet && v >= -quiet && u < n + quiet && v < n + quiet;
      acc += !inside ? 70 : u >= 0 && v >= 0 && u < n && v < n && q.isDark(Math.floor(v), Math.floor(u)) ? 30 : 225;
    }
    luma[y * W + x] = acc / 4;
  }
  for (let pass = 0; pass < blur; pass++) {
    const b = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) b[y * W + x] = (luma[y * W + x] * 4 + luma[y * W + x - 1] + luma[y * W + x + 1] + luma[(y - 1) * W + x] + luma[(y + 1) * W + x]) / 8;
    luma = b;
  }
  return { luma: Buffer.from(Uint8Array.from(luma, v => Math.max(16, Math.min(235, v)))), ppm, modules: n };
}
// A few frames of it as a .y4m file, which Chrome plays in a loop as the camera.
async function y4m(file, luma) {
  const chroma = Buffer.alloc((1920 * 1080) / 2, 128);
  const out = fs.createWriteStream(file);
  out.write("YUV4MPEG2 W1920 H1080 F10:1 Ip A1:1 C420jpeg\n");
  for (let i = 0; i < 3; i++) { out.write("FRAME\n"); out.write(luma); out.write(chroma); }
  await new Promise(r => out.end(r));
}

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
  const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "agentdeck-scan-live-")));
  let server;
  const browsers = [];
  try {
    const node = (i, name, extra = {}) => ({ id: hex(i), k: pairCode.hexToKey(hex(i + 100)), c: "0123-4567-89AB-CDEF-GHJK-MNPQ-RS", n: name, ...extra });
    const text = pairCode.encode({ r: { ...node(1, "VPS relay"), a: "relay.example.com", p: 7421 }, n: Array.from({ length: pairCode.MAX_NODES }, (_, i) => node(i + 2, `DESKTOP-PC${i}`, { t: "desktop" })) });
    const site = await bundle();
    server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://x").pathname, file = url === "/" ? "/index.html" : url, body = site[file];
      if (!body) { res.writeHead(404).end("not found"); return; }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" }).end(body);
    });
    await new Promise(r => server.listen(0, "127.0.0.1", r));
    const said = [];
    // In the viewfinder's frame (68% of the square), and small in it.
    for (const [label, view] of [["in the frame", { fill: 0.68, angle: 0.07, blur: 1 }], ["small", { fill: 0.46, angle: 0.07, blur: 1 }]]) {
      const pic = picture(text, view), file = path.join(root, `${label.replace(/\W/g, "-")}.y4m`);
      await y4m(file, pic.luma);
      const chrome = await launch(await chromePath(), path.join(root, `chrome-${said.length}`), ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${file}`]);
      browsers.push(chrome);
      const page = await session(chrome.control, "about:blank");
      for (const d of ["Runtime.enable", "Page.enable"]) await page.send(d);
      await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await page.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` });
      await waitFor(() => page.eval("!!document.querySelector('[data-act=scan]')"), "pair screen");
      await page.eval("document.querySelector('[data-act=scan]').click()");
      const read = await waitFor(async () => {
        const cam = await page.eval("(() => { const v = document.querySelector('.scan video'); return v && v.videoWidth ? v.videoWidth + 'x' + v.videoHeight : ''; })()");
        if (cam) assert.equal(cam, "1920x1080", "the scanner asks the camera for 1080p");
        return page.eval("!!document.querySelector('.pairing')");
      }, `${label}: the code read`, 20000).then(() => true, e => { if (e.code === "ERR_ASSERTION") throw e; return false; });
      said.push(`${label}: ${pic.modules + 8} modules with the quiet zone, ${pic.ppm.toFixed(1)} px a module - ${read ? "read" : "not read"}`);
      if (label === "in the frame") {
        assert.equal(read, true, "the largest code, in the viewfinder's frame, is read");
        await waitFor(() => page.eval("document.querySelectorAll('.pairing .node-row').length === 13"), "the relay and twelve computers listed");
        assert.deepEqual(await page.eval("[...document.querySelectorAll('.pairing .node-row .name')].map(x => x.textContent)"), ["VPS relay", ...Array.from({ length: 12 }, (_, i) => `DESKTOP-PC${i}`)]);
      }
      await chrome.stop();
      browsers.pop();
    }
    console.log(`mobile scan live: a code of ${pairCode.MAX_NODES} computers (${text.length} characters) through the app's scanner with a made-up 1080p camera - ${said.join("; ")} - passed`);
  } finally {
    for (const b of browsers) await b.stop().catch(() => {});
    if (server) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
main().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
