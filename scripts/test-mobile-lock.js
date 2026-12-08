// The phone app's lock (mobile/src/lock.js, docs/MOBILE.md 17): the PIN, the fingerprint / face, and when the app
// locks - in Node, with a made-up clock, storage and biometric plugin. What this pins:
//   * no lock: nothing is locked, any PIN passes; a PIN is 4 to 8 digits; what is kept holds no PIN;
//   * a restart with a lock set starts locked; the right PIN opens it, a wrong one does not;
//   * five wrong PINs, then waits that grow (30 s, 1 min, 5 min, 15 min, 1 h); during a wait even the right PIN is
//     not taken; the count and the wait survive a restart; the right PIN afterwards clears them;
//   * "at once" is how a new lock is set: any absence locks; with a time chosen, only an absence that long;
//   * the device's own prompt (Face ID makes the app "leave") does not lock the app again, and does not count as
//     an absence;
//   * the fingerprint / face: turned on only after it worked once, never without the plugin; unlocks only while on;
//   * settings are refused while locked; a damaged record is no lock; wipe removes it.
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

(async () => {
  const { createLock, waitAfter, validPin, GRACES, FREE_TRIES } = await import(pathToFileURL(path.join(__dirname, "../mobile/src/lock.js")).href);
  let clock = 1_800_000_000_000, kept = null, writes = 0;
  let bio = { available: true, kind: "fingerprint", reason: "" }, bioAnswer = true, bioAsked = 0, during = null;
  // enrolled: the device's name for its set of fingerprints; binds: how often that set was made the one to go by.
  let enrolled = "set-1", binds = 0, changedSaid = false;
  const plugin = { available: async () => bio, authenticate: async ({ bind = false } = {}) => {
    bioAsked++; during?.();
    if (bind) binds++;
    if (changedSaid && !bind) throw Object.assign(new Error("changed"), { code: "changed" });
    return bioAnswer ? enrolled : "";
  } };
  // iterations: 2 - the test is not about how slow the hash is.
  // The salt is made up too (a counter): what is kept is the same at every run, so that looking for the PIN's digits
  // in it cannot fail by chance.
  let salts = 0, rechecks = 0, failWrite = false;
  const random = n => Uint8Array.from({ length: n }, (_, i) => (++salts * 37 + i * 11) & 255);
  const make = (biometric = plugin) => createLock({ read: async () => kept && JSON.parse(kept), write: async v => { if (failWrite) throw new Error("no storage"); writes++; kept = v && JSON.stringify(v); }, biometric, now: () => clock, iterations: 2, random, recheck: () => { rechecks++; } });
  const code = c => e => e.code === c;

  // ---------- no lock ----------
  let lock = make();
  assert.deepEqual(await lock.load(), { set: false, locked: false, len: 0, bio: false, after: 0, waitMs: 0, left: 0 });
  assert.deepEqual(await lock.tryPin("0000"), { ok: true });
  lock.away(); clock += 3600000;
  assert.equal(lock.back(), false, "nothing to lock with");
  assert.equal(lock.lockNow(), false);
  await assert.rejects(lock.remove(), code("noLock"));
  await assert.rejects(lock.setAfter(0), code("noLock"));
  for (const bad of ["", "123", "123456789", "12a4", " 1234", 1234, null]) {
    assert.equal(validPin(bad), false);
    await assert.rejects(lock.setPin(bad), code("badPin"));
  }
  assert.equal(kept, null);

  // ---------- a PIN ----------
  await lock.setPin("4821");
  assert.deepEqual(lock.state(), { set: true, locked: false, len: 4, bio: false, after: 0, waitMs: 0, left: FREE_TRIES }, "set, and the app stays open; it locks at once unless told otherwise");
  assert.ok(!kept.includes("4821"), "the PIN itself is not kept");
  const first = JSON.parse(kept);
  assert.deepEqual(Object.keys(first).sort(), ["after", "bio", "bioState", "fails", "hash", "iter", "len", "salt", "until", "v"]);
  await lock.setPin("4821");
  assert.notEqual(JSON.parse(kept).hash, first.hash, "a new salt every time");

  // ---------- a restart ----------
  lock = make();
  assert.equal((await lock.load()).locked, true, "locked at start");
  await assert.rejects(lock.setPin("1111"), code("locked"));
  await assert.rejects(lock.remove(), code("locked"));
  await assert.rejects(lock.setAfter(0), code("locked"));
  await assert.rejects(lock.setBio(true), code("locked"));
  assert.deepEqual(await lock.tryPin("4822"), { ok: false, waitMs: 0, left: 4 });
  assert.equal(lock.state().locked, true);
  assert.deepEqual(await lock.tryPin("48210"), { ok: false, waitMs: 0, left: 3 }, "a longer PIN that starts right is wrong");
  assert.deepEqual(await lock.tryPin("4821"), { ok: true });
  assert.deepEqual([lock.state().locked, lock.state().left, JSON.parse(kept).fails], [false, FREE_TRIES, 0], "open, and the count is cleared");

  // ---------- wrong PINs ----------
  assert.deepEqual([0, 4, 5, 6, 7, 8, 9, 40].map(waitAfter), [0, 0, 30000, 60000, 300000, 900000, 3600000, 3600000]);
  lock.lockNow();
  for (let i = 1; i < FREE_TRIES; i++) assert.deepEqual(await lock.tryPin("0000"), { ok: false, waitMs: 0, left: FREE_TRIES - i });
  assert.deepEqual(await lock.tryPin("0000"), { ok: false, waitMs: 30000, left: 0 }, "the fifth costs a wait");
  const before = writes;
  assert.deepEqual(await lock.tryPin("4821"), { ok: false, waitMs: 30000, left: 0 }, "the right PIN is not taken during the wait");
  assert.equal(writes, before, "and nothing was compared or counted");
  clock += 29000;
  assert.equal(lock.state().waitMs, 1000);
  // Restarting the app gives no new tries.
  lock = make();
  assert.deepEqual([(await lock.load()).locked, lock.state().waitMs, lock.state().left], [true, 1000, 0]);
  clock += 1000;
  assert.deepEqual(await lock.tryPin("0000"), { ok: false, waitMs: 60000, left: 0 }, "the sixth: a minute");
  clock += 60000;
  assert.deepEqual(await lock.tryPin("0000"), { ok: false, waitMs: 300000, left: 0 });
  clock += 300000;
  assert.deepEqual(await lock.tryPin("4821"), { ok: true }, "after the wait the right PIN opens it");
  assert.deepEqual([JSON.parse(kept).fails, JSON.parse(kept).until], [0, 0]);

  // ---------- away and back ----------
  lock.away();
  assert.equal(lock.back(), true, "as set: any absence locks");
  await lock.tryPin("4821");
  await lock.setAfter(GRACES[1]);
  lock.away(); clock += 59000;
  assert.equal(lock.back(), false, "back within the minute: open");
  lock.away(); clock += 30000; lock.away(); clock += 30000;
  assert.equal(lock.back(), true, "a minute away (the second 'away' does not start it again): locked");
  assert.equal(lock.back(), true, "and stays so");
  await lock.tryPin("4821");
  assert.equal(lock.back(), false, "back without having left is nothing");
  await lock.setAfter(0);
  lock.away();
  assert.equal(lock.back(), true, "at once");
  await lock.tryPin("4821");
  await assert.rejects(lock.setAfter(1234), code("invalidData"));
  await lock.setAfter(GRACES[3]);
  lock.away(); clock += 899000;
  assert.equal(lock.back(), false);
  assert.equal(JSON.parse(kept).after, 900000);

  // ---------- the fingerprint / face ----------
  assert.deepEqual(await lock.biometry(), { available: true, kind: "fingerprint", reason: "" });
  assert.equal(await lock.tryBiometric(), false, "not turned on: not even asked");
  assert.equal(bioAsked, 0);
  bioAnswer = false;
  assert.equal(await lock.setBio(true), false, "it did not pass: stays off");
  assert.equal(lock.state().bio, false);
  bioAnswer = true;
  assert.equal(await lock.setBio(true), true);
  assert.deepEqual([lock.state().bio, bioAsked, binds, JSON.parse(kept).bioState], [true, 2, 2, "set-1"], "turned on with the set of fingerprints the device has now");
  // The device's prompt takes the app "away" (Face ID): with "at once" that must not lock it again, nor after it.
  await lock.setAfter(0);
  lock.lockNow();
  during = () => { lock.away(); clock += 4000; assert.equal(lock.back(), true, "still locked while the prompt is up"); };
  assert.equal(await lock.tryBiometric(), true);
  during = null;
  assert.equal(lock.state().locked, false);
  assert.equal(lock.back(), false, "the prompt was no absence");
  lock.lockNow();
  bioAnswer = false;
  assert.equal(await lock.tryBiometric(), false, "a finger that is not the owner's");
  assert.equal(lock.state().locked, true);
  assert.deepEqual(await lock.tryPin("4821"), { ok: true }, "the PIN always works");
  // The app really left while the prompt was up (an owner's check with the app open), and the system took the prompt
  // away: that was an absence. Back while the prompt was still up: the caller is told to look again.
  bioAnswer = false;
  during = () => { lock.away(); clock += 4000; };
  assert.equal(await lock.biometric(), false);
  assert.equal(rechecks, 0, "not back yet: nothing to look at");
  assert.equal(lock.back(), true, "left during a prompt that did not pass: locked on return");
  await lock.tryPin("4821");
  during = () => { lock.away(); clock += 4000; lock.back(); };
  assert.equal(await lock.biometric(), false);
  await Promise.resolve();
  assert.equal(rechecks, 1, "back during the prompt: looked at again once it is over");
  assert.equal(lock.back(), true);
  await lock.tryPin("4821");
  // The same with a prompt that passed: the owner was there.
  bioAnswer = true;
  assert.equal(await lock.biometric(), true);
  assert.deepEqual([rechecks, lock.back()], [1, false]);
  during = null;
  // Another finger was added on the device (by whoever knows the device's own code): it opens nothing, and the
  // fingerprint is off until the PIN turns it on again - however the device says it (another set, or "changed").
  for (const how of ["set", "said"]) {
    if (how === "set") enrolled = "set-2"; else changedSaid = true;
    lock.lockNow();
    assert.equal(await lock.tryBiometric(), false, `a finger added since (${how}) does not unlock`);
    assert.deepEqual([lock.state().locked, lock.state().bio, JSON.parse(kept).bio, JSON.parse(kept).bioState], [true, false, false, ""]);
    const asked = bioAsked;
    assert.equal(await lock.tryBiometric(), false);
    assert.equal(bioAsked, asked, "off: not asked again");
    await lock.tryPin("4821");
    changedSaid = false;
    assert.equal(await lock.setBio(true), true, "turned on again by the owner, for the set as it is now");
    assert.equal(JSON.parse(kept).bioState, enrolled);
  }
  assert.equal(await lock.biometric(), true);
  // A record that says "on" of no set (kept before sets were), or a plugin that names none: off, never a pass.
  {
    const before = kept;
    kept = JSON.stringify({ ...JSON.parse(kept), bioState: undefined });
    const old = make();
    assert.equal((await old.load()).bio, false, "on, but of no set: off");
    assert.equal(await old.tryBiometric(), false);
    kept = before;
    const mute = make({ available: async () => bio, authenticate: async () => true });
    await mute.load();
    await mute.tryPin("4821");
    assert.equal(await mute.biometric(), false, "a pass that names no set is no pass");
    assert.equal(mute.state().bio, true, "nor a reason to turn it off: nothing was said");
    kept = before;
    await lock.load();
    await lock.tryPin("4821");
  }
  // A prompt that throws (cancelled, locked out) is a no.
  const throwing = make({ available: async () => bio, authenticate: async () => { throw new Error("cancelled"); } });
  await throwing.load();
  assert.equal(await throwing.tryBiometric(), false);
  assert.equal(throwing.back(), true, "and leaves nothing behind that would stop the lock");
  // Nothing enrolled / no plugin: it cannot be turned on, and a record that says "on" unlocks nothing.
  bio = { available: false, kind: "", reason: "notEnrolled" };
  await lock.setBio(false);
  await assert.rejects(lock.setBio(true), code("noBiometric"));
  assert.equal((await lock.biometry()).reason, "notEnrolled");
  const bare = make(null);
  kept = JSON.stringify({ ...JSON.parse(kept), bio: true, bioState: "set-1" });
  await bare.load();
  assert.deepEqual(await bare.biometry(), { available: false, kind: "", reason: "none" });
  assert.equal(await bare.tryBiometric(), false);
  assert.equal(bare.state().locked, true);

  // ---------- a new PIN keeps the settings; a damaged record; wipe ----------
  await bare.tryPin("4821");
  await bare.setPin("135790");
  assert.deepEqual([bare.state().len, bare.state().after, bare.state().bio], [6, 0, true]);
  lock = make();
  await lock.load();
  assert.deepEqual([(await lock.tryPin("4821")).ok, (await lock.tryPin("135790")).ok], [false, true]);
  for (const damaged of ["{\"v\":2}", JSON.stringify({ ...JSON.parse(kept), hash: "zz" }), JSON.stringify({ ...JSON.parse(kept), len: 99 }), "[]", "7"]) {
    kept = damaged;
    assert.equal((await make().load()).set, false, `no lock: ${damaged.slice(0, 20)}`);
  }
  // What could not be written is not so in memory either: a new PIN, the grace, the fingerprint, the removal.
  failWrite = true;
  await assert.rejects(lock.setPin("2468"));
  await assert.rejects(lock.setAfter(60000));
  await assert.rejects(lock.setBio(false));
  await assert.rejects(lock.remove());
  failWrite = false;
  assert.deepEqual([lock.state().set, lock.state().len, lock.state().after, lock.state().bio], [true, 6, 0, true]);
  lock.lockNow();
  assert.deepEqual([(await lock.tryPin("2468")).ok, (await lock.tryPin("135790")).ok], [false, true]);
  {
    const before = kept;
    kept = null;
    const fresh = make();
    await fresh.load();
    failWrite = true;
    await assert.rejects(fresh.setPin("2468"));
    failWrite = false;
    assert.equal(fresh.state().set, false, "a first PIN that was not kept is no lock");
    kept = before;
  }
  // A wipe that could not remove what is kept leaves the lock as it was.
  lock.lockNow();
  failWrite = true;
  await assert.rejects(lock.wipe());
  failWrite = false;
  assert.deepEqual([lock.state().set, lock.state().locked], [true, true]);
  await lock.wipe();
  assert.equal(kept, null);
  assert.deepEqual([lock.state().set, lock.state().locked], [false, false]);

  console.log("mobile lock: PIN (4-8 digits, salted, not kept), locked at start, five tries then growing waits that survive a restart, locking after the chosen absence, the device's prompt is no absence, fingerprint / face only once it worked, settings refused while locked, damaged record, wipe - passed");
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
