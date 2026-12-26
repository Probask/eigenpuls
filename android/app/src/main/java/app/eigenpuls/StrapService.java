package app.eigenpuls;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

/** Sagt Android, dass die App im Hintergrund mit dem Armband arbeitet. Ohne sie würde sie beendet. */
public class StrapService extends Service {
    private static final int NOTE = 1;
    /** So oft wacht die App auf, holt Neues vom Armband und prüft die Verbindung. */
    private static final long TICK_MS = 30 * 60_000;
    private static boolean running;

    /** Läuft genau dann, wenn ein Armband gemerkt oder der Wecker gestellt ist. */
    static void sync(Context c) {
        Intent i = new Intent(c, StrapService.class);
        if (!Ble.remembers(c) && !Alarm.isOn(c)) { c.stopService(i); return; }
        // Ohne dieses Recht verbietet Android den Dienst und beendet die App. Der Wecker geht trotzdem.
        if (running || (Build.VERSION.SDK_INT >= 31 && c.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED)) return;
        try { c.startForegroundService(i); } catch (IllegalStateException e) { Log.w(Engine.TAG, "Dienst darf gerade nicht starten", e); }
    }

    static void refresh(Context c) {
        if (running) c.getSystemService(NotificationManager.class).notify(NOTE, note(c));
    }

    private static Notification note(Context c) {
        return new Notification.Builder(c, App.CHANNEL_LINK)
            .setSmallIcon(R.drawable.note)
            .setContentTitle("Eigenpuls")
            .setContentText(App.engine(c).status)
            .setContentIntent(openApp(c))
            .setOngoing(true).setShowWhen(false).build();
    }

    static PendingIntent openApp(Context c) {
        return PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    }

    static void scheduleTick(Context c) {
        c.getSystemService(AlarmManager.class).setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + TICK_MS, SystemReceiver.intent(c, SystemReceiver.TICK));
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        try {
            startForeground(NOTE, note(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        } catch (RuntimeException e) {
            Log.w(Engine.TAG, "Dienst nicht erlaubt", e); // Zum Beispiel ohne Bluetooth-Berechtigung.
            stopSelf();
            return START_NOT_STICKY;
        }
        running = true;
        App.engine(this).start();
        scheduleTick(this);
        return START_STICKY;
    }

    @Override public void onDestroy() { running = false; }
    @Override public IBinder onBind(Intent i) { return null; }
}
