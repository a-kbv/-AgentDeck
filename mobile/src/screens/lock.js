// The app's lock, as the user sets it (docs/MOBILE.md 17): a PIN (set, change, remove), the fingerprint / face as a
// shortcut where the device has one, and how long the app may be away before it locks. With a lock set, every change
// asks for it first (ctx.lockUi.confirm) - the device may be in other hands while the app is open.
import { t } from "../i18n.js";
import { esc } from "../util.js";
import { icon } from "../icons.js";
import { header, wireBack } from "./parts.js";
import { GRACES } from "../lock.js";

const graceText = ms => (ms ? t("lock.afterMin", { n: Math.round(ms / 60000) }) : t("lock.afterNow"));

export function render(el, ctx) {
  const lock = ctx.appLock, ui = ctx.lockUi;
  el.innerHTML = `${header(t("lock.settings"), { back: true })}<main class="body lock-settings"></main>`;
  wireBack(el, ctx);
  const body = el.querySelector(".lock-settings");
  let bio = null, gone = false;

  function draw() {
    if (gone) return;
    const s = lock.state();
    if (!s.set) {
      body.innerHTML = `<p class="lead">${esc(t("lock.lead"))}</p>
        <div class="foot-actions center"><button class="btn primary" data-act="set">${icon("lock")}<span>${esc(t("lock.set"))}</span></button></div>
        <p class="fine">${esc(t("lock.fine"))}</p>`;
      return;
    }
    const bioName = bio?.kind === "face" ? t("lock.face") : bio?.kind === "fingerprint" ? t("lock.fingerprint") : t("lock.bio");
    const bioWhy = !bio ? "" : bio.available ? t(s.bio ? "lock.bioOn" : "lock.bioOff") : t(bio.reason === "notEnrolled" ? "lock.bioNotEnrolled" : bio.reason === "needsAndroid10" ? "lock.bioAndroid10" : "lock.bioNone");
    body.innerHTML = `<p class="lead">${esc(t("lock.isSet"))}</p>
      <div class="cards">
        <button class="node-row node-open" data-act="change"><span class="node-ic">${icon("lock")}</span>
          <span class="row-main"><span class="row-title"><span class="name">${esc(t("lock.change"))}</span></span></span><span class="end-ic go">${icon("right")}</span></button>
        <button class="node-row node-open${bio?.available ? "" : " off"}" data-act="bio" role="switch" aria-checked="${s.bio}"${bio?.available || s.bio ? "" : " disabled"}><span class="node-ic">${icon("finger")}</span>
          <span class="row-main"><span class="row-title"><span class="name">${esc(bioName)}</span></span><span class="row-sub">${esc(bioWhy)}</span></span>
          <span class="end-ic ${s.bio ? "ok" : "go"}">${s.bio ? icon("check") : ""}</span></button>
        <button class="node-row node-open" data-act="after"><span class="node-ic">${icon("clock")}</span>
          <span class="row-main"><span class="row-title"><span class="name">${esc(t("lock.after"))}</span></span><span class="row-sub">${esc(graceText(s.after))}</span></span><span class="end-ic go">${icon("right")}</span></button>
      </div>
      <div class="foot-actions"><button class="btn sm ghost danger" data-act="remove">${esc(t("lock.remove"))}</button></div>
      <p class="fine">${esc(t("lock.fine"))}</p>`;
  }

  body.onclick = async e => {
    const act = e.target.closest("button")?.dataset.act;
    if (!act) return;
    try {
      if (act === "set") {
        const pin = await ui.newPin();
        if (!pin) return;
        await lock.setPin(pin);
        ctx.toast(t("lock.done"));
      } else if (act === "change") {
        if (!await ui.confirm(t("lock.current"))) return;
        const pin = await ui.newPin();
        if (!pin) return;
        await lock.setPin(pin);
        ctx.toast(t("lock.changed"));
      } else if (act === "bio") {
        const on = !lock.state().bio;
        // Turning it on asks for the PIN (whoever holds the device could add their own finger to it otherwise) and
        // then for the fingerprint / face itself; turning it off asks for nothing - it only makes the lock stricter.
        if (on && !await ui.confirm()) return;
        if (!await lock.setBio(on)) ctx.toast(t("lock.bioFailed"), 5000);
      } else if (act === "after") {
        const now = lock.state().after;
        const pick = await ctx.menu(GRACES.map(ms => ({ key: String(ms), icon: "clock", label: graceText(ms), on: ms === now })), { title: t("lock.after") });
        if (pick == null || Number(pick) === now) return;
        // A longer time away makes the lock weaker: asked for; a shorter one is free.
        if (Number(pick) > now && !await ui.confirm()) return;
        await lock.setAfter(Number(pick));
      } else if (act === "remove") {
        if (!await ui.confirm(t("lock.removeAsk"))) return;
        await lock.remove();
        ctx.toast(t("lock.removed"));
      }
    } catch (err) { ctx.fail(err); }
    draw();
  };

  draw();
  lock.biometry().then(b => { bio = b; draw(); });
  return () => { gone = true; };
}
