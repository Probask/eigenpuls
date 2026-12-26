package app.eigenpuls;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.os.PowerManager;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.Settings;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import android.widget.ArrayAdapter;
import android.widget.FrameLayout;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** Nur das Fenster. Die Seite selbst gehört Engine und läuft weiter, wenn es zu ist. */
public class MainActivity extends Activity {
    private static final int FILES = 1, SAVE = 2, PERMISSIONS = 3;
    private static final UUID WHOOP = UUID.fromString("fd4b0001-cce1-4033-93ce-002d5875f58a");
    private final Handler main = new Handler(Looper.getMainLooper());
    private Engine engine;
    private FrameLayout root;
    private ValueCallback<Uri[]> filesDone;
    private int saveId, scanId;
    private String saveText;
    private Runnable stopScan;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        engine = App.engine(this);
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.page));
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in.consumeSystemWindowInsets();
        });
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            getWindow().getInsetsController().setSystemBarsAppearance(night ? 0 : light, light);
        }
    }

    @Override protected void onStart() {
        super.onStart();
        // Beim Klingeln soll die App über dem Sperrbildschirm erscheinen, sonst nie.
        setShowWhenLocked(Alarm.isRinging());
        setTurnScreenOn(Alarm.isRinging());
        engine.attach(this);
        StrapService.sync(this);
    }

    @Override protected void onStop() {
        super.onStop();
        engine.detach(this);
    }

    @Override protected void onDestroy() {
        if (stopScan != null) stopScan.run();
        super.onDestroy();
    }

    void show(WebView w) { root.addView(w, new FrameLayout.LayoutParams(-1, -1)); }

    @SuppressLint("GestureBackNavigation")
    @Override public void onBackPressed() {
        if (engine.web() != null && engine.web().canGoBack()) engine.web().goBack();
        else moveTaskToBack(true);
    }

    // Armband wählen

    private String[] missing() {
        List<String> need = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 31) { need.add(Manifest.permission.BLUETOOTH_SCAN); need.add(Manifest.permission.BLUETOOTH_CONNECT); }
        else need.add(Manifest.permission.ACCESS_FINE_LOCATION);
        need.removeIf(p -> checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED);
        return need.toArray(new String[0]);
    }

    void pickStrap(int id) {
        if (scanId > 0) engine.reject(scanId, "Neue Suche gestartet");
        scanId = id;
        List<String> ask = new ArrayList<>(List.of(missing()));
        if (ask.isEmpty()) { scan(); return; }
        if (Build.VERSION.SDK_INT >= 33) ask.add(Manifest.permission.POST_NOTIFICATIONS);
        requestPermissions(ask.toArray(new String[0]), PERMISSIONS);
    }

    @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) {
        if (code != PERMISSIONS || scanId == 0) return;
        if (missing().length == 0) scan();
        else endScan(null, "Ohne diese Berechtigung findet die App dein Armband nicht. Du kannst sie in den Android-Einstellungen unter Apps, Eigenpuls erlauben.");
    }

    private void endScan(JSONObject found, String error) {
        int id = scanId;
        scanId = 0;
        if (id == 0) return;
        if (error != null) engine.reject(id, error); else engine.resolve(id, found);
    }

    private record Found(String address, String name) {
        @Override public String toString() { return name; }
    }

    @SuppressLint("MissingPermission")
    private void scan() {
        BluetoothManager bm = getSystemService(BluetoothManager.class);
        BluetoothLeScanner scanner = bm.getAdapter() == null ? null : bm.getAdapter().getBluetoothLeScanner();
        if (scanner == null) { endScan(null, "Bluetooth ist ausgeschaltet"); return; }

        ArrayAdapter<Found> list = new ArrayAdapter<>(this, android.R.layout.simple_list_item_1);
        // Ein schon gekoppeltes Armband sendet oft keine Kennung mehr und fehlte sonst in der Suche.
        for (BluetoothDevice d : bm.getAdapter().getBondedDevices()) offer(list, d, d.getName(), false);
        ScanCallback cb = new ScanCallback() {
            @Override public void onScanResult(int type, ScanResult r) {
                ScanRecord rec = r.getScanRecord();
                List<ParcelUuid> ids = rec == null ? null : rec.getServiceUuids();
                String name = rec != null && rec.getDeviceName() != null ? rec.getDeviceName() : r.getDevice().getName();
                offer(list, r.getDevice(), name, ids != null && ids.contains(new ParcelUuid(WHOOP)));
            }
        };
        AlertDialog d = new AlertDialog.Builder(this).setTitle("Welches ist dein Armband?")
            .setAdapter(list, null).setNegativeButton("Abbrechen", (x, y) -> x.cancel()).create();
        stopScan = () -> {
            stopScan = null;
            main.removeCallbacksAndMessages(null);
            try { scanner.stopScan(cb); } catch (RuntimeException e) { Log.i(Engine.TAG, "Suche war schon beendet"); }
            d.dismiss();
        };
        d.setOnCancelListener(x -> { if (stopScan != null) stopScan.run(); endScan(null, null); });
        d.getListView().setOnItemClickListener((parent, view, pos, rowId) -> {
            Found f = list.getItem(pos);
            if (stopScan != null) stopScan.run();
            try { endScan(new JSONObject().put("address", f.address).put("name", f.name), null); } catch (JSONException e) { throw new IllegalStateException(e); }
            stayInBackground();
        });
        d.show();
        scanner.startScan(null, new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), cb);
        main.postDelayed(() -> {
            if (!list.isEmpty() || stopScan == null) return;
            stopScan.run();
            endScan(null, "Kein Armband gefunden. Blinken die LEDs blau, und ist die Whoop-App geschlossen?");
        }, 30_000);
    }

    private static void offer(ArrayAdapter<Found> list, BluetoothDevice d, String name, boolean whoop) {
        if (!whoop && (name == null || !name.toUpperCase().startsWith("WHOOP"))) return;
        for (int i = 0; i < list.getCount(); i++) if (list.getItem(i).address.equals(d.getAddress())) return;
        list.add(new Found(d.getAddress(), name == null ? "Whoop " + d.getAddress() : name));
    }

    /** Einmalige Frage: Ohne diese Ausnahme legt Android die App nachts schlafen. */
    @SuppressLint("BatteryLife")
    private void stayInBackground() {
        if (getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName())) return;
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
        } catch (RuntimeException e) { Log.w(Engine.TAG, "Akku-Ausnahme nicht verfügbar", e); }
    }

    // Dateien und Druck

    void pickFiles(ValueCallback<Uri[]> done, boolean many) {
        if (filesDone != null) filesDone.onReceiveValue(null);
        filesDone = done;
        engine.dialogOpen = true;
        startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many), FILES);
    }

    void save(int id, String name, String type, String text) {
        if (saveId > 0) engine.reject(saveId, "Neues Speichern gestartet");
        saveId = id;
        saveText = text;
        engine.dialogOpen = true;
        startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, name), SAVE);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        engine.dialogOpen = false;
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (code == FILES && filesDone != null) {
            Uri[] files = uri == null ? null : new Uri[]{uri};
            if (result == RESULT_OK && data != null && data.getClipData() != null) {
                files = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = data.getClipData().getItemAt(i).getUri();
            }
            filesDone.onReceiveValue(files);
            filesDone = null;
        } else if (code == SAVE && saveId > 0) {
            int id = saveId;
            saveId = 0;
            if (uri == null) { engine.resolve(id, false); return; }
            try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                out.write(saveText.getBytes(StandardCharsets.UTF_8));
                engine.resolve(id, true);
            } catch (Exception e) {
                engine.reject(id, "Speichern gescheitert: " + e.getMessage());
            } finally { saveText = null; }
        }
    }

    void print() {
        String name = "Eigenpuls Bericht";
        getSystemService(PrintManager.class).print(name, engine.web().createPrintDocumentAdapter(name), new PrintAttributes.Builder().build());
    }
}
