package com.mitrevstudio.agentdeck;

import android.annotation.TargetApi;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The app's secrets (the phone's Noise key and its paired computers, docs/MOBILE.md 3.4), local only: an AES-256-GCM
 * key that lives in the Android Keystore (it never leaves it; hardware-backed where the device has it) wraps one file
 * per entry in the app's no-backup folder. Nothing goes to Google, a cloud backup or the network.
 *
 * get({ key }) -> { value: string | null }, set({ key, value }), remove({ key }), device() -> { model, manufacturer }.
 *
 * And the device's fingerprint / face for the app's lock (docs/MOBILE.md 17; the lock itself, with its PIN, is the
 * page's: mobile/src/lock.js):
 * biometry() -> { available, kind: "", reason: "" | "needsAndroid10" | "notEnrolled" | "none" }
 * authenticate({ title, reason, cancel }) -> {} once the owner is recognised; refused with "cancelled" (the user chose
 *   the PIN, or the prompt was taken away), "lockedOut" (too many tries: the system refuses for a while),
 *   "unavailable" or "failed".
 * The system's own prompt (android.hardware.biometrics, Android 10+; no library): any biometric the device calls one,
 * a weak one too - the lock is there against whoever holds the unlocked device, and the PIN is always the other way.
 * The store's key does not depend on it: the lock is a gate in front of the app, not a second key.
 */
@CapacitorPlugin(name = "SecureStore")
public class SecureStorePlugin extends Plugin {
    private static final String ALIAS = "agentdeck.securestore.v1";
    private static final String DIR = "securestore";
    private static final int IV_BYTES = 12, TAG_BITS = 128, MAX_VALUE = 1024 * 1024;

    private static String fileName(String key) {
        if (key == null || !key.matches("[A-Za-z0-9._-]{1,64}")) return null;
        return key + ".bin";
    }

    private SecretKey secretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return ((KeyStore.SecretKeyEntry) ks.getEntry(ALIAS, null)).getSecretKey();
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return gen.generateKey();
    }

    private File dir() {
        File d = new File(getContext().getNoBackupFilesDir(), DIR);
        if (!d.exists()) d.mkdirs();
        return d;
    }

    @PluginMethod
    public void set(PluginCall call) {
        String name = fileName(call.getString("key"));
        String value = call.getString("value");
        if (name == null || value == null || value.length() > MAX_VALUE) { call.reject("invalid key or value", "invalidData"); return; }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, secretKey());
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8)); // a file renamed to another entry does not decrypt
            byte[] iv = cipher.getIV();
            byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            ByteBuffer out = ByteBuffer.allocate(1 + iv.length + sealed.length);
            out.put((byte) iv.length).put(iv).put(sealed);
            // Written aside and renamed: a crash leaves the old entry or the new one, never half of one.
            File tmp = new File(dir(), name + ".tmp");
            try (FileOutputStream f = new FileOutputStream(tmp)) {
                f.write(out.array());
                f.getFD().sync();
            }
            if (!tmp.renameTo(new File(dir(), name))) throw new Exception("rename failed");
            call.resolve();
        } catch (Exception e) {
            call.reject("could not store: " + e.getMessage(), "storeFailed");
        }
    }

    @PluginMethod
    public void get(PluginCall call) {
        String name = fileName(call.getString("key"));
        if (name == null) { call.reject("invalid key", "invalidData"); return; }
        File file = new File(dir(), name);
        JSObject ret = new JSObject();
        if (!file.exists()) { ret.put("value", null); call.resolve(ret); return; }
        try {
            byte[] all = readAll(file);
            int ivLen = all[0] & 0xff;
            if (ivLen != IV_BYTES || all.length < 1 + ivLen + TAG_BITS / 8) throw new Exception("damaged entry");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(TAG_BITS, all, 1, ivLen));
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            byte[] plain = cipher.doFinal(all, 1 + ivLen, all.length - 1 - ivLen);
            ret.put("value", new String(plain, StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (Exception e) {
            // A key that is gone (the user cleared credentials, a restore to another device) leaves entries nobody can
            // read: reported, not guessed around.
            call.reject("could not read: " + e.getMessage(), "storeFailed");
        }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String name = fileName(call.getString("key"));
        if (name == null) { call.reject("invalid key", "invalidData"); return; }
        File file = new File(dir(), name);
        if (file.exists() && !file.delete()) { call.reject("could not remove", "storeFailed"); return; }
        call.resolve();
    }

    // "" when the device can recognise its owner now, else why not.
    private String biometryReason() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return "needsAndroid10";
        return biometryState();
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private String biometryState() {
        BiometricManager manager = getContext().getSystemService(BiometricManager.class);
        if (manager == null) return "none";
        int state = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK)
                : manager.canAuthenticate();
        if (state == BiometricManager.BIOMETRIC_SUCCESS) return "";
        return state == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED ? "notEnrolled" : "none";
    }

    @PluginMethod
    public void biometry(PluginCall call) {
        String reason;
        try { reason = biometryReason(); } catch (Exception e) { reason = "none"; }
        JSObject ret = new JSObject();
        ret.put("available", reason.isEmpty());
        ret.put("kind", ""); // Android does not say whether it is a finger or a face
        ret.put("reason", reason);
        call.resolve(ret);
    }

    @PluginMethod
    public void authenticate(PluginCall call) {
        String reason;
        try { reason = biometryReason(); } catch (Exception e) { reason = "none"; }
        if (!reason.isEmpty()) { call.reject("no fingerprint or face to ask for", "unavailable"); return; }
        getActivity().runOnUiThread(() -> {
            try {
                prompt(call);
            } catch (Exception e) {
                call.reject("could not ask: " + e.getMessage(), "failed");
            }
        });
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private void prompt(PluginCall call) {
        String title = call.getString("title", "AgentDeck");
        String text = call.getString("reason", "");
        String cancel = call.getString("cancel", "Cancel");
        Executor main = getContext().getMainExecutor();
        // Answered once: the button under the prompt and the prompt's own end may both come.
        AtomicBoolean answered = new AtomicBoolean(false);
        BiometricPrompt.Builder builder = new BiometricPrompt.Builder(getContext())
                .setTitle(title == null || title.isEmpty() ? "AgentDeck" : title)
                .setNegativeButton(cancel == null || cancel.isEmpty() ? "Cancel" : cancel, main, (dialog, which) -> {
                    if (answered.compareAndSet(false, true)) call.reject("cancelled", "cancelled");
                });
        if (text != null && !text.isEmpty()) builder.setDescription(text);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) builder.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK);
        builder.build().authenticate(new CancellationSignal(), main, new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                if (answered.compareAndSet(false, true)) call.resolve();
            }

            @Override
            public void onAuthenticationError(int errorCode, CharSequence errString) {
                if (!answered.compareAndSet(false, true)) return;
                String code = errorCode == BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT || errorCode == BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT ? "lockedOut"
                        : errorCode == BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED || errorCode == BiometricPrompt.BIOMETRIC_ERROR_CANCELED ? "cancelled"
                        : "failed";
                call.reject(String.valueOf(errString), code);
            }
            // onAuthenticationFailed (a finger that is not the owner's): the prompt stays up and says so itself.
        });
    }

    // What the app calls itself towards the computers until the user names it: the device's model.
    @PluginMethod
    public void device(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("model", Build.MODEL);
        ret.put("manufacturer", Build.MANUFACTURER);
        call.resolve(ret);
    }

    private static byte[] readAll(File file) throws Exception {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }
}
