"""Nachgebaute Whoop 5 für den virtuellen Android-Test (Bumble im netsim-Funknetz des Emulators).

Verlangt wie das Original eine Kopplung, liefert Live-Puls, Akku und die gespeicherten letzten
drei Stunden, darin ein Spaziergang von 25 Minuten. Schreibt mit, was die App tut.
Befehle auf der Standardeingabe: `weg` trennt die Verbindung, danach ist es wieder auffindbar.
"""
import asyncio, math, struct, sys, time, zlib

from bumble.core import AdvertisingData, UUID
from bumble.device import Device
from bumble.gatt import Characteristic, CharacteristicValue, Service
from bumble.hci import Address
from bumble.pairing import PairingConfig, PairingDelegate
from bumble.transport import open_transport

WORN = bytes.fromhex('aa01740001003fb12f1280733d8401b69f266a66460066025a0265020000000000007b0a8d656463ff0012163cf6a439bf2924fd3ed763fe3e3200aa000000000000000000f7000901f10b0007010c020c00000000000000000000000000000000000000000000000100656f1e1e0000009d61a7c00000003e862817')
HELLO = bytes.fromhex('aa0108000001e67123019101363e5c8d')
W = lambda n: UUID(f'fd4b000{n}-cce1-4033-93ce-002d5875f58a')


def log(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)


def crc16(b):
    c = 0xFFFF
    for x in b:
        c ^= x
        for _ in range(8):
            c = (c >> 1) ^ 0xA001 if c & 1 else c >> 1
    return c


def frame(inner):
    inner = bytes(inner) + bytes(-len(inner) % 4)
    head = b'\xaa\x01' + struct.pack('<H', len(inner) + 4) + b'\x01\x00'
    return head + struct.pack('<H', crc16(head)) + inner + struct.pack('<I', zlib.crc32(inner))


def record(t, walking):
    f = bytearray(WORN)
    hr = 95 if walking else 68 + round(4 * math.sin(t / 600))
    struct.pack_into('<I', f, 15, t)
    f[22], f[23] = hr, 1
    struct.pack_into('<H', f, 24, round(60000 / hr * 1.024))
    struct.pack_into('<f', f, 41, 0.3 if walking else 0.02)
    struct.pack_into('<H', f, 57, (t * 2 if walking else 0) & 0xFFFF)
    f[63] = 1 if walking else 0
    f[81] &= 0xCF
    struct.pack_into('<I', f, len(f) - 4, zlib.crc32(bytes(f[8:-4])))
    return bytes(f)


class Strap:
    def __init__(self, device):
        self.device, self.blocks, self.sent, self.connection = device, [], 0, None
        N = Characteristic.Properties.NOTIFY
        R = Characteristic.READABLE
        self.hr = Characteristic('2A37', N, R, b'\x00\x46')
        battery = Characteristic('2A19', Characteristic.Properties.READ, R, bytes([83]))
        secret = Characteristic.Permissions.WRITE_REQUIRES_ENCRYPTION
        self.cmd = Characteristic(W(2), Characteristic.Properties.WRITE, secret, CharacteristicValue(write=self.command))
        self.out = [Characteristic(W(n), N, R, b'') for n in (3, 4, 5, 7)]
        device.add_services([Service('180D', [self.hr]), Service('180F', [battery]), Service(W(1), [self.cmd, *self.out])])

    def later(self, coro):
        asyncio.get_running_loop().create_task(coro)

    async def notify(self, ch, data, part=180):
        for i in range(0, len(data), part):
            await self.device.notify_subscribers(ch, data[i:i + part])

    async def reply(self, cmd, seq, result, body=b''):
        await self.notify(self.out[0], frame(bytes([36, 0, cmd, seq, result]) + body))

    def command(self, connection, d):
        cmd, seq = d[10], d[9]
        if d == HELLO:
            log('HALLO gekoppelt')
            return
        log('BEFEHL', cmd)
        if cmd in (147, 11):
            self.later(self.reply(cmd, seq, 1, b'\x01' + struct.pack('<IH', int(time.time()), 0)))
        elif cmd == 22:
            log('HOLEN beginnt')
            now = int(time.time())
            walk = now - 2 * 3600
            rows = [record(t, walk <= t < walk + 1500) for t in range(now - 3 * 3600, now)]
            self.blocks, self.sent = [rows[i:i + 1800] for i in range(0, len(rows), 1800)], 0
            self.later(self.block())
        elif cmd == 23:
            self.later(self.block())
        else:
            self.later(self.reply(cmd, seq, 1))

    async def block(self):
        ch = self.out[2]
        if self.sent >= len(self.blocks):
            await self.notify(ch, frame([49, 0, 3]))
            log('HOLEN fertig')
            return
        rows = self.blocks[self.sent]
        self.sent += 1
        for r in rows:
            await self.notify(ch, r)
        await self.notify(ch, frame(bytes([49, 0, 2]) + bytes(10) + bytes([self.sent, 2, 3, 4, 5, 6, 7, 8]) + bytes(4)))


async def main(transport):
    async with await open_transport(transport) as (source, sink):
        device = Device.with_hci('WHOOP Test', Address('F0:F1:F2:F3:F4:F5'), source, sink)
        device.pairing_config_factory = lambda c: PairingConfig(sc=True, mitm=False, bonding=True, delegate=PairingDelegate(
            # Ohne eigenen Adress-Schlüssel, sonst sucht Android nach einer wechselnden Adresse, die hier niemand sendet.
            local_responder_key_distribution=PairingDelegate.KeyDistribution.DISTRIBUTE_ENCRYPTION_KEY))
        strap = Strap(device)
        data = bytes(AdvertisingData([(AdvertisingData.COMPLETE_LOCAL_NAME, b'WHOOP Test'), (AdvertisingData.FLAGS, b'\x06')]))
        device.advertising_data = data

        def connected(c):
            strap.connection = c
            log('VERBUNDEN')
            c.on('disconnection', lambda r: log('GETRENNT', r))
            c.on('pairing', lambda *a: log('KOPPLUNG ok'))
            c.on('pairing_failure', lambda r: log('KOPPLUNG gescheitert', r))
        device.on('connection', connected)
        device.on('characteristic_subscription', lambda c, ch, n, i: log('ABO', str(ch.uuid)[:12], 'an' if n else 'aus'))
        await device.power_on()
        await device.start_advertising(auto_restart=True)
        log('BEREIT')

        async def pulse():
            while True:
                await asyncio.sleep(1)
                try:
                    await device.notify_subscribers(strap.hr, bytes([0x10, 71]) + struct.pack('<H', 865))
                except Exception as e:
                    log('Puls nicht gesendet', e)
        asyncio.create_task(pulse())
        loop = asyncio.get_running_loop()
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                await asyncio.sleep(3600)
            elif line.strip() == 'weg' and strap.connection:
                await strap.connection.disconnect()


asyncio.run(main(sys.argv[1] if len(sys.argv) > 1 else 'android-netsim'))
