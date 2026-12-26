# Eigenpuls

App für die Whoop 5 ohne Abo und ohne Cloud. Sie verbindet sich per Bluetooth direkt mit dem Armband, wertet alles im Browser aus und speichert nur auf dem eigenen Gerät. Privates, nichtkommerzielles Projekt, kein Medizinprodukt.

## Starten

Am Android-Handy: [eigenpuls.apk](https://probask.github.io/eigenpuls/eigenpuls.apk) laden und installieren (ab Android 10). Die App verbindet sich auch im Hintergrund und nach einem Neustart von selbst mit dem Armband.

Ohne Installation: https://probask.github.io/eigenpuls/ in Chrome auf Android öffnen. Alle Messwerte bleiben auf dem Handy, die Adresse liefert nur das Programm.

Als Datei am Computer: `npm install && npm run build`, danach `dist/index.html` in Chrome oder Edge öffnen. Die App ist eine einzige Datei und braucht keinen Server.

| Gerät | Geht es? |
|---|---|
| Windows, Mac, Linux mit Chrome oder Edge | Ja, per Doppelklick |
| Android mit Chrome | Ja, aber über eine https-Adresse, zum Beispiel GitHub Pages |
| iPhone, iPad | Safari kann kein Bluetooth. Ansehen und Import gehen, Armband nicht |

## Armband koppeln

1. Zuerst den Datenexport bei Whoop anfordern und in Eigenpuls laden.
2. Whoop-App schliessen oder Bluetooth am Handy ausschalten. Das Armband hält nur eine Kopplung.
3. Mehrmals auf das Armband tippen, bis die LEDs blau blinken.
4. In Eigenpuls "Armband verbinden" wählen, dann unter Mehr "Daten vom Armband holen". Danach geschieht das bei jeder Verbindung von selbst.

Lehnt das Armband die Kopplung ab, bleibt der Live-Puls. Dann zählt nur, was bei offener App aufgezeichnet wird. Das kommt laut NOOP je nach Firmware vor. Das Verbindungsprotokoll unter Mehr zeigt, woran es liegt.

**Achtung:** Geholte Nächte darf das Armband löschen. Sie erscheinen danach nicht mehr in der Whoop-App.

## Was die App kann

Erholung, HRV, Ruhepuls, Atemfrequenz, Hauttemperatur, Schlaf mit geschätzten Phasen, Schlafbedarf, Belastung, Pulszonen, Kalorien, Schritte, Aktivitäten (Spazieren, Laufen und andere automatisch erkannt, auch ohne Verbindung zum Handy aufgezeichnet), Anspannung, Tagebuch mit Auswirkung auf die Erholung, Wochenvergleich, Hinweise bei auffälligen Werten, Arzt-Report, Atemübung, Wecker im leichten Schlaf, KI-Coach mit Gemini oder Claude (eigener API-Schlüssel), Whoop-Import (deutscher und englischer Export), Sicherung und CSV.

## Grenzen

- Sauerstoffsättigung kommt nur aus dem Whoop-Export. Für den Rohwert des Armbands gibt es keine gesicherte Umrechnung.
- Erholung, Belastung und Schlafphasen sind eigene Formeln und ergeben andere Zahlen als Whoop. Sie sind mit künstlichen Daten geprüft, nicht gegen ein Schlaflabor.
- Im Browser brauchen Wecker und Live-Puls die offene Seite. Die Android-App arbeitet auch im Hintergrund.
- Geprüft ist alles mit einem nachgebauten Armband, noch nicht mit einem echten.
- Die App ändert keine Firmware und kennt keinen Befehl, der das Armband löscht oder sperrt (Liste in `src/ble/protocol.ts`).

## Entwickeln

`npm run dev`, `npm test`. Aufbau: `src/ble` Funk, `src/analysis` Auswertung, `src/data` Speicher, Import und Coach, `src/ui` Oberfläche. Herkunft des Wissens: [ATTRIBUTION.md](ATTRIBUTION.md).

## Android-App

`android/` ist eine dünne Hülle ohne Bibliotheken um dieselbe HTML-Datei: Bluetooth, Dienst im Hintergrund, Wecker, Updates. Die Brücke steht in `src/native.ts` und `Engine.java`.

- Jede Änderung an der Web-App lädt die installierte App von selbst nach (Prüfung alle sechs Stunden, Rückfall auf die eingebaute Fassung, falls sie nicht startet). Braucht eine Änderung neue Android-Funktionen, `Engine.API` und `eigenpuls-api` in `index.html` erhöhen.
- Nur Änderungen in `android/` brauchen eine neue APK: `versionCode` erhöhen, pushen, die geprüfte unsignierte APK aus dem Branch `android-bau` holen, signieren und als `public/eigenpuls.apk` mit `public/app.json` ablegen. Der Schlüssel liegt nicht in diesem Repo.
- `android/test/lauf.py` prüft den ganzen Ablauf in GitHub Actions auf einem virtuellen Android mit nachgebautem Armband.

Gesundheitsdaten gehören nie in dieses Repo.
