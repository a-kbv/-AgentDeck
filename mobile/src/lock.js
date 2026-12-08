// The app's lock (docs/MOBILE.md 17): a PIN of the app's own - not the device's, which a child handed the tablet often
// knows - and, as a shortcut, the device's fingerprint or face. No DOM and no Capacitor here: what is kept, when the
// app is locked, and what a wrong PIN costs. The screen is lock-ui.js; main.js tells it when the app went away.
//
// It is a gate in front of the app, not a second key: the phone's identity is in the page's memory while the app
// runs, and a short PIN would not hold against someone who can read the app's files anyway. What it keeps out is a
// person holding the unlocked device.
//
// Kept (keystore.js "lock", in the secure storage): { v: 1, salt, hash, iter, len, bio, after, fails, until }
//   salt, hash: hex - PBKDF2-SHA256 of the PIN; len: the PIN's length (the pad sends it when that many are typed)
//   bio: is the fingerprint / face allowed to unlock; after: ms the app may be away before it locks (0: at once,
//   the default)
//   fails: wrong PINs in a row; until: ms - no PIN is taken before this (kept, so that restarting the app does not
//   give new tries)
import { pbkdf2Async } from "@noble/hashes/pbkdf2";
import { sha256 } from "@noble/hashes/sha2";

export const PIN_MIN = 4, PIN_MAX = 8;
export const GRACES = [0, 60000, 300000, 900000];
// At once, unless the user chose otherwise: a minute's grace would let in whoever picks the device up right after its
// owner put it down - the very case the lock is for.
const GRACE = GRACES[0];
export const FREE_TRIES = 5;
const ITERATIONS = 60000;
const WAITS = [30000, 60000, 300000, 900000]; // after the 5th, 6th, ... wrong PIN in a row; then an hour each
// How long nothing is taken after the n-th wrong PIN in a row.
export const waitAfter = fails => (fails < FREE_TRIES ? 0 : WAITS[fails - FREE_TRIES] ?? 3600000);
export const validPin = pin => typeof pin === "string" && new RegExp(`^\\d{${PIN_MIN},${PIN_MAX}}$`).test(pin);

const toHex = b => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
const fromHex = h => Uint8Array.from(h.match(/../g) || [], x => parseInt(x, 16));
const failure = code => Object.assign(new Error(code), { code });

// What was read is a lock, or there is none (a damaged entry is no lock: the app must not be shut for good).
function valid(x) {
  if (!x || typeof x !== "object" || x.v !== 1) return null;
  if (!/^[0-9a-f]{32}$/.test(x.salt) || !/^[0-9a-f]{64}$/.test(x.hash)) return null;
  if (!Number.isInteger(x.iter) || x.iter < 1 || !Number.isInteger(x.len) || x.len < PIN_MIN || x.len > PIN_MAX) return null;
  return {
    v: 1, salt: x.salt, hash: x.hash, iter: x.iter, len: x.len, bio: x.bio === true,
    after: GRACES.includes(x.after) ? x.after : GRACE,
    fails: Number.isInteger(x.fails) && x.fails > 0 ? x.fails : 0, until: Number.isFinite(x.until) && x.until > 0 ? x.until : 0
  };
}

