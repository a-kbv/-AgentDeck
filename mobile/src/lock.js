// The app's lock (docs/MOBILE.md 17): a PIN of the app's own - not the device's, which a child handed the tablet often
// knows - and, as a shortcut, the device's fingerprint or face. No DOM and no Capacitor here: what is kept, when the
// app is locked, and what a wrong PIN costs. The screen is lock-ui.js; main.js tells it when the app went away.
//
// It is a gate in front of the app, not a second key: the phone's identity is in the page's memory while the app
// runs, and a short PIN would not hold against someone who can read the app's files anyway. What it keeps out is a
// person holding the unlocked device.
//
// Kept (keystore.js "lock", in the secure storage): { v: 1, salt, hash, iter, len, bio, bioState, after, fails, until }
//   salt, hash: hex - PBKDF2-SHA256 of the PIN; len: the PIN's length (the pad sends it when that many are typed)
//   bio: is the fingerprint / face allowed to unlock; bioState: which fingerprints / faces that was said of - what
//   the device called its set of them when it was turned on. Another set (someone who knows the device's own code
//   added a finger) opens nothing: it is turned off, and the PIN turns it on again. after: ms the app may be away before it locks (0: at once,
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
  // "On" with no set it was said of (a record from before sets were kept) is off: nothing says whose fingers those are.
  const bioState = typeof x.bioState === "string" ? x.bioState.slice(0, 512) : "";
  return {
    v: 1, salt: x.salt, hash: x.hash, iter: x.iter, len: x.len, bio: x.bio === true && bioState !== "", bioState,
    after: GRACES.includes(x.after) ? x.after : GRACE,
    fails: Number.isInteger(x.fails) && x.fails > 0 ? x.fails : 0, until: Number.isFinite(x.until) && x.until > 0 ? x.until : 0
  };
}

// createLock({ read, write, biometric, now, iterations, random })
//   read() -> the kept record or null; write(record | null)
//   biometric: null, or { available() -> { available, kind, reason }, authenticate({ bind }) -> the device's name for
//     its set of fingerprints / faces once the owner passed ("" or a rejection: not passed; a rejection with the code
//     "changed": the set is not the one it was bound to). bind: this set is the one from now on (turning it on). }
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

  // The device's prompt: -> its name for the set of fingerprints / faces once the owner passed, "" when not, null
  // when the device says the set is not the one it was bound to. While it is up the app may be told it went away (an
  // iPhone's Face ID sheet does that): away() and back() only note it meanwhile. The owner passed: there was no
  // absence. Not passed (cancelled - also by the system, when the app really was left with the prompt up): what was
  // noted counts as the absence it may have been.
  async function ask({ bind = false } = {}) {
    if (!biometric) return "";
    prompting++;
    let set = "";
    try {
      const got = await biometric.authenticate({ bind });
      set = typeof got === "string" ? got : "";
    } catch (e) { if (e?.code === "changed") set = null; } finally { prompting--; }
    if (!prompting) {
      const left = promptAway, returned = promptBack;
      promptAway = 0;
      promptBack = false;
      if (!set && left) {
        if (!awayAt) awayAt = left;
        if (returned) Promise.resolve().then(recheck).catch(() => {});
      }
    }
    return set;
  }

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
      const old = rec, next = { v: 1, bio: false, bioState: "", after: GRACE, ...rec, salt, hash: await digest(pin, salt, iterations), iter: iterations, len: pin.length, fails: 0, until: 0 };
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
      let set = "";
      if (on) {
        const a = biometric ? await biometric.available().catch(() => null) : null;
        if (!a?.available) throw failure("noBiometric");
        set = await ask({ bind: true });
        if (!set) return false;
        open(); // locked, or the lock removed, while the prompt was up
      }
      const mine = rec, old = [rec.bio, rec.bioState];
      rec.bio = Boolean(on);
      rec.bioState = set;
      await commit(() => { [mine.bio, mine.bioState] = old; });
      return true;
    },
    // What the device has: { available, kind: "face" | "fingerprint" | "", reason: "" | "notEnrolled" | "none" | ... }.
    async biometry() {
      const none = { available: false, kind: "", reason: "none" };
      if (!biometric) return none;
      try { return { ...none, reason: "", ...(await biometric.available()) }; } catch { return none; }
    },
    // The owner's fingerprint / face, where it is turned on: -> did the owner pass - one of the fingers / faces it
    // was turned on with. The device has another set of them by now: it is no pass, and it is turned off (the PIN
    // turns it on again), or whoever knows the device's own code would add a finger and be let in.
    async biometric() {
      const mine = rec;
      if (!mine?.bio) return false;
      const set = await ask();
      if (rec !== mine || !mine.bio) return false;
      if (set && set === mine.bioState) return true;
      if (set || set === null) {
        mine.bio = false;
        mine.bioState = "";
        await save().catch(() => {});
      }
      return false;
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
