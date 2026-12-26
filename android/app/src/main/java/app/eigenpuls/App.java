package app.eigenpuls;

import android.app.Application;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;

/** Gemeinsame Einstellungen und Benachrichtigungskanäle. Der Motor lebt so lange wie der Prozess. */
public class App extends Application {
    static final String CHANNEL_LINK = "armband", CHANNEL_ALARM = "wecker", CHANNEL_UPDATE = "update";
    private Engine engine;

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL_LINK, "Verbindung zum Armband", NotificationManager.IMPORTANCE_LOW));
        nm.createNotificationChannel(new NotificationChannel(CHANNEL_UPDATE, "Neue Version", NotificationManager.IMPORTANCE_DEFAULT));
        NotificationChannel alarm = new NotificationChannel(CHANNEL_ALARM, "Wecker", NotificationManager.IMPORTANCE_HIGH);
        alarm.setSound(null, null); // Den Ton spielt Alarm selbst, damit er bis zum Ausschalten läuft.
        nm.createNotificationChannel(alarm);
    }

    static Engine engine(Context c) {
        App a = (App) c.getApplicationContext();
        if (a.engine == null) a.engine = new Engine(a);
        return a.engine;
    }

    static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences("eigenpuls", MODE_PRIVATE);
    }
}
