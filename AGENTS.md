# knxultimate — notes for AI coding agents

KNX protocol stack for Node.js (>=18): KNX/IP tunnelling (UDP/TCP), routing (multicast), KNX/IP Secure, Data Secure, FT1.2/KBerry serial.
Full human docs: `docs/documentation.md` (also at https://www.maxsupervibe.com/docs/knxultimate/). Types: `build/index.d.ts`.
This file lists what you need to write correct code, and the mistakes agents usually make.

## Import

```ts
import { KNXClient, KNXClientEvents, dptlib, logStream } from 'knxultimate' // CommonJS build, TS types included
import type { KNXClientOptions, SecureConfig } from 'knxultimate'
```

## Pick the connection mode first

| Situation | Options |
| --- | --- |
| Plain KNX/IP interface (default choice) | `hostProtocol: 'TunnelUDP'`, `ipAddr`, `ipPort: 3671` |
| Plain interface that offers TCP | `hostProtocol: 'TunnelTCP'`, `isSecureKNXEnabled: false` |
| KNX/IP **Secure** interface | `hostProtocol: 'TunnelTCP'`, `isSecureKNXEnabled: true`, `secureTunnelConfig` |
| KNX/IP router (routing) | `hostProtocol: 'Multicast'`, `ipAddr: '224.0.23.12'`, `ipPort: 3671`, **`physAddr` required** |
| Secure router | as above + `isSecureKNXEnabled: true` + keyring with backbone key |
| KBerry/BAOS on serial (e.g. Raspberry Pi) | `hostProtocol: 'SerialFT12'`, `serialInterface: { path: '/dev/ttyAMA0' }`, `physAddr` |

Secure is **only** over `TunnelTCP` (tunnelling) or `Multicast` (routing). There is no secure UDP tunnel.
If you don't know the gateway, `await KNXClient.discoverInterfaces(5000)` returns `{ ip, port, name, ia, services, type, transport }[]`.

## Lifecycle (canonical pattern)

```ts
const client = new KNXClient({ hostProtocol: 'TunnelUDP', ipAddr: '192.168.1.10', ipPort: 3671, autoReconnect: true, loglevel: 'info' })

client.on(KNXClientEvents.error, (err) => console.error(err.name, err.message)) // always attach: EventEmitter throws on unhandled 'error'
client.on(KNXClientEvents.disconnected, (reason) => console.warn('disconnected', reason))
client.on(KNXClientEvents.indication, (packet, echoed) => {
  if (echoed) return // our own write/read/respond, echoed locally — see pitfalls
  const cemi = packet.cEMIMessage
  const ga = cemi.dstAddress.toString()          // e.g. '1/2/3'
  const src = cemi.srcAddress.toString()         // e.g. '1.1.5'
  const npdu = cemi.npdu
  if (npdu.isGroupRead) return                   // read request: no value
  if (npdu.isGroupWrite || npdu.isGroupResponse) {
    const value = dptlib.fromBuffer(npdu.dataValue, dptlib.resolve('9.001')) // you must know the DPT of the GA
  }
})

client.once(KNXClientEvents.connected, async () => {
  await client.write('1/1/1', true, '1.001')
  await client.read('1/1/2')                     // the value arrives later as an indication (GroupValue_Response)
})

client.Connect()        // not async; wait for 'connected' before sending
// ...
await client.Disconnect() // async; stops autoReconnect
```

- `Connect()` returns immediately. Sending before `connected` **throws** `The socket is not connected`.
- `autoReconnect: true` retries every 5 s after an unexpected drop. Without it, a drop is final: re-create or call `Connect()` yourself.
- Event order: `connecting` → `connected` → `indication`* → `disconnected` → `close`.

## Sending

`write(ga, value, dpt)`, `respond(ga, value, dpt)`, `read(ga)`, `writeRaw(ga, buffer, bitlength)`, `respondRaw(ga, buffer, bitlength)`.

- They **throw synchronously** when not connected or the value is invalid, **and** return a Promise for the outcome. Use `await` inside `try/catch`; with `.catch()` alone a synchronous throw escapes.
- Outcome: TunnelUDP/TunnelTCP resolve on positive `L_Data.con`, reject with `ConfirmationError` (negative con) or `RequestTimeoutError` (no con in 3 s). Multicast and SerialFT12 resolve when the frame is sent — routing has no acknowledgement, so success ≠ received.
- Telegrams are queued and paced (`KNXQueueSendIntervalMilliseconds`, default ~25 ms, don't go below 20). Don't add your own throttling on top.
- `read()` does **not** return the value. Listen for the `indication` with `isGroupResponse` on that GA, with a timeout.
- `respond()` takes the same JS value + DPT as `write()` (the `data: Buffer` type in the declaration is misleading; the value is encoded with the DPT).
- Distinguish errors by `error.name` (`ConfirmationError`, `RequestTimeoutError`, `InvalidValueError`, …).

## Datapoint values (verified against the encoder)

| DPT | JS value | Notes |
| --- | --- | --- |
| 1.x | `true` / `false` | |
| 2.x | `{ priority: 0\|1, data: 0\|1 }` | decodes to booleans |
| 3.007 / 3.008 | `{ decr_incr: 0\|1, data: 0..7 }` | `data` = step code, 0 = stop |
| 5.001 | `0..100` (%) | scaled to 0..255 |
| 5.003 | `0..360` (°) | scaled, rounding: 180 → 179 on decode |
| 5.010 | `0..255` | raw counter |
| 6.x / 7.x / 8.x / 12.x / 13.x | integer | signed/unsigned 8/16/32 bit |
| 9.x | float, e.g. `21.5` | 2-byte KNX float, precision loss is normal |
| 14.x | float | IEEE 754 32-bit |
| 10.001 (time) / 11.001 (date) / 19.001 (date+time) | `Date` | 10 = time part only, 11 = date part only (local midnight) |
| 16.000 / 16.001 | string, max 14 chars | ASCII / Latin-1 |
| 17.001 | `0..63` | scene number **0-based** (raw) |
| 18.001 | `{ save_recall: 0\|1, scenenumber: 1..64 }` | scene number **1-based**; 0 = recall, 1 = save |
| 20.x | integer enum | e.g. 20.102 HVAC mode: 0 auto, 1 comfort, 2 standby, 3 economy, 4 protection |
| 232.600 | `{ red, green, blue }` 0..255 | |
| 251.600 | `{ red, green, blue, white, mR, mG, mB, mW }` | `m*` = validity bits 0/1 |

For any other DPT: `dptlib.resolve('x.yyy')` gives the config; `examples/showDatapoints.ts` prints every DPT with a payload sample (take only the `payload` part, the rest is Node-RED wording).

Local encode/decode without a bus:

```ts
const apdu: any = {}
dptlib.populateAPDU(21.5, apdu, '9.001')                    // apdu.data: Buffer, apdu.bitlength
const v = dptlib.fromBuffer(apdu.data, dptlib.resolve('9.001'))
```

## Pitfalls (read these)

1. **Own telegrams come back as `indication` with `echoed === true`.** Every `write`/`read`/`respond` is echoed locally. Filter on the second argument, or you'll create feedback loops (write → indication → write…).
2. **Non-strict mode does not clamp.** Without `strictDatapoints: true`, a value outside the scalar range is sent *as a raw byte*: `write(ga, 128, '5.001')` sends `0x80` = 50 %, not 100 %. Validate values yourself or set `strictDatapoints: true` on the client (then `write` throws). Same per call in dptlib: `populateAPDU(v, apdu, dpt, { strict: true })`.
3. **DPT is not discoverable from the bus.** A telegram carries only bytes. Map GA → DPT from the ETS project (CSV/XML export) or ask the user; never guess from payload length alone.
4. **`physAddr` matters for Multicast and SerialFT12** (source IA on the bus, must not collide with real devices). In secure TunnelTCP it's ignored: the gateway assigns the IA.
5. **Group address format** is a string `'main/middle/sub'` (3-level). Individual addresses use dots `'1.1.5'`. Don't mix them.
6. **Scenes:** 17.001 is 0-based, 18.001 is 1-based (see table). Off-by-one is the classic bug.
7. **Some interfaces need special ACK flags.** eibPORT and Loxone: `suppress_ack_ldatareq: true` + `waitForTunnelingAck: true`. Don't set these by default.
8. **Multiple NICs / VPN:** set `localIPAddress` (TunnelUDP/Multicast) to pick the right local address.
9. **Tunnel slots are limited** on KNX/IP interfaces (a few per device). Don't create a client per request: reuse one long-lived client.
10. **Don't parse logs for state.** Use events. Logs go through `logStream` (Winston) and `loglevel` (`disable` … `trace`).

## KNX Secure

```ts
const secureTunnelConfig: SecureConfig = {
  knxkeys_file_path: process.env.KNX_KEYS_PATH,     // or knxkeys_buffer: Buffer
  knxkeys_password: process.env.KNX_KEYS_PASSWORD,
  // tunnelInterfaceIndividualAddress: '1.1.254',   // omit → auto-tries every tunnel in the keyring
}
new KNXClient({ hostProtocol: 'TunnelTCP', ipAddr, ipPort: 3671, isSecureKNXEnabled: true, secureTunnelConfig })
```

- Without a keyring: `tunnelInterfaceIndividualAddress` + `tunnelUserPassword` + `tunnelUserId` (from ETS; wrong ID → `Secure Session Status = 1`). Data Secure GAs then need `groupKeys: { '1/1/1': '<32 hex chars>' }`.
- Indications are already decrypted. A Data Secure GA without its key decodes to nothing useful: check the keyring.
- Wrong keyring password fails with `Keyring signature verification failed`.
- Never hard-code or commit real `.knxkeys` / passwords: use env vars. `examples/Secure Test.knxkeys` (password `passwordprogetto`) is a public test keyring only.
- Hardening options: `requireDeviceAuthentication`, `strictSecurity` (see docs).

## Examples to copy from

`examples/template.ts` (best starting point), `monitorBusMinimal.ts`, `samplePlainTunnelUPD.ts`, `samplePlainMulticast.ts`, `sampleSecureTunnelTCP.ts`, `sampleSecureTunnelTCPGroupKeys.ts`, `serialFT12Listener.ts`, `autoReconnect.ts`, `discoverInterfacesSimple.ts`, `datapointBasics.ts`.

## Safety

Writes act on a real building (lights, blinds, heating, locks). When generating code for a user, don't send test telegrams to GAs you haven't been given, and prefer read/monitor first.

## Maintainers

This file is checked before every release: `npm run agents:check` fails when the public API (options, events, methods, entry point, DPT list) changed since AGENTS.md was last reviewed. Update the text, then run `npm run agents:update` and commit. `test/unit/agentsDoc.test.ts` verifies the DPT table and pitfalls above.

<!-- agents-md-api-fingerprint
options=f34596eefaff
secureConfig=7e0ad4366e23
events=a28ac3220f0d
methods=1e3230baf3e3
entryPoint=41c8f2a5c89c
dptlib=a88b261472c3
-->
