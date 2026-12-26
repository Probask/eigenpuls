package app.eigenpuls;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.util.Log;

/** Alles, womit Android die App weckt: Einschalten, Update, halbstündlicher Takt, Wecker. */
public class SystemReceiver extends BroadcastReceiver {
    static final String TICK = "app.eigenpuls.TICK", RING = "app.eigenpuls.RING", SILENCE = "app.eigenpuls.SILENCE", INSTALLED = "app.eigenpuls.INSTALLED";

    static PendingIntent intent(Context c, String action) {
        return PendingIntent.getBroadcast(c, 0, new Intent(c, SystemReceiver.class).setAction(action), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    @Override public void onReceive(Context c, Intent i) {
        Engine engine = App.engine(c);
        switch (String.valueOf(i.getAction())) {
            case TICK -> {
                if (!Ble.remembers(c) && !Alarm.isOn(c)) return;
                engine.stayAwake(60_000);
                engine.start();
                StrapService.sync(c);
                StrapService.scheduleTick(c);
                engine.ble.nudge();
                engine.updater.check(false, null);
                engine.emit("tick");
            }
            case RING -> Alarm.ring(c, false);
            case SILENCE -> Alarm.silence(c);
            case INSTALLED -> {
                int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent ask = i.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (ask != null) c.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } else if (status != PackageInstaller.STATUS_SUCCESS) {
                    Log.w(Engine.TAG, "Installation: " + i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                }
            }
            // Eingeschaltet, aktualisiert oder Uhr umgestellt
            default -> {
                Alarm.schedule(c);
                StrapService.sync(c);
            }
        }
    }
}
