package app.eigenpuls;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Zwei Wege: Oberfläche und Auswertung sind eine HTML-Datei und kommen ohne Nachfrage von der
 * eigenen Webadresse. Nur Änderungen am Android-Teil brauchen eine neue APK, die Android anhand
 * der Signatur prüft und bestätigen lässt.
 */
final class Updater {
    record Page(byte[] html, boolean downloaded) {}

    private static final long EVERY_MS = 6 * 3600_000;
    private static final int MAX_PAGE = 20_000_000, NOTE = 3;
    private static final Pattern NEEDS = Pattern.compile("<meta name=\"eigenpuls-api\" content=\"(\\d+)\"");

    private final Engine engine;
    private final SharedPreferences prefs;
    private final File file;
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private JSONObject apk; // Angaben zur neueren APK, falls es eine gibt

    Updater(Engine engine) {
        this.engine = engine;
        prefs = App.prefs(engine.app);
        file = new File(engine.app.getFilesDir(), "seite.html");
        // Eine neue APK bringt ihre eigene, mindestens so neue Oberfläche mit.
        if (prefs.getInt("pageFor", 0) != BuildConfig.VERSION_CODE) {
            drop();
            prefs.edit().putInt("pageFor", BuildConfig.VERSION_CODE).remove("etag").remove("checked").apply();
        }
    }

    Page page() {
        try {
            if (file.exists()) return new Page(Files.readAllBytes(file.toPath()), true);
        } catch (IOException e) { Log.w(Engine.TAG, "Heruntergeladene Seite nicht lesbar", e); }
        try (InputStream in = engine.app.getAssets().open("index.html")) {
            return new Page(readAll(in, MAX_PAGE), false);
        } catch (IOException e) { throw new IllegalStateException(e); }
    }

    private void drop() {
        if (file.exists() && !file.delete()) Log.w(Engine.TAG, "Alte Seite liess sich nicht löschen");
    }

    /** Die etag bleibt gemerkt, damit dieselbe kaputte Fassung nicht gleich wieder kommt. */
    void reject() { drop(); }

    JSONObject info() throws JSONException {
        return new JSONObject().put("app", BuildConfig.VERSION_NAME).put("apk", apk == null ? JSONObject.NULL : apk.getString("versionName"));
    }

    /** Antwortet mit "neu", "aktuell" oder "!Fehler". */
    void check(boolean now, Consumer<String> done) {
        if (!now && System.currentTimeMillis() - prefs.getLong("checked", 0) < EVERY_MS) return;
        work.execute(() -> {
            String r;
            try {
                checkApk();
                r = checkPage() ? "neu" : "aktuell";
                prefs.edit().putLong("checked", System.currentTimeMillis()).apply();
            } catch (Exception e) {
                Log.i(Engine.TAG, "Keine Update-Prüfung: " + e);
                r = "!Die Update-Seite ist nicht erreichbar";
            }
            String result = r;
            main.post(() -> {
                if (result.equals("neu")) engine.updateReady();
                if (done != null) done.accept(result);
            });
        });
    }

    private static HttpURLConnection open(String name) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(Engine.HOME + name).openConnection();
        c.setConnectTimeout(20_000);
        c.setReadTimeout(30_000);
        c.setRequestProperty("Cache-Control", "no-cache");
        return c;
    }

    private static byte[] readAll(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] b = new byte[65536];
        for (int n; (n = in.read(b)) > 0; ) {
            out.write(b, 0, n);
            if (out.size() > max) throw new IOException("Datei zu gross");
        }
        return out.toByteArray();
    }

    private boolean checkPage() throws IOException {
        HttpURLConnection c = open("index.html");
        try {
            String etag = prefs.getString("etag", null);
            if (etag != null) c.setRequestProperty("If-None-Match", etag);
            if (c.getResponseCode() == HttpURLConnection.HTTP_NOT_MODIFIED) return false;
            if (c.getResponseCode() != HttpURLConnection.HTTP_OK) throw new IOException("Antwort " + c.getResponseCode());
            byte[] html = readAll(c.getInputStream(), MAX_PAGE);
            String text = new String(html, StandardCharsets.UTF_8);
            Matcher needs = NEEDS.matcher(text);
            if (!needs.find() || !text.trim().endsWith("</html>")) throw new IOException("Unvollständige Seite");
            // Verlangt sie eine neuere App, bleibt die bisherige, und die etag wird nicht gemerkt.
            if (Integer.parseInt(needs.group(1)) > Engine.API) return false;
            boolean same = java.util.Arrays.equals(html, page().html());
            if (!same) {
                File part = new File(file.getPath() + ".teil");
                try (FileOutputStream out = new FileOutputStream(part)) { out.write(html); out.getFD().sync(); }
                if (!part.renameTo(file)) throw new IOException("Speichern gescheitert");
            }
            prefs.edit().putString("etag", c.getHeaderField("ETag")).apply();
            return !same;
        } finally { c.disconnect(); }
    }

    private void checkApk() throws IOException, JSONException {
        HttpURLConnection c = open("app.json");
        try {
            if (c.getResponseCode() != HttpURLConnection.HTTP_OK) return;
            JSONObject o = new JSONObject(new String(readAll(c.getInputStream(), 10_000), StandardCharsets.UTF_8));
            boolean newer = o.getInt("versionCode") > BuildConfig.VERSION_CODE;
            main.post(() -> {
                apk = newer ? o : null;
                if (newer && prefs.getInt("told", 0) < o.optInt("versionCode")) tell(o);
            });
        } finally { c.disconnect(); }
    }

    private void tell(JSONObject o) {
        prefs.edit().putInt("told", o.optInt("versionCode")).apply();
        engine.app.getSystemService(NotificationManager.class).notify(NOTE, new Notification.Builder(engine.app, App.CHANNEL_UPDATE)
            .setSmallIcon(R.drawable.note).setContentTitle("Neue App-Version " + o.optString("versionName"))
            .setContentText("Unter Mehr installieren").setAutoCancel(true).setContentIntent(StrapService.openApp(engine.app)).build());
    }

    /** Antwortet mit null, sobald Android übernimmt, sonst mit einem Fehlertext. */
    void install(Consumer<String> done) {
        JSONObject o = apk;
        if (o == null) { done.accept("Keine neue Version vorhanden"); return; }
        work.execute(() -> {
            String error = null;
            try { hand(o); } catch (Exception e) {
                Log.w(Engine.TAG, "Installation gescheitert", e);
                error = "Die neue Version liess sich nicht laden: " + e.getMessage();
            }
            String result = error;
            main.post(() -> done.accept(result));
        });
    }

    private void hand(JSONObject o) throws Exception {
        HttpURLConnection c = open("eigenpuls.apk");
        byte[] data;
        try { data = readAll(c.getInputStream(), 50_000_000); } finally { c.disconnect(); }
        StringBuilder hash = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(data)) hash.append(String.format("%02x", b));
        if (!hash.toString().equals(o.getString("sha256"))) throw new IOException("Prüfsumme stimmt nicht");
        PackageInstaller pi = engine.app.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        p.setAppPackageName(BuildConfig.APPLICATION_ID);
        if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        try (PackageInstaller.Session s = pi.openSession(pi.createSession(p))) {
            try (OutputStream out = s.openWrite("eigenpuls", 0, data.length)) { out.write(data); s.fsync(out); }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            s.commit(PendingIntent.getBroadcast(engine.app, 1, new Intent(engine.app, SystemReceiver.class).setAction(SystemReceiver.INSTALLED), flags).getIntentSender());
        }
    }
}
