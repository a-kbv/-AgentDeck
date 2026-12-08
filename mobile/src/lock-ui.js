// The lock's screens (docs/MOBILE.md 17) over lock.js: the locked app (a PIN pad over everything, the fingerprint /
// face where it is on, "Forgot the PIN"), the same pad asked again before something only the owner may do, and a
// new PIN typed twice. The pad has its own keys - no soft keyboard, so nothing of the app moves under it - and
// takes a hardware keyboard too.
//
// Every pad is a .sheet-backdrop, so main.js treats it as the sheet on top (Back, and a sent file's prompt waits).
// While the app is locked the body has the class "locked": everything else in it is hidden (style.css), so nothing
// under the pad can be seen, focused or pressed, whatever is added meanwhile.
import { t } from "./i18n.js";
import { esc, buzz } from "./util.js";
import { icon } from "./icons.js";
import { PIN_MIN, PIN_MAX } from "./lock.js";

const clockText = ms => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

// pad({ title, sub, len, cancel, bio, forgot, onPin, onBio, onForgot, waitMs }) -> { el, close(), state(text, bad),
// wait(ms), done: Promise } - len: the PIN's length (sent when that many are typed), 0: any length, sent with OK;
// or a function saying it, where it may change under the pad (a new PIN whose saving ended while the app was locked).
// onPin(pin) -> true (the pad's work is done), { next: true } (typed again for another step), or { error, waitMs }
// (wrong: said, and nothing is taken for waitMs).
function pad({ title, sub = "", len = 0, cancel = false, bio = false, forgot = false, locked = false, onPin, onBio, onCancel, onForgot, waitMs = 0 }) {
  const size = () => (typeof len === "function" ? len() : len);
  const el = document.createElement("div");
  el.className = `sheet-backdrop lock-screen${locked ? " lock-shut" : ""}`;
  const key = (label, attrs, inner = esc(label)) => `<button type="button" class="pin-key" ${attrs}>${inner}</button>`;
  el.innerHTML = `<div class="lock-box" role="dialog" aria-modal="true" aria-labelledby="lock-title">
    <img src="icon.svg" alt="" class="logo">
    <h1 id="lock-title">${esc(title)}</h1>
    <p class="lock-sub">${esc(sub)}</p>
    <div class="pin-dots" role="img"></div>
    <p class="lock-state" role="status" aria-live="polite"></p>
    <div class="pin-pad">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(d => key(d, `data-d="${d}"`)).join("")}
      ${bio ? key("", `data-act="bio" aria-label="${esc(t("lock.useBio"))}"`, icon("finger")) : size() ? "<span></span>" : key("", `data-act="ok" aria-label="${esc(t("lock.ok"))}"`, icon("check"))}
      ${key(0, 'data-d="0"')}
      ${key("", `data-act="del" aria-label="${esc(t("lock.delete"))}"`, icon("back"))}
    </div>
    <div class="lock-foot">
      ${cancel ? `<button type="button" class="btn sm ghost" data-act="cancel">${esc(t("common.cancel"))}</button>` : ""}
      ${forgot ? `<button type="button" class="btn sm ghost" data-act="forgot">${esc(t("lock.forgot"))}</button>` : ""}
    </div>
  </div>`;
  const dots = el.querySelector(".pin-dots"), stateEl = el.querySelector(".lock-state");
  let pin = "", busy = false, until = 0, timer = 0, closed = false, settle;
  const done = new Promise(r => { settle = r; });

  function draw() {
    const n = size() || Math.max(PIN_MIN, pin.length);
    dots.innerHTML = Array.from({ length: n }, (_, i) => `<i class="${i < pin.length ? "on" : ""}"></i>`).join("");
    dots.setAttribute("aria-label", t("lock.typed", { n: pin.length }));
    const waiting = until > Date.now();
    for (const b of el.querySelectorAll(".pin-key[data-d], .pin-key[data-act='del']")) b.disabled = waiting || busy;
    const ok = el.querySelector("[data-act='ok']");
    if (ok) ok.disabled = waiting || busy || pin.length < PIN_MIN;
  }
  const state = (text, bad = false) => { stateEl.textContent = text; stateEl.classList.toggle("bad", bad); };
  function wait(ms) {
    clearInterval(timer);
    until = ms > 0 ? Date.now() + ms : 0;
    if (!until) return draw();
    const tick = () => {
      const left = until - Date.now();
      if (left <= 0) { clearInterval(timer); until = 0; state(""); return draw(); }
      state(t("lock.wait", { time: clockText(left) }), true);
    };
    timer = setInterval(tick, 500);
    tick();
    draw();
  }
  async function send() {
    if (busy || !pin) return;
    busy = true;
    draw();
    const typed = pin;
    let r;
    try { r = await onPin(typed); } catch (e) { r = { error: e?.message || String(e) }; }
    busy = false;
    if (closed) return;
    pin = "";
    if (r === true) return;
    if (r?.next) return draw(); // the next step of the same pad (a new PIN's second typing)
    buzz(80);
    el.querySelector(".lock-box").classList.remove("shake");
    void el.offsetWidth;
    el.querySelector(".lock-box").classList.add("shake");
    state(r?.error || "", true);
    if (r?.waitMs > 0) wait(r.waitMs); else draw();
  }
  function press(act, digit) {
    if (closed) return;
    if (digit != null) {
      if (busy || until > Date.now() || pin.length >= (size() || PIN_MAX)) return;
      pin += digit;
      if (!stateEl.classList.contains("bad") || pin.length === 1) state("");
      draw();
      if (size() && pin.length === size()) send();
    } else if (act === "del") { pin = pin.slice(0, -1); draw(); }
    else if (act === "ok") { if (pin.length >= PIN_MIN && until <= Date.now()) send(); }
    else if (act === "bio") onBio?.();
    else if (act === "cancel") onCancel?.();
    else if (act === "forgot") onForgot?.();
  }
  el.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (b) press(b.dataset.act, b.dataset.d);
    else if (e.target === el && cancel) onCancel?.(); // Back (main.js clicks the sheet on top)
  });
  // The keys of a real keyboard, whatever has the focus; nothing of it reaches the screen under the pad.
  const onKey = e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Of two pads (the app locked while one was open) only the one on top takes the keys: a PIN typed once must not
    // count twice, nor answer the question under the lock as well.
    if ([...document.querySelectorAll(".lock-screen")].at(-1) !== el) return;
    if (el.querySelector(".lock-ask")) return; // the "forgot" question has its own buttons
    if (/^\d$/.test(e.key)) press(null, e.key);
    else if (e.key === "Backspace") press("del");
    else if (e.key === "Enter" && !size()) press("ok");
    else if (e.key === "Escape" && cancel) press("cancel");
    else if (e.key === "Tab") return;
    else if (e.key.length > 1 && !["Backspace", "Enter", "Escape"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("keydown", onKey, true);

  // Nothing else in the page takes the focus or a touch while the pad is up.
  const held = [...document.body.children].filter(c => !c.inert);
  for (const c of held) c.inert = true;
  document.activeElement?.blur?.();
  document.body.append(el);
  if (locked) document.body.classList.add("locked");
  draw();
  if (waitMs > 0) wait(waitMs);
  el.querySelector(".pin-key").focus({ preventScroll: true });

  function close(value) {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    window.removeEventListener("keydown", onKey, true);
    for (const c of held) c.inert = false;
    el.remove();
    if (locked && !document.querySelector(".lock-shut")) document.body.classList.remove("locked");
    settle(value);
  }
  return { el, close, state, wait, done };
}

// createLockUi({ lock, onForgot }) - lock: lock.js; onForgot(): the PIN is forgotten - unpair and wipe (main.js).
export function createLockUi({ lock, onForgot }) {
  let unlocking = null;
  const wrong = r => ({ error: r.waitMs > 0 ? "" : r.left > 0 ? t("lock.wrongLeft", { n: r.left }) : t("lock.wrong"), waitMs: r.waitMs });

  // The fingerprint / face was on when the pad came up and is off now: the device has other fingers / faces than it
  // was turned on with (lock.js). Said, so that the key that no longer answers is no riddle.
  const changed = p => { if (p.el.querySelector("[data-act='bio']") && lock.state().set && !lock.state().bio) p.state(t("lock.bioChanged"), true); };

  // The locked app: resolves once it is open (the right PIN, the fingerprint / face, or the wipe after "Forgot").
  function unlock() {
    if (unlocking) return unlocking;
    const s = lock.state();
    if (!s.locked) return Promise.resolve();
    let asking = false;
    const tryBio = async () => {
      if (asking || !lock.state().locked) return;
      asking = true;
      const ok = await lock.tryBiometric();
      asking = false;
      if (ok) p.close();
      else changed(p);
    };
    const p = pad({
      title: t("lock.title"), sub: t("lock.enter"), len: () => lock.state().len, bio: s.bio, forgot: true, locked: true, waitMs: s.waitMs,
      onPin: async pin => { const r = await lock.tryPin(pin); if (r.ok) { p.close(); return true; } return wrong(r); },
      onBio: tryBio,
      onForgot: () => {
        if (p.el.querySelector(".lock-ask")) return;
        const ask = document.createElement("div");
        ask.className = "lock-ask";
        ask.innerHTML = `<p>${esc(t("lock.forgotAsk"))}</p><div class="sheet-actions"><button type="button" class="btn" data-v="0">${esc(t("common.cancel"))}</button>
          <button type="button" class="btn danger-solid" data-v="1">${esc(t("lock.forgotDo"))}</button></div>`;
        ask.onclick = async e => {
          const v = e.target.closest("button")?.dataset.v;
          if (!v) return;
          e.stopPropagation();
          if (v === "0") return ask.remove();
          for (const b of ask.querySelectorAll("button")) b.disabled = true;
          // Closed only once the phone is unpaired and the lock gone: a failure leaves the app locked as it was.
          try { await onForgot(); p.close(); } catch { ask.remove(); p.state(t("lock.forgotFailed"), true); }
        };
        p.el.querySelector(".lock-box").append(ask);
        ask.querySelector("[data-v='0']").focus();
      }
    });
    unlocking = p.done.finally(() => { unlocking = null; });
    // The fingerprint / face is asked for at once; the PIN pad is there under it.
    if (s.bio) setTimeout(tryBio, 250);
    return unlocking;
  }

  // Before something only the owner may do, with the app open: -> true (no lock is set, or the owner passed) / false.
  function confirm(title = t("lock.confirm")) {
    const s = lock.state();
    if (!s.set) return Promise.resolve(true);
    let asking = false;
    const p = pad({
      title, sub: t("lock.enter"), len: () => lock.state().len, bio: s.bio, cancel: true, waitMs: s.waitMs,
      onPin: async pin => { const r = await lock.tryPin(pin); if (r.ok) { p.close(true); return true; } return wrong(r); },
      onBio: async () => {
        if (asking) return;
        asking = true;
        const ok = await lock.biometric();
        asking = false;
        if (ok) p.close(true);
        else changed(p);
      },
      onCancel: () => p.close(false)
    });
    return p.done.then(Boolean);
  }

  // A new PIN, typed twice: -> the PIN, or null when given up.
  function newPin() {
    let first = "";
    const p = pad({
      title: t("lock.newTitle"), sub: t("lock.newHint", { min: PIN_MIN, max: PIN_MAX }), cancel: true,
      onPin: async pin => {
        if (!first) {
          first = pin;
          p.el.querySelector(".lock-sub").textContent = t("lock.repeat");
          p.state("");
          return { next: true };
        }
        if (pin === first) { p.close(pin); return true; }
        first = "";
        p.el.querySelector(".lock-sub").textContent = t("lock.newHint", { min: PIN_MIN, max: PIN_MAX });
        return { error: t("lock.mismatch") };
      },
      onCancel: () => p.close(null)
    });
    return p.done.then(v => v || null);
  }

  return { unlock, confirm, newPin };
}
