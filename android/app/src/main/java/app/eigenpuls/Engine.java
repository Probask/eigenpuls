package app.eigenpuls;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.view.ContextThemeWrapper;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.util.Map;

/**
 * Hält die Oberfläche samt Auswertung am Leben, auch ohne sichtbares Fenster. Alles Fachliche steht
 * im JavaScript der Web-App, hier liegt nur, was ein Browser nicht darf: Bluetooth im Hintergrund,
 * Neustart nach dem Einschalten, Wecker, Updates.
 */
final class Engine {
    static final String TAG = "Eigenpuls";
    /** Bleibt die Adresse der Web-App, damit der Speicher über alle Updates derselbe ist. */
    static final String HOME = "https://probask.github.io/eigenpuls/";
    /** Stand der Brücke. Eine Oberfläche, die mehr verlangt, wird erst mit neuer APK übernommen. */
    static final int API = 1;
    private static final long READY_MS = 40_000;

    final App app;
    final Ble ble;
    final Updater updater;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final PowerManager.WakeLock wake;
    private MutableContextWrapper context;
    private WebView web;
    private MainActivity activity;
    private JSONArray outbox = new JSONArray();
    private boolean pageListens, flushPosted, reloadWhenHidden;
    /** Läuft gerade eine heruntergeladene Oberfläche statt der eingebauten? */
    private volatile boolean downloaded;
    /** Ein Dialog von Android ist offen, die Seite wartet auf seine Antwort. */
    boolean dialogOpen;
    private long awakeUntil;
    String status = "Bereit";