// createLock({ read, write, biometric, now, iterations, random })
//   read() -> the kept record or null; write(record | null)
//   biometric: null, or { available() -> { available, kind, reason }, authenticate() -> true | false }
//   recheck(): asked for when a prompt that failed hid the app's return from an absence - the caller looks at back()
//   again, as it does when the app comes back (main.js cameBack)
export function createLock({ read, write, biometric = null, now = Date.now, iterations = ITERATIONS, random = n => crypto.getRandomValues(new Uint8Array(n)), recheck = () => {} }) {
  let rec = null, locked = false, awayAt = 0, prompting = 0, promptAway = 0, promptBack = false;

  const digest = async (pin, salt, iter) => toHex(await pbkdf2Async(sha256, new TextEncoder().encode(pin), fromHex(salt), { c: iter, dkLen: 32 }));
  const save = () => write(rec && { ...rec });
  const waitMs = () => (rec ? Math.max(0, rec.until - now()) : 0);
  const state = () => ({ set: Boolean(rec), locked, len: rec?.len || 0, bio: Boolean(rec?.bio), after: rec?.after ?? GRACE, waitMs: waitMs(), left: rec ? Math.max(0, FREE_TRIES - rec.fails) : 0 });
  const open = () => { if (!rec) throw failure("noLock"); if (locked) throw failure("locked"); };
  // A change is one only once it is kept: what could not be written is taken back here too (undo), or the app would
  // go on with a lock, or without one, that the next start does not know of.
  const commit = async undo => { try { await save(); } catch (e) { undo(); throw e; } };

  return {
    state,
    // At start: the app is locked when a lock is set.
    async load() {
      rec = valid(await read());
      locked = Boolean(rec);
      awayAt = 0;
      return state();
    },
    // A new PIN, or another one: only while the app is open.
    async setPin(pin) {
      if (locked) throw failure("locked");
      if (!validPin(pin)) throw failure("badPin");
      const salt = toHex(random(16));
      const old = rec, next = { v: 1, bio: false, after: GRACE, ...rec, salt, hash: await digest(pin, salt, iterations), iter: iterations, len: pin.length, fails: 0, until: 0 };
      rec = next;
      await commit(() => { if (rec === next) rec = old; });
    },
    async remove() {
      open();
      const old = rec;
      rec = null;
      await commit(() => { rec = old; });
    },
    // Forgotten PIN: the lock goes (the caller unpairs the phone with it, or the lock would have kept nothing).
    // Not gone unless what is kept is gone too: a lock that only memory forgot would be back at the next start, and
    // the app open meanwhile.
    async wipe() {
      const old = rec;
      rec = null;
      try { await save(); } catch (e) { rec = old; throw e; }
      locked = false;
    },
    async setAfter(ms) {
      open();
      if (!GRACES.includes(ms)) throw failure("invalidData");
      const mine = rec, old = rec.after;
      rec.after = ms;
      await commit(() => { mine.after = old; });
    },
    // Turning the fingerprint / face on asks for it once, so that it is known to work before the PIN is left untyped.
    async setBio(on) {
      open();
      if (on) {
        const a = biometric ? await biometric.available().catch(() => null) : null;
        if (!a?.available) throw failure("noBiometric");
        if (!await this.biometric()) return false;
      }
      const mine = rec, old = rec.bio;
      rec.bio = Boolean(on);
      await commit(() => { mine.bio = old; });
      return true;
    },
    // What the device has: { available, kind: "face" | "fingerprint" | "", reason: "" | "notEnrolled" | "none" | ... }.
    async biometry() {
      const none = { available: false, kind: "", reason: "none" };
      if (!biometric) return none;
      try { return { ...none, reason: "", ...(await biometric.available()) }; } catch { return none; }
    },
    // The device's prompt, whatever `bio` says (setBio's check): -> did the owner pass. While it is up the app may be
    // told it went away (an iPhone's Face ID sheet does that): away() and back() only note it meanwhile. The owner
    // passed: there was no absence. Not passed (cancelled - also by the system, when the app really was left with
    // the prompt up): what was noted counts as the absence it may have been.
    async biometric() {
      if (!biometric) return false;
      prompting++;
      let ok = false;
      try { ok = (await biometric.authenticate()) === true; } catch {} finally { prompting--; }
      if (!prompting) {
        const left = promptAway, returned = promptBack;
        promptAway = 0;
        promptBack = false;
        if (!ok && left) {
          if (!awayAt) awayAt = left;
          if (returned) Promise.resolve().then(recheck).catch(() => {});
        }
      }
      return ok;
    },
    // Unlocking with the fingerprint / face, where it is turned on.
    async tryBiometric() {
      if (!rec?.bio) return false;
      const ok = await this.biometric();
      if (ok) locked = false;
      return ok;
    },
    // A PIN typed: -> { ok: true } (and the app is open), or { ok: false, waitMs, left } - waitMs: nothing is taken
    // for that long (it was not even compared when it came during a wait); left: tries before the next wait.
    async tryPin(pin) {
      if (!rec) return { ok: true };
      if (waitMs() > 0) return { ok: false, waitMs: waitMs(), left: 0 };
      const mine = rec;
      const got = typeof pin === "string" && pin.length <= PIN_MAX ? await digest(pin, mine.salt, mine.iter) : "";
      if (rec !== mine) return { ok: false, waitMs: 0, left: 0 }; // changed or wiped meanwhile
      let diff = got.length ^ mine.hash.length;
      for (let i = 0; i < mine.hash.length; i++) diff |= mine.hash.charCodeAt(i) ^ (got.charCodeAt(i) || 0);
      if (diff === 0) {
        locked = false;
        if (rec.fails || rec.until) { rec.fails = 0; rec.until = 0; await save(); }
        return { ok: true };
      }
      rec.fails++;
      const wait = waitAfter(rec.fails);
      rec.until = wait ? now() + wait : 0;
      await save();
      return { ok: false, waitMs: wait, left: Math.max(0, FREE_TRIES - rec.fails) };
    },
    // The app left the screen / is back on it. back() -> is it locked now (it locks when it was away for `after`).
    away() {
      if (prompting) { if (!promptAway) promptAway = now(); promptBack = false; } else if (!awayAt) awayAt = now();
    },
    back() {
      if (prompting) { if (promptAway) promptBack = true; return locked; }
      const since = awayAt;
      awayAt = 0;
      if (rec && !locked && since && now() - since >= rec.after) locked = true;
      return locked;
    },
    lockNow() { if (rec) locked = true; return locked; }
  };
}
