package app.eigenpuls;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;

import java.time.LocalTime;
import java.time.ZonedDateTime;

/**
 * Wecker des Systems zur spätesten Zeit. Er klingelt auch dann, wenn Armband oder Auswertung ausfallen.
 * Findet die Auswertung vorher leichten Schlaf, klingelt sie früher und dieser Termin entfällt.
 */
final class Alarm {
    private static final int NOTE = 2;
    private static final long EARLY_MS = 60 * 60_000, STOP_MS = 10 * 60_000;
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static MediaPlayer player;
    private static boolean ringing;

    static boolean isOn(Context c) { return App.prefs(c).getBoolean("alarm", false); }
    static boolean isRinging() { return ringing; }

    static void set(Context c, boolean on, String time) {
        SharedPreferences p = App.prefs(c);
        // Die Seite meldet den Stand bei jedem Start. Nur eine echte Änderung hebt "heute schon geklingelt" auf.
        if (on == p.getBoolean("alarm", false) && time.equals(p.getString("alarmTime", null))) return;
        p.edit().putBoolean("alarm", on).putString("alarmTime", time).remove("rangFor").apply();
        schedule(c);
    }

    private static long next(Context c, long after) {
        LocalTime t = LocalTime.parse(App.prefs(c).getString("alarmTime", "06:45"));
        ZonedDateTime z = ZonedDateTime.now().with(t).withSecond(0).withNano(0);
        while (z.toInstant().toEpochMilli() <= after) z = z.plusDays(1);
        return z.toInstant().toEpochMilli();
    }

    static void schedule(Context c) {
        AlarmManager am = c.getSystemService(AlarmManager.class);
        PendingIntent ring = SystemReceiver.intent(c, SystemReceiver.RING);
        am.cancel(ring);
        if (!isOn(c)) return;
        long at = next(c, Math.max(System.currentTimeMillis(), App.prefs(c).getLong("rangFor", 0)));
        am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, StrapService.openApp(c)), ring);
    }

    /** @param early von der Auswertung im Weckfenster ausgelöst, nicht vom Systemwecker */
    static void ring(Context c, boolean early) {
        if (early) {
            long due = next(c, System.currentTimeMillis());
            if (due - System.currentTimeMillis() <= EARLY_MS) App.prefs(c).edit().putLong("rangFor", due).apply();
        }
        schedule(c);
        if (ringing) return;
        ringing = true;
        Engine engine = App.engine(c);
        engine.stayAwake(STOP_MS);
        engine.start();
        engine.emit("ring");

        PendingIntent open = StrapService.openApp(c);
        c.getSystemService(NotificationManager.class).notify(NOTE, new Notification.Builder(c, App.CHANNEL_ALARM)
            .setSmallIcon(R.drawable.note).setContentTitle("Guten Morgen").setContentText("Dein Wecker klingelt")
            .setCategory(Notification.CATEGORY_ALARM).setOngoing(true)
            .setContentIntent(open).setFullScreenIntent(open, true)
            .addAction(new Notification.Action.Builder(null, "Ich bin wach", SystemReceiver.intent(c, SystemReceiver.SILENCE)).build())
            .build());

        AudioAttributes use = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
        c.getSystemService(Vibrator.class).vibrate(VibrationEffect.createWaveform(new long[]{0, 600, 900}, 0), use);
        Uri tone = RingtoneManager.getActualDefaultRingtoneUri(c, RingtoneManager.TYPE_ALARM);
        if (tone == null) tone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        try {
            player = new MediaPlayer();
            player.setAudioAttributes(use);
            player.setDataSource(c, tone);
            player.setLooping(true);
            player.prepare();
            player.start();
        } catch (Exception e) {
            Log.w(Engine.TAG, "Weckton nicht abspielbar, es bleibt beim Vibrieren", e);
        }
        main.postDelayed(() -> silence(c), STOP_MS);
    }

    static void silence(Context c) {
        if (!ringing) return;
        ringing = false;
        main.removeCallbacksAndMessages(null);
        if (player != null) { player.release(); player = null; }
        c.getSystemService(Vibrator.class).cancel();
        c.getSystemService(NotificationManager.class).cancel(NOTE);
        App.engine(c).emit("silence");
    }
}
