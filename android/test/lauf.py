"""Ganzer Ablauf auf einem virtuellen Android: koppeln, holen, Hintergrund, Neustart, Wecker."""
import json, os, re, subprocess, sys, time, urllib.request, zipfile
import xml.etree.ElementTree as ET

import websocket

APP = 'app.eigenpuls'
OUT = sys.argv[2]
os.makedirs(OUT, exist_ok=True)


def adb(*a, check=True):
    r = subprocess.run(['adb', *a], capture_output=True, text=True, timeout=180)
    if check and r.returncode:
        raise RuntimeError(f'adb {a}: {r.stdout}{r.stderr}')
    return r.stdout


def sh(cmd, check=True): return adb('shell', cmd, check=check)


def wait(what, f, seconds=60):
    end, last = time.time() + seconds, None
    while time.time() < end:
        try:
            last = f()
            if last:
                print('ok  ', what, flush=True)
                return last
        except Exception as e:
            last = repr(e)
        time.sleep(1)
    raise AssertionError(f'{what}: {last}')


def shot(name):
    with open(f'{OUT}/{name}.png', 'wb') as f:
        f.write(subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True).stdout)


def tap(pattern):
    if 'dumped' not in sh('uiautomator dump /sdcard/u.xml 2>&1', check=False):
        return False  # Bild gerade in Bewegung
    nodes = [(n.get('text') or '', n.get('bounds')) for n in ET.fromstring(sh('cat /sdcard/u.xml')).iter('node')]
    # Auf dem trägen Testrechner meldet Android gern fremde Apps als hängend. Erst wegtippen.
    if any("isn't responding" in t for t, _ in nodes):
        pattern = 'Wait'
    for t, bounds in nodes:
        if re.fullmatch(pattern, t, re.I):
            x1, y1, x2, y2 = map(int, re.findall(r'\d+', bounds))
            sh(f'input tap {(x1 + x2) // 2} {(y1 + y2) // 2}')
            return pattern != 'Wait'
    print('    sichtbar:', [t for t, _ in nodes if t][:12], flush=True)


def js(code):
    pid = sh(f'pidof {APP}').strip()
    adb('forward', 'tcp:9333', f'localabstract:webview_devtools_remote_{pid}')
    page = next(p for p in json.load(urllib.request.urlopen('http://127.0.0.1:9333/json', timeout=5)) if p['type'] == 'page')
    ws = websocket.create_connection(page['webSocketDebuggerUrl'], timeout=20, suppress_origin=True)
    try:
        ws.send(json.dumps({'id': 1, 'method': 'Runtime.evaluate', 'params': {'expression': code, 'awaitPromise': True, 'returnByValue': True}}))
        while True:
            m = json.loads(ws.recv())
            if m.get('id') == 1:
                if 'exceptionDetails' in m['result']:
                    raise RuntimeError(json.dumps(m['result']['exceptionDetails'])[:400])
                return m['result']['result'].get('value')
    finally:
        ws.close()


def text(): return js('document.body.innerText')
def click(label): return js(f'(()=>{{const b=[...document.querySelectorAll("button,a")].find(x=>x.textContent.trim().startsWith({json.dumps(label)}));b?.click();return !!b}})()')


log = open(f'{OUT}/armband.log', 'w+')
strap = subprocess.Popen([sys.executable, os.path.join(os.path.dirname(__file__), 'armband.py')], stdin=subprocess.PIPE, stdout=log, stderr=subprocess.STDOUT, text=True)
def seen(word): return open(f'{OUT}/armband.log').read().count(word)


