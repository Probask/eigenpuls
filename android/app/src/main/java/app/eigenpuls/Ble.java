package app.eigenpuls;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.UUID;

/**
 * Eine Bluetooth-Verbindung zum Armband. Android verträgt immer nur einen Auftrag gleichzeitig,
 * darum die Warteschlange. Läuft vollständig auf dem Hauptthread. Kennt das Whoop-Protokoll nicht.
 */
@SuppressLint("MissingPermission") // Fehlende Rechte landen als SecurityException bei Engine.
final class Ble {
    private static final UUID CONFIG = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final String HEART_RATE = "00002a37-0000-1000-8000-00805f9b34fb";
    private static final long SETTLE_MS = 1500, STUCK_MS = 15 * 60_000;
    /** Das Koppeln läuft innerhalb eines Schreibauftrags und wartet auf die Zustimmung im Systemdialog. */
    private static final long OP_MS = 45_000;

    private interface Start { boolean run(BluetoothGatt g) throws Exception; }
    private record Op(int id, String name, Start start) {}

    private final Engine engine;
    private final Context app;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ArrayDeque<Op> queue = new ArrayDeque<>();
    private Op current;
    private BluetoothGatt gatt;
    private boolean up;
    // Laufender Verbindungsversuch
    private int connectId;
    private String address;
    private boolean auto;
    private int tries;
    private long since;

