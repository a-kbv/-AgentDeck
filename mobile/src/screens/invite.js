// "Add another device": a pairing code made on this phone for a tablet or another phone to scan (invite.js). First
// what goes into it - through which relay (asked only when there is more than one way) and which computers - then
// the QR code, dark on white whatever the app's colours (a scanner does not read an inverted one), the same text to
// copy, and how long it lasts. The invites in it work once and for ten minutes; a code left on the screen past that
// is taken down.
import qrcode from "qrcode-generator";
import { t, errorText } from "../i18n.js";
import { esc } from "../util.js";
import { icon } from "../icons.js";
import { header, wireBack } from "./parts.js";
import { copyText } from "../phone.js";
import { inviteWays, makeInvite, qrPath, MAX_NODES } from "../invite.js";

// Why a computer is not in the code, in words.
const why = code => code === "outdated" ? t("invite.outdated") : code === "needsRelay" ? t("invite.needsRelay")
  : code === "tooMany" ? t("invite.tooMany", { n: MAX_NODES }) : code === "needsDesktop" ? t("invite.needsDesktop") : errorText(code);
// May the computer be ticked: one that is on, or one that is off and reached later.
const can = c => c.ok || c.later;

export function render(el, ctx) {
  const provider = ctx.store.provider;
  el.innerHTML = `${header(t("invite.title"), { back: true })}<main class="body invite"></main>`;
  wireBack(el, ctx);
  const body = el.querySelector(".invite");
  let relay = null; // the chosen way's relay ("" - directly); null until the first look at the ways
  const off = new Set(); // the computers unticked
  let made = null, busy = false, error = "", timer = 0, gone = false;

  const kindIcon = k => icon(k === "headless" ? "server" : "computer");

  function choose() {
    const ways = inviteWays(provider.nodes(), provider.routes?.() || []);
    if (relay === null || !ways.some(w => w.relay === relay)) relay = ways[0]?.relay ?? "";
    const way = ways.find(w => w.relay === relay);
    if (!way) {
      body.innerHTML = `<div class="note warn" role="status">${icon("alert")}<div class="note-text">${esc(t("invite.nothing"))}</div></div>`;
      return;
    }
    const picked = way.computers.filter(c => can(c) && !off.has(c.id));
    const inCode = picked.filter(c => c.ok);
    body.innerHTML = `<p class="lead">${esc(t("invite.lead"))}</p>
      ${ways.length > 1 ? `<h2 class="group">${esc(t("invite.through"))}</h2>
        <div class="cards">${ways.map(w => `<label class="node-row pick"><input type="radio" name="way" value="${esc(w.relay)}"${w.relay === relay ? " checked" : ""}>
          <span class="node-ic">${icon(w.relay ? "wifi" : "link")}</span>
          <span class="row-main"><span class="row-title"><span class="name">${esc(w.relay ? w.name : t("invite.direct"))}</span></span>
          ${w.relay ? "" : `<span class="row-sub">${esc(t("invite.directHint"))}</span>`}</span></label>`).join("")}</div>` : ""}
      <h2 class="group">${esc(t("invite.computers"))}</h2>
      <div class="cards">${way.computers.map(c => `<label class="node-row pick${c.ok ? "" : " off"}"><input type="checkbox" value="${esc(c.id)}"${can(c) && !off.has(c.id) ? " checked" : ""}${can(c) ? "" : " disabled"}>
        <span class="node-ic">${kindIcon(c.kind)}</span>
        <span class="row-main"><span class="row-title"><span class="name">${esc(c.name)}</span></span>
        ${c.ok ? "" : `<span class="row-sub">${esc(c.later ? t("invite.offLater") : why(c.why))}</span>`}</span></label>`).join("")}</div>
      ${inCode.length > MAX_NODES ? `<p class="fine">${esc(t("invite.overLater", { n: MAX_NODES }))}</p>` : ""}
      ${error ? `<p class="form-state bad" role="alert">${esc(error)}</p>` : ""}
      <div class="foot-actions"><button class="btn primary" data-act="make"${busy || !inCode.length ? " disabled" : ""}>${busy ? '<i class="spinner"></i>' : icon("scan")}<span>${esc(t(busy ? "invite.making" : "invite.make"))}</span></button></div>`;
  }

  function left() {
    const s = Math.max(0, Math.round((made.expires - Date.now()) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  function show() {
    const qr = qrPath(qrcode, made.text);
    body.innerHTML = `<p class="lead">${esc(t("invite.scanIt"))}</p>
      ${qr ? `<div class="invite-qr"><svg viewBox="0 0 ${qr.size} ${qr.size}" shape-rendering="crispEdges" role="img" aria-label="${esc(t("invite.qr"))}"><rect width="${qr.size}" height="${qr.size}" fill="#fff"/><path d="${qr.path}" fill="#000"/></svg></div>`
        : `<div class="note warn" role="status">${icon("alert")}<div class="note-text">${esc(t("invite.noQr"))}</div></div>`}
      <p class="hint" role="timer">${esc(t("invite.expires"))} <b data-left>${left()}</b></p>
      <p class="summary">${esc(t("invite.included", { names: made.included.join(", ") }))}</p>
      ${made.later.length ? `<p class="summary">${esc(t("invite.later", { names: made.later.join(", ") }))}</p>` : ""}
      ${made.skipped.length ? `<p class="summary">${esc(t("invite.skipped"))} ${made.skipped.map(x => `${esc(x.name)} <span class="bad">(${esc(why(x.code))})</span>`).join(", ")}</p>` : ""}
      <p class="fine">${esc(t("invite.once"))}</p>
      <div class="foot-actions"><button class="btn sm" data-act="copy">${icon("copy")}<span>${esc(t("invite.copy"))}</span></button>
        <button class="btn sm primary" data-act="done">${esc(t("common.done"))}</button></div>`;
    clearInterval(timer);
    timer = setInterval(() => {
      if (Date.now() >= made.expires) { made = null; error = t("invite.expired"); return draw(); }
      const b = body.querySelector("[data-left]");
      if (b) b.textContent = left();
    }, 1000);
  }
  function draw() {
    if (gone) return;
    if (!made) clearInterval(timer);
    if (made) show(); else choose();
  }

  body.onchange = e => {
    if (made) return;
    if (e.target.name === "way") relay = e.target.value;
    else if (e.target.type === "checkbox") { if (e.target.checked) off.delete(e.target.value); else off.add(e.target.value); }
    error = "";
    draw();
  };
  body.onclick = async e => {
    const act = e.target.closest("button")?.dataset.act;
    if (act === "done") return ctx.back();
    if (act === "copy") {
      try { await copyText(made.text); ctx.toast(t("invite.copied")); } catch (err) { ctx.fail(err); }
      return;
    }
    if (act !== "make" || busy) return;
    const way = inviteWays(provider.nodes(), provider.routes?.() || []).find(w => w.relay === relay);
    if (!way) return draw();
    // Whoever holds the phone could let a device of theirs in: with the app's lock set, it is asked for again.
    if (!await ctx.owner()) return;
    busy = true;
    error = "";
    draw();
    const r = await makeInvite({ provider, relay, ids: way.computers.filter(c => can(c) && !off.has(c.id)).map(c => c.id) })
      .catch(err => ({ ok: false, code: err?.code || "failed", name: "", skipped: [] }));
    busy = false;
    if (r.ok) made = r;
    else {
      const first = r.skipped.find(x => x.code !== "tooMany");
      error = r.code === "outdated" ? t("invite.outdatedName", { name: r.name })
        : r.code === "noComputers" ? (first ? `${first.name}: ${why(first.code)}` : t("invite.nothing"))
        : errorText(r.code);
    }
    draw();
  };

  draw();
  // The list follows the computers coming and going; a code that is shown stays as it is.
  const offNodes = ctx.store.on("change", what => { if (what === "nodes" && !made && !busy) draw(); });
  return () => { gone = true; clearInterval(timer); offNodes(); };
}