def run():
    wait('Armband sendet', lambda: seen('BEREIT'), 60)
    # Der virtuelle Rechner ist langsam, Meldungen über träge Fremd-Apps verdecken sonst das Bild.
    sh('settings put global hide_error_dialogs 1')
    wait('Startbildschirm ruhig', lambda: float(sh('cat /proc/loadavg').split()[0]) < 6, 150)
    # Die ausgelieferte, signierte Fassung muss sich installieren lassen und starten.
    adb('install', 'public/eigenpuls.apk')
    sh(f'am start -W -n {APP}/.MainActivity')
    wait('Signierte APK startet', lambda: tap('nur nachsehen') or 'Dein Puls' in sh('cat /sdcard/u.xml'), 120)
    adb('uninstall', APP)
    adb('install', '-r', sys.argv[1])
    sh(f'dumpsys deviceidle whitelist +{APP}')
    sh(f'am start -W -n {APP}/.MainActivity')
    wait('Seite läuft in der App', lambda: 'Armband verbinden' in text(), 90)
    assert js('typeof EigenpulsNative') == 'object'
    assert js('location.href').startswith('https://probask.github.io/eigenpuls/')
    shot('1-start')

    click('Armband verbinden')
    # Beide Berechtigungen fragt Android beim ersten Verbinden ab, wie bei einer echten Neuinstallation.
    wait('Armband in der Liste', lambda: tap('WHOOP Test') or (tap('Allow') and False), 180)
    time.sleep(3)
    shot('1b-kopplung')
    def confirm():
        if seen('HALLO'):
            return True
        if not tap('Pair|Pair . connect|Pairing request.*'):
            sh('cmd statusbar expand-notifications')
    wait('Kopplung bestätigt', confirm, 120)
    sh('cmd statusbar collapse')
    js('location.hash="mehr"')
    wait('Gekoppelt', lambda: 'Gekoppelt' in text() and 'Akku 83' in text(), 60)
    click('Daten vom Armband holen')
    wait('Nachfrage', lambda: click('Ja, ab jetzt automatisch holen'))
    wait('Daten geholt', lambda: seen('HOLEN fertig') and 'Zuletzt geholt' in text(), 240)
    js('location.hash="heute"')
    wait('Spaziergang erkannt', lambda: 'Spazieren' in text() or 'Gestern' in text(), 60)
    shot('2-heute')

    # Hintergrund: Live-Puls aus, Dienst läuft, nach einem Abbruch holt die App von selbst nach.
    off = seen('2A37 aus') + seen('Heart Rate Measurement aus')
    sh('input keyevent HOME')
    wait('Dienst läuft', lambda: 'isForeground=true' in sh(f'dumpsys activity services {APP}'))
    time.sleep(5)
    print('Armband-Abos:', [l.strip() for l in open(f'{OUT}/armband.log') if 'ABO' in l][-3:])
    n = seen('HOLEN fertig')
    strap.stdin.write('weg\n'); strap.stdin.flush()
    wait('Im Hintergrund neu verbunden und nachgeholt', lambda: seen('HOLEN fertig') > n, 240)
    sh('cmd statusbar expand-notifications'); time.sleep(2); shot('3-benachrichtigung'); sh('cmd statusbar collapse')

    # Prozess weg, etwa bei Speichermangel
    n, pid = seen('HOLEN fertig'), sh(f'pidof {APP}').strip()
    sh(f'run-as {APP} kill -9 {pid}')
    wait('Nach Abschuss von selbst wieder da', lambda: seen('HOLEN fertig') > n, 240)

    # Wecker: klingelt ohne offene App
    now = sh('date +%H:%M').strip()
    h, m = map(int, now.split(':')); m += 2; h, m = (h + m // 60) % 24, m % 60
    js(f'new Promise(r=>{{EigenpulsNative.send(JSON.stringify({{id:99999,op:"alarm",on:true,time:"{h:02}:{m:02}"}}));setTimeout(r,500)}})')
    wait('Wecker klingelt', lambda: f'|{APP}|2|' in sh('cmd notification list'), 200)
    sh(f'am start -W -n {APP}/.MainActivity')
    wait('Weckbild', lambda: 'Ich bin wach' in text())
    shot('4-wecker')
    click('Ich bin wach')
    wait('Wecker still', lambda: f'|{APP}|2|' not in sh('cmd notification list'))

    # Neustart des Handys, App wird nie geöffnet
    n = seen('HOLEN fertig')
    adb('reboot'); adb('wait-for-device')
    wait('Handy wieder an', lambda: sh('getprop sys.boot_completed', check=False).strip() == '1', 240)
    sh('input keyevent 82', check=False)
    wait('Nach Neustart ohne Öffnen verbunden und nachgeholt', lambda: seen('HOLEN fertig') > n, 300)
    sh(f'am start -W -n {APP}/.MainActivity')
    wait('Daten noch da', lambda: 'Spazieren' in text() or 'Gestern' in text(), 90)
    js('location.hash="mehr"'); time.sleep(1)
    print('Protokoll:', js('document.querySelector("details pre").textContent'))
    r = js('new Promise(r=>{const o=__eigenpuls;__eigenpuls=b=>{o(b);const m=b.find(x=>x.id===88888);if(m)r(JSON.stringify(m))};EigenpulsNative.send(\'{"id":88888,"op":"update"}\')})')
    print('Update-Prüfung:', r)
    assert 'error' not in r
    # Unterscheidet sich die veröffentlichte Seite von der eingebauten, muss die App sie von selbst übernommen haben.
    with zipfile.ZipFile(sys.argv[1]) as z:
        built_in = z.read('assets/index.html')
    online = urllib.request.urlopen('https://probask.github.io/eigenpuls/index.html', timeout=30).read()
    version = lambda page: re.search(rb'Gerade l.{1,8}uft [^0-9]*([0-9.]+[0-9])', page).group(1).decode()
    print('Eingebaut:', version(built_in), 'veröffentlicht:', version(online))
    js('location.hash="mehr"')
    wait('Veröffentlichte Oberfläche läuft', lambda: f'Gerade läuft {version(online)}.' in text(), 30)
    shot('5-mehr')


try:
    run()
    print('ALLES OK')
finally:
    try:
        shot('zuletzt')
        sh('uiautomator dump /sdcard/u.xml', check=False)
        open(f'{OUT}/logcat.txt', 'w').write(adb('logcat', '-d', check=False))
        print('ABSTÜRZE', adb('logcat', '-b', 'crash', '-d', check=False)[:5000])
        print(subprocess.run(f"grep -aE ' (Eigenpuls|BluetoothGatt|BtGatt.*|chromium|bt_btm.*|BluetoothBondStateMachine): ' {OUT}/logcat.txt | cut -c1-220 | tail -60; grep -c . {OUT}/logcat.txt; echo ---; tail -60 {OUT}/armband.log", shell=True, capture_output=True, text=True).stdout)
    finally:
        strap.kill()