    Engine(App app) {
        this.app = app;
        wake = app.getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "eigenpuls:arbeit");
        wake.setReferenceCounted(false);
        ble = new Ble(this);
        updater = new Updater(this);
    }

    /** Hält das Gerät kurz wach, damit angekommene Daten noch gespeichert werden. */
    synchronized void stayAwake(long ms) {
        long until = SystemClock.elapsedRealtime() + ms;
        if (until <= awakeUntil) return; // Ein kurzer Bedarf darf einen längeren nicht verkürzen.
        awakeUntil = until;
        wake.acquire(ms);
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    void start() {
        if (web != null) return;
        context = new MutableContextWrapper(new ContextThemeWrapper(app, R.style.App));
        web = new WebView(context);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setWebViewClient(client);
        web.setWebChromeClient(chrome);
        web.addJavascriptInterface(new Bridge(), "EigenpulsNative");
        load();
        updater.check(false, null);
    }

    private void load() {
        pageListens = false;
        reloadWhenHidden = false;
        outbox = new JSONArray();
        ble.reset();
        main.removeCallbacks(notReady);
        main.postDelayed(notReady, READY_MS);
        web.loadUrl(HOME);
    }

    /** Startet eine heruntergeladene Oberfläche nicht, kommt die eingebaute zurück. */
    private final Runnable notReady = this::fallBack;

    private void fallBack() {
        if (pageListens || !downloaded) return;
        Log.w(TAG, "Heruntergeladene Version startet nicht, zurück zur eingebauten");
        updater.reject();
        load();
    }

    /** Neue Oberfläche da: übernehmen, sobald eine Minute lang niemand hinschaut. */
    void updateReady() {
        reloadWhenHidden = true;
        main.postDelayed(reloadIfHidden, 60_000);
    }

    private final Runnable reloadIfHidden = this::tryReload;

    private void tryReload() {
        if (reloadWhenHidden && activity == null && !dialogOpen && !Alarm.isRinging()) reload();
    }

    /** Vorher darf die Seite noch speichern, was sie im Zwischenspeicher hat. */
    void reload() {
        emit("hide");
        main.postDelayed(() -> { if (web != null) load(); }, 1500);
    }

    // Fenster

    void attach(MainActivity a) {
        start();
        activity = a;
        context.setBaseContext(a);
        if (web.getParent() instanceof ViewGroup p) p.removeView(web);
        a.show(web);
        emit("show");
    }

    /** Ohne Fenster gilt die Seite für Android weiter als sichtbar, darum laufen ihre Uhren normal weiter. */
    void detach(MainActivity a) {
        if (activity != a) return;
        activity = null;
        if (web == null) return;
        if (web.getParent() instanceof ViewGroup p) p.removeView(web);
        context.setBaseContext(new ContextThemeWrapper(app, R.style.App));
        emit("hide");
        main.removeCallbacks(reloadIfHidden);
        main.postDelayed(reloadIfHidden, 60_000);
    }

    MainActivity activity() { return activity; }
    WebView web() { return web; }

    // Nachrichten an die Seite

    void emit(String event) { emit(event, null); }

    void emit(String event, JSONObject data) {
        try {
            send((data == null ? new JSONObject() : data).put("ev", event));
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    void resolve(int id, Object value) { answer(id, "value", value == null ? JSONObject.NULL : value); }
    void reject(int id, String error) { answer(id, "error", error); }

    private void answer(int id, String key, Object value) {
        try {
            send(new JSONObject().put("id", id).put(key, value));
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    /** Sammelt, was in einem Rutsch anfällt. Beim Nachholen kommen Hunderte Pakete pro Sekunde. */
    private void send(JSONObject o) {
        main.post(() -> {
            outbox.put(o);
            if (flushPosted) return;
            flushPosted = true;
            main.post(this::flush);
        });
    }

    private void flush() {
        flushPosted = false;
        if (!pageListens || web == null || outbox.length() == 0) return;
        String batch = outbox.toString();
        outbox = new JSONArray();
        web.evaluateJavascript("__eigenpuls(" + batch + ")", null);
    }

    // Nachrichten von der Seite

    private final class Bridge {
        @JavascriptInterface public void send(String json) {
            main.post(() -> {
                int id = 0;
                try {
                    JSONObject m = new JSONObject(json);
                    id = m.optInt("id");
                    handle(id, m.getString("op"), m);
                } catch (Exception e) {
                    Log.w(TAG, "Aufruf gescheitert", e);
                    if (id > 0) reject(id, e instanceof SecurityException ? "Die Berechtigung für Bluetooth fehlt" : String.valueOf(e.getMessage()));
                }
            });
        }
    }

    private void handle(int id, String op, JSONObject m) throws Exception {
        switch (op) {
            case "ready" -> {
                pageListens = true;
                main.removeCallbacks(notReady);
                flush();
                emit(activity == null ? "hide" : "show");
                if (Alarm.isRinging()) emit("ring");
                resolve(id, null);
            }
            case "scan" -> { if (activity == null) reject(id, "Öffne zuerst die App"); else activity.pickStrap(id); }
            case "known" -> resolve(id, ble.known());
            case "connect" -> { ble.connect(id, m.getString("address"), m.optString("name"), m.optBoolean("auto")); StrapService.sync(app); }
            case "disconnect" -> { ble.forget(); StrapService.sync(app); resolve(id, null); }
            case "subscribe" -> ble.subscribe(id, m.getString("s"), m.getString("c"), true);
            case "unsubscribe" -> ble.subscribe(id, m.getString("s"), m.getString("c"), false);
            case "read" -> ble.read(id, m.getString("s"), m.getString("c"));
            case "write" -> ble.write(id, m.getString("s"), m.getString("c"), m.getString("v"));
            case "fast" -> { ble.fast(m.getBoolean("on")); resolve(id, null); }
            case "status" -> { status = m.getString("text"); StrapService.refresh(app); resolve(id, null); }
            case "alarm" -> { Alarm.set(app, m.getBoolean("on"), m.getString("time")); StrapService.sync(app); resolve(id, null); }
            case "ring" -> { Alarm.ring(app, true); resolve(id, null); }
            case "silence" -> { Alarm.silence(app); resolve(id, null); }
            case "save" -> { if (activity == null) reject(id, "Öffne zuerst die App"); else activity.save(id, m.getString("name"), m.getString("type"), m.getString("text")); }
            case "print" -> { if (activity != null) activity.print(); resolve(id, null); }
            case "info" -> resolve(id, updater.info());
            case "update" -> updater.check(true, r -> { if (r.startsWith("!")) reject(id, r.substring(1)); else resolve(id, r); });
            case "reload" -> { resolve(id, null); reload(); }
            case "install" -> updater.install(e -> { if (e == null) resolve(id, null); else reject(id, e); });
            default -> reject(id, "Unbekannt: " + op);
        }
    }

    // Seite

    private final WebViewClient client = new WebViewClient() {
        @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!r.isForMainFrame() || !u.toString().split("[#?]")[0].equals(HOME)) return null;
            Updater.Page p = updater.page();
            downloaded = p.downloaded();
            return new WebResourceResponse("text/html", "utf-8", 200, "OK", Map.of("Cache-Control", "no-store"), new ByteArrayInputStream(p.html()));
        }

        /** Die Brücke gehört nur der eigenen Seite, alles andere öffnet der Browser. */
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            if (r.getUrl().toString().split("[#?]")[0].equals(HOME)) return false;
            try {
                app.startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception e) { Log.w(TAG, "Kein Browser für den Link", e); }
            return true;
        }

        /** Android darf die Darstellung bei Speichermangel beenden. Dann neu aufbauen statt abstürzen. */
        @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            if (v != web) return true;
            MainActivity a = activity;
            if (v.getParent() instanceof ViewGroup p) p.removeView(v);
            v.destroy();
            web = null;
            main.post(() -> { if (a != null) attach(a); else start(); });
            return true;
        }
    };

    private final WebChromeClient chrome = new WebChromeClient() {
        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
            if (activity == null) return false;
            activity.pickFiles(done, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            return true;
        }
    };
}