    Ble(Engine engine) {
        this.engine = engine;
        app = engine.app;
        app.registerReceiver(new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                int s = i.getIntExtra(BluetoothAdapter.EXTRA_STATE, 0);
                if (s == BluetoothAdapter.STATE_TURNING_OFF || s == BluetoothAdapter.STATE_OFF) gone("Bluetooth ist aus");
                else if (s == BluetoothAdapter.STATE_ON && connectId > 0) open();
            }
        }, new IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED));
        // Android zeigt die Kopplungsanfrage oft nur als Benachrichtigung. Die Seite weist darauf hin.
        app.registerReceiver(new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent i) {
                BluetoothDevice d = i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                if (d == null || !d.getAddress().equals(address)) return;
                if (i.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, 0) == BluetoothDevice.BOND_BONDING) engine.emit("pairing");
            }
        }, new IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED));
    }

    private BluetoothAdapter adapter() { return app.getSystemService(BluetoothManager.class).getAdapter(); }
    boolean radioOn() { BluetoothAdapter a = adapter(); return a != null && a.isEnabled(); }

    // Gemerktes Armband

    static boolean remembers(Context c) { return App.prefs(c).contains("address"); }

    JSONObject known() throws JSONException {
        SharedPreferences p = App.prefs(app);
        String a = p.getString("address", null);
        return a == null ? null : new JSONObject().put("address", a).put("name", p.getString("name", "Armband"));
    }

    void forget() {
        App.prefs(app).edit().remove("address").remove("name").apply();
        reset();
    }

    /** Trennt, ohne das Armband zu vergessen. */
    void reset() {
        connectId = 0;
        close();
    }

    // Verbinden

    void connect(int id, String address, String name, boolean auto) {
        reset();
        if (!auto && !radioOn()) { engine.reject(id, "Bluetooth ist ausgeschaltet"); return; }
        App.prefs(app).edit().putString("address", address).putString("name", name).apply();
        this.address = address;
        this.auto = auto;
        connectId = id;
        tries = 0;
        open();
    }

    /**
     * Erst zweimal direkt, dann überlässt auto es Android, stromsparend auf das Armband zu warten.
     * Nur zu warten reicht nicht: Steht die Funkverbindung noch von einer anderen App, meldet Android nichts.
     */
    private void open() {
        close();
        if (connectId == 0) return;
        since = System.currentTimeMillis();
        if (!radioOn()) return; // Weiter, sobald Bluetooth angeht.
        try {
            BluetoothDevice d = adapter().getRemoteDevice(address);
            // Ohne Kopplung kennt Android nach einem Neustart die Art der Adresse nicht mehr.
            if (d.getBondState() == BluetoothDevice.BOND_NONE && d.getType() == BluetoothDevice.DEVICE_TYPE_UNKNOWN && Build.VERSION.SDK_INT >= 33) {
                d = adapter().getRemoteLeDevice(address, BluetoothDevice.ADDRESS_TYPE_RANDOM);
            }
            gatt = d.connectGatt(app, auto && tries >= 2, new Callback(), BluetoothDevice.TRANSPORT_LE);
        } catch (SecurityException e) {
            failConnect("Die Berechtigung für Bluetooth fehlt");
            return;
        }
        if (gatt == null) failConnect("Android konnte die Verbindung nicht starten");
    }

    private void failConnect(String why) {
        int id = connectId;
        connectId = 0;
        close();
        if (id > 0) engine.reject(id, why);
    }

    /** Beim regelmässigen Aufwachen: ein hängengebliebener Versuch wird neu gestartet. */
    void nudge() {
        if (connectId > 0 && System.currentTimeMillis() - since > STUCK_MS) { tries = 0; open(); }
    }

    private void close() {
        up = false;
        main.removeCallbacksAndMessages(null);
        failOps("Verbindung getrennt");
        if (gatt == null) return;
        BluetoothGatt g = gatt;
        gatt = null;
        try { g.disconnect(); g.close(); } catch (SecurityException e) { Log.w(Engine.TAG, "Trennen ohne Recht", e); }
    }

    private void gone(String why) {
        boolean was = up;
        close();
        if (was) { Log.i(Engine.TAG, "Verbindung weg: " + why); engine.emit("gone"); }
    }

    // Aufträge

    private void failOps(String why) {
        if (current != null) engine.reject(current.id, why);
        current = null;
        for (Op o : queue) engine.reject(o.id, why);
        queue.clear();
    }

    private void add(int id, String name, Start start) {
        if (!up) { engine.reject(id, "Keine Verbindung"); return; }
        queue.add(new Op(id, name, start));
        next();
    }

    private final Runnable timeout = () -> {
        // Danach ist unklar, was das Armband noch bearbeitet. Neu verbinden ist der saubere Weg.
        gone("Zeitüberschreitung bei " + (current == null ? "?" : current.name));
    };

    private void next() {
        if (current != null || !up) return;
        current = queue.poll();
        if (current == null) return;
        main.postDelayed(timeout, OP_MS);
        try {
            if (!current.start.run(gatt)) finish(null, current.name + " wurde von Android nicht angenommen");
        } catch (Exception e) {
            finish(null, String.valueOf(e.getMessage()));
        }
    }

    private void finish(Object value, String error) {
        Op o = current;
        if (o == null) return;
        current = null;
        main.removeCallbacks(timeout);
        if (error == null) engine.resolve(o.id, value); else engine.reject(o.id, error);
        next();
    }

    private static BluetoothGattCharacteristic find(BluetoothGatt g, String s, String c) {
        BluetoothGattService service = g.getService(UUID.fromString(s));
        BluetoothGattCharacteristic ch = service == null ? null : service.getCharacteristic(UUID.fromString(c));
        if (ch == null) throw new IllegalStateException("Kanal " + c.substring(0, 8) + " nicht vorhanden");
        return ch;
    }

    boolean has(String service) { return up && gatt.getService(UUID.fromString(service)) != null; }

    void read(int id, String s, String c) { add(id, "Lesen", g -> g.readCharacteristic(find(g, s, c))); }

    @SuppressWarnings("deprecation")
    void write(int id, String s, String c, String base64) {
        byte[] v = Base64.decode(base64, Base64.NO_WRAP);
        add(id, "Schreiben", g -> {
            BluetoothGattCharacteristic ch = find(g, s, c);
            if (Build.VERSION.SDK_INT >= 33) return g.writeCharacteristic(ch, v, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothStatusCodes.SUCCESS;
            ch.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            ch.setValue(v);
            return g.writeCharacteristic(ch);
        });
    }

    @SuppressWarnings("deprecation")
    void subscribe(int id, String s, String c, boolean on) {
        add(id, "Abonnieren", g -> {
            BluetoothGattCharacteristic ch = find(g, s, c);
            BluetoothGattDescriptor d = ch.getDescriptor(CONFIG);
            if (d == null || !g.setCharacteristicNotification(ch, on)) return false;
            boolean indicate = (ch.getProperties() & BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0;
            byte[] v = !on ? BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE
                : indicate ? BluetoothGattDescriptor.ENABLE_INDICATION_VALUE : BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE;
            if (Build.VERSION.SDK_INT >= 33) return g.writeDescriptor(d, v) == BluetoothStatusCodes.SUCCESS;
            d.setValue(v);
            return g.writeDescriptor(d);
        });
    }

    /** Beim Nachholen kurz schneller funken, sonst stromsparend. */
    void fast(boolean on) {
        if (up) gatt.requestConnectionPriority(on ? BluetoothGatt.CONNECTION_PRIORITY_HIGH : BluetoothGatt.CONNECTION_PRIORITY_BALANCED);
    }

    /** Android ruft von fremden Threads auf. Alles geht auf den Hauptthread und nur für die aktuelle Verbindung. */
    @SuppressWarnings("deprecation")
    private final class Callback extends BluetoothGattCallback {
        private void on(BluetoothGatt g, Runnable r) { main.post(() -> { if (g == gatt) r.run(); }); }

        @Override public void onConnectionStateChange(BluetoothGatt g, int status, int state) {
            engine.stayAwake(20_000);
            on(g, () -> {
                if (state == BluetoothProfile.STATE_CONNECTED) {
                    // Grössere Pakete, sonst dauert das Nachholen ein Vielfaches. Danach eine feste Pause:
                    // manche Geräte melden die Aushandlung doppelt oder gar nicht.
                    g.requestMtu(517);
                    main.postDelayed(() -> { if (g == gatt && !g.discoverServices()) disconnected(133); }, SETTLE_MS);
                } else if (state == BluetoothProfile.STATE_DISCONNECTED) disconnected(status);
            });
        }

        private void disconnected(int status) {
            if (up) { gone("Status " + status); return; }
            Log.i(Engine.TAG, "Verbindungsversuch gescheitert, Status " + status);
            close();
            if (connectId == 0) return;
            // Status 133 beim ersten Versuch ist auf Android normal.
            if (auto) main.postDelayed(Ble.this::open, Math.min(60_000, 3_000L << Math.min(tries++, 5)));
            else if (++tries < 3) main.postDelayed(Ble.this::open, 800);
            else failConnect("Das Armband antwortet nicht (Status " + status + ")");
        }

        @Override public void onServicesDiscovered(BluetoothGatt g, int status) {
            on(g, () -> {
                if (up) return;
                if (status != BluetoothGatt.GATT_SUCCESS) { disconnected(status); return; }
                up = true;
                int id = connectId;
                connectId = 0;
                engine.resolve(id, null);
            });
        }

        private void done(BluetoothGatt g, int status, byte[] value) {
            String v = value == null ? null : Base64.encodeToString(value, Base64.NO_WRAP);
            on(g, () -> finish(v, status == BluetoothGatt.GATT_SUCCESS ? null
                : status == 5 || status == 8 || status == 15 || status == 137 ? "Das Armband verlangt eine Kopplung (Status " + status + ")"
                : "Bluetooth meldet Status " + status));
        }

        @Override public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            if (Build.VERSION.SDK_INT < 33) done(g, status, c.getValue());
        }
        @Override public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] v, int status) { done(g, status, v); }
        @Override public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) { done(g, status, null); }
        @Override public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) { done(g, status, null); }

        @Override public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            if (Build.VERSION.SDK_INT < 33) changed(g, c, c.getValue());
        }
        @Override public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] v) { changed(g, c, v); }

        private void changed(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            String id = c.getUuid().toString(), v = Base64.encodeToString(value, Base64.NO_WRAP);
            engine.stayAwake(id.equals(HEART_RATE) ? 2_000 : 30_000);
            on(g, () -> {
                try { engine.emit("data", new JSONObject().put("c", id).put("v", v)); } catch (JSONException e) { throw new IllegalStateException(e); }
            });
        }
    }
}
