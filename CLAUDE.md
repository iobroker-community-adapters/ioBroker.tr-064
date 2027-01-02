# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`iobroker.tr-064` is an ioBroker adapter for the **TR-064 interface of an AVM Fritz!Box**. It switches the WLANs, reboots the box, dials numbers, reads call lists, phone book and answering machine, watches the presence of devices and listens to the call monitor on TCP port 1012.

TypeScript (CommonJS output). Sources live in `src/`, the published and runnable code is the compiled `build/` (`package.json` `main` is `build/main.js`). `build/` is gitignored — always run the build before starting the adapter or the integration tests.

## Commands

```bash
npm run build                             # tsc -p tsconfig.build.json  -> build/
npm run build:gui                         # tsx tasks.ts: sync src-shared, build src-admin, src-widgets, src-devices, src-webcomponents
npm run build:admin                       # only src-admin   -> admin/custom/      (also build:widgets -> widgets/tr-064/,
                                          #                                       build:devices -> admin/dm-widgets/,
                                          #                                       build:wc -> admin/webcomponents/)
npm run watch                             # same in watch mode
npm run check                             # type check only (tsconfig.json and tsconfig.tasks.json, noEmit)
npm run lint                              # eslint (@iobroker/eslint-config, flat config)
npx eslint -c eslint.config.mjs --fix src # autofix + prettier formatting

npm run test:package                      # validates package.json / io-package.json / admin JSON (fast)
npm run test:integration                  # starts a real js-controller + adapter instance
npm run update-oui                        # tsx tasks-oui.ts: fetches the IEEE registries -> data/oui.txt
npm run translate                         # translate-adapter -b admin/i18n/en.json
npm run release-patch                     # @alcalzone/release-script, moves the README changelog into io-package news
```

There is deliberately **no `prepare` script** — `npm ci`/`npm install` does not build. Because `build/` is neither committed nor built on install, `common.nogit` is `true` in `io-package.json`: the adapter can only be installed from npm, not from GitHub. The integration test requires that **no** js-controller is running on the machine, otherwise it aborts with "JS-Controller is already running!".

## Architecture

### Layout

| Path | Content |
| --- | --- |
| `src/main.ts` | the adapter class `Tr064Adapter extends utils.Adapter` and the whole orchestration |
| `src/lib/tr064.ts` | `TR064Client` - everything that talks to the box over SOAP |
| `src/lib/soapAuth.ts` | `isolateRequestAuth()` - patches `tr-O64` so that every SOAP request has its own authentication state |
| `src/lib/devices.ts` | `Devices` / `CDevice` - the object and state cache |
| `src/lib/calllist.ts` | call lists, their HTML template and the XML import |
| `src/lib/callmonitor.ts` | TCP client for port 1012 |
| `src/lib/phonebook.ts` | phone book, resolves numbers to names |
| `src/lib/deflections.ts` | call forwardings |
| `src/lib/presence.ts` | persons, groups, guests and unknown devices below `presence` (tab "Persons", like fb-checkpresence) |
| `src/lib/mesh.ts` | converts the mesh list of the box into nodes/links, finds the access point of a device |
| `src/lib/oui.ts` | manufacturer of a MAC address, binary search in `data/oui.txt` |
| `src/lib/systemdata.ts` | the `meta` object which stores the call lists between restarts |
| `src/lib/health.ts` | the answer to `getHealth` (page "System health" of admin): `healthFindings()` from a `HealthStatus` |
| `src/lib/states.ts` | definition of all states below `states` and `phonebook` |
| `src/lib/utils.ts` | `getProp`, `safeFunction`, `CallbackTimers`, name and value conversion |
| `src/lib/types.ts` | shapes of the data which the box delivers |
| `src/lib/adapter-config.d.ts` | augments `ioBroker.AdapterConfig` |
| `src/types/*.d.ts` | typings for the untyped packages `tr-O64` and `mdns-discovery` |
| `admin/jsonConfig.json` | the configuration dialog |
| `src-admin/` | React custom components `MeshTopology` (tab "Mesh") and `PersonAddresses` (column "MAC / IP" of the tab "Persons") (own `package.json`, vite, module federation, `guiApi: 2`) |
| `admin/custom/` | build output of `src-admin` - **committed**, rebuilt with `npm run build:admin` |
| `tasks.ts` | build of the GUI projects, run with `tsx` (root devDependency), type checked by `tsconfig.tasks.json` in `npm run check` |
| `tasks-oui.ts` | generates `data/oui.txt` from the IEEE registries (`npm run update-oui`), also type checked by `tsconfig.tasks.json` |
| `data/oui.txt` | MA-L/MA-M/MA-S of the IEEE as `prefix<TAB>name`, sorted - **committed**, shipped by `files` of `package.json` |
| `src-shared/` | mesh topology UI used by all GUI projects (`MeshView`, `meshApi`, layout, i18n) - see its README |
| `src-widgets/` | vis-2 widget set `vis2Tr064Widgets` (`Tr064FritzBox`, `Tr064Mesh`, `Tr064Presence`, `Tr064Person`, `Tr064GuestWlan`) -> `widgets/tr-064/` (**committed**), registered in `common.visWidgets` |
| `src-devices/` | ioBroker.devices plugin (`FritzBoxComponent`, `PersonComponent`, `GuestWlanComponent`) -> `admin/dm-widgets/` (**committed**), registered in `common.deviceWidgets` |
| `src-webcomponents/` | web components (`@iobroker/web-components`) `iob-tr064-fritzbox`, `-mesh`, `-presence`, `-person`, `-guest-wlan` -> `admin/webcomponents/` (**committed**), registered in `common.webComponents` |

`src-shared/` has no `node_modules`: bare imports from outside a project root would not resolve against the project's React/MUI. `tsx tasks.ts --sync` (also `prestart`/`prebuild` of every GUI project) copies it into `<project>/src/shared/`, which is gitignored - always edit `src-shared/`, never the copies (an `eslint --fix` in a project only fixes the copy).

The GUI projects use different hosts: admin and vis-2 share React/MUI through module federation, ioBroker.devices does **not** - it puts them on `window.__iobrokerShared__`. `src-devices/vite.config.ts` therefore redirects `react`, `@mui/material`, `@mui/material/styles` and `@mui/icons-material` to `src-devices/src/bridge/*`, which export the host's instances. A new name which `src-shared` imports from these packages has to be added to the bridge (the build fails otherwise); never import sub-paths like `@mui/material/Box` in `src-shared`. `tasks.ts` builds every project with its own `npm run build` - `buildReact()` of build-tools forks vite with the execArgv of tsx and breaks the CommonJS vite config of `src-devices`.

`src-webcomponents/` is different: no module federation, no MUI, React is the one of the host (the four React imports point at `lib/esm/react-19.js`, relative to the module). Every component is a build of its own (`vite build --mode <component>`) into **one** module plus its manifest `<name>.json`, which the build checks with `checkManifest()`. It imports the pure modules of `src-shared` (`meshApi`, `meshLayout`, `guestWlanApi`, `presenceApi`) and `src-widgets/src/format.ts` by their relative path - never a `.tsx` with MUI - and gets no copy in `src/shared/`. The words come from the dictionaries of the adapter (`tr064_*`, `fritzdm_*`, the vis-2 keys with the prefix `vis_`, own `wc_*` in `src/i18n.ts`): the build puts only the keys which the sources name literally (or as `` `prefix_${x}` ``) into a module and fails on a key without English text. The name of a component is the label of the native widget (devices label if there is one), so vis-2 and devices hide the component in favor of their own widget. The elements measure nothing: they lay out with container queries.

`src/lib/adapter-config.d.ts` is hand-maintained and must be kept in sync with `native` in `io-package.json` **and** with `admin/jsonConfig.json` — nothing generates it.

### Talking to the box: `src/lib/tr064.ts`

`TR064Client extends TR064` of the npm package `tr-O64` (note the capital `O`, it is a fork of `tr-064`). The package has no typings; `src/types/tr-O64.d.ts` declares the part which is used here.

- `init()` fetches all actions once and stores them as fields. Which services a box offers depends on model and firmware, therefore **every** action is fetched through `safeFunction()`: a missing action becomes a function which only calls the callback. Never call an action directly without that guard.
- `initWLANs()` maps the `WLANConfiguration:<n>` services: `1` is 2.4 GHz, `2` is 5 GHz, the **last** one is always the guest WLAN (AVM: "one more service is listed" for the guest access point). A third physical access point is a second 5 GHz (FRITZ!Box 4060) or a 6 GHz one (5690 Pro); `NewX_AVM-DE_FrequencyBand` of its `GetInfo` (`5000`/`6000`) decides between `wlan52` and `wlan60`, a firmware without that argument gets `wlan52`. A band the box does not have is `undefined` and its states are not created. Never hard-code `:3` as guest WLAN (issues #726, #667).
- The external IP addresses come from a second device (`initIGDDevice`), which is initialized asynchronously. Directly after `init()` those actions may still be missing.
- `initTR064Device()` of `tr-O64` calls back only when the description (SCPD) of **every** service arrived; for a description which the box does not deliver it neither calls back nor reports an error (FRITZ!OS 8.24 Labor: `x_speedtestSCPD.xml`, issue #653). `guardServiceDescriptions()` in `src/lib/tr064.ts` therefore patches `Device.prototype._addService` with `SCPD_TIMEOUT`: such a service becomes an empty service with `meta.unavailable` and is logged. `connect()` additionally limits the whole `init()` to `INIT_TIMEOUT`.
- `tr-O64` keeps nonce, digest and challenge counter (`chCount`) once per device, so parallel requests pushed the counter over its limit and failed with "Credentials incorrect" although the login was correct (issue #836). `isolateRequestAuth()` in `src/lib/soapAuth.ts` therefore patches `Service.prototype._sendSOAPActionRequest`: every request gets a view of the device with its own `_auth`, and only nonce, realm and digest go back to the device. The library repeats a challenged request through the same (patched) function, so a view must be recognized and passed on unchanged - a new view would reset `chCount` every time and a wrong password would loop forever. If the box accepts only its newest nonce, parallel requests can still invalidate each other's nonce; then they would have to be sent one after the other.
- The library works with callbacks, not promises. Answers which never arrive are caught by `CallbackTimers.wrap()` (`src/lib/utils.ts`); the timers are stopped on unload.

### Objects and states: `src/lib/devices.ts`

`Devices` keeps a copy of all objects and values of the own namespace, `CDevice` is a cursor on one device/channel.

- `dev.set(...)` only collects; nothing is written before `update()` is called. `update()` creates missing objects and writes only really changed values.
- The list of collected objects is **shared**: a `CDevice` without an own list writes into `Devices.list`, so `dev.update()` and `devices.update()` flush the same list.
- `setChannelEx()` converts umlauts, spaces and dots of a device name into a valid object ID (`normalizedName()`), `setChannel()` does not.

### The meta object: `src/lib/systemdata.ts`

`SystemData` is written into the object `tr-064.<instance>` with `setObject()`, and `native.callLists` holds the call lists so that counters and the last call ID survive a restart.

Everything which must **not** end up in the database is a `#` private field (`#adapter`, `#html`) — those are invisible to `JSON.stringify()`. Do not turn them into normal `private` fields: TypeScript compiles those into ordinary properties which would be serialized into the object.

`load()` takes over **only** `native` of the stored object, and `save()` writes a new plain object `{ type, common, native }`. Do not go back to `Object.assign(this, obj)` or `setObject(namespace, this)`: adapter versions from 2017 to 2020 had the own functions `load`/`save` on that object, the objects database (`deep-clone`) stored them as `{}`, and old installations still carry `"save": {}`. Copied onto the instance it hides the method and the adapter crashes with `systemData.save is not a function` (issue #739).

### Configuration

- `normalizeConfigVars()` in `src/main.ts` fixes up types and sets the defaults of options which older instances do not have (`useMDNS`, `useDeflectionOptions`).
- The call lists exist in two spellings: `generateJSON`/`generateHTML` (before 4.x) and `generateJson`/`generateHtml` (current admin). `normalizeConfig()` in `src/lib/calllist.ts` converts the old one; both may occur in existing installations.
- `config.ip` is an attribute of very old instances and is still preferred over `iporhost` (`config.ip || config.iporhost`).
- The password is encrypted with the legacy XOR scheme of ioBroker (`encrypted: true` in `jsonConfig.json`) and decrypted in `onReady()` with `this.decrypt()`. Do not switch to `encryptedNative` — that would devalue the stored passwords of all existing instances.
- `credentialId` (issue #819) selects a credential of the central credential storage of the admin (`system.credentials.<name>`, jsonConfig component `credential`). If it is set, `useCredential()` in `src/main.ts` reads `login`/`password` with `Credentials.getCredentials()` of adapter-core (which decrypts them) and overwrites `config.user`/`config.password` - the legacy decryption and its check for control characters are skipped. `Credentials.subscribeCredentials()` restarts the instance when the credential changes or is deleted; it adds its own `objectChange` listener. An empty `credentialId` keeps the old fields, so existing instances are unchanged.

### Admin

`admin/jsonConfig.json` with `i18n: true`; the keys of `admin/i18n/<lang>.json` are the **English labels**. A `table` must get the whole width (`lg`/`xl` 12): admin 8 shows a narrow table as cards whose fields are too small to read (issue #743). The button "Find a device" sends the message `discovery` with `native: true` and gets the device list back as `{ native: { devices } }` (`useNative`). Without `native: true` the same command answers with a JSON string, like all versions before — user scripts rely on that. The devices come from `getHostList()` - one XML list of `X_AVM-DE_GetHostListPath`, the single `GetGenericHostEntry` requests only as fallback - and the command is answered in every case (issue #742).

### Connection to the box

`connect()` in `src/main.ts` calls `TR064Client.init()`. A box which does not answer is **not** a
reason to stop the adapter: the attempt is repeated every `RECONNECT_INTERVAL` (30 s) until it
works, and only then the objects are created, the polling starts and `subscribeStates()` runs. The
detailed error block is logged once, the following attempts only at debug level.

The last step of `init()` is `checkLogin()`: the first authenticated request,
`LANConfigSecurity:1 X_AVM-DE_GetCurrentUser`. It must be an action which every box has, which
cannot be switched off (`GetInfo` of the 2.4 GHz WLAN answers with error 820 when the WLAN is off,
issue #527) **and which every user may call**: it needs one of App, Dial, Phone, NAS or HomeAuto
and returns the rights of the user. `DeviceInfo:1 GetInfo` (model and firmware) needs the right
"FRITZ!Box settings"; as login check it locked out users with only call list and voice message
rights (issue #754). It is now read after the check, a failure only warns, and it is the check
itself only without `X_AVM-DE_GetCurrentUser` or after a fault of it (a user with only the
settings right). `tr-O64` reports every SOAP fault as HTTP 500 without the UPnP code, so wrong
password and missing right look the same: `loginRejected` is set for "Credentials incorrect" or
when no request was accepted, and the error block then points to user, password and rights
instead of a restart of the box.

`info.connection` shows whether the box answers. It is written by `setConnected()`, which is called
on a failed connection, on the first successful one and after every poll cycle in `updateAll()` -
so a box which disappears later also switches the state to `false`.

Because of that the adapter never calls `terminate()` any more. That also keeps the integration
test deterministic: before, the adapter exited with code 1 on the CI runners (where `fritz.box`
resolves to a public address) and the test "The adapter starts" failed or passed depending on
whether the TCP connect gave up within the 5 second observation window of the test harness.

### Presence and `jsonDeviceList`

- Only the devices of the configuration (`config.devices`, tab "Devices") are watched and listed - not all devices of the box. The search in the admin only fills the table, it has to be saved.
- `config.devices[].mac` may hold several addresses separated by comma or semicolon (`splitMacs()`, issue #549). `forEachConfiguredDevice()` asks for each of them as `AA:BB:CC:DD:EE:FF` (`normalizeMac()`); the device is active if one is active, and `NewMACAddress` is that address as configured (`lastMAC-address`). `native.mac` and `jsonDeviceList` hold the configured text; configuration and objects are matched with `macsOverlap()`/`findDeviceByMac()`, never by comparing the text.
- The channel below `devices` is named by `deviceChannelName()`: the name in the box (`NewHostName`) by default, the name of the table with `useConfiguredNames` (`entry.channelName`, made unique and valid by `prepareDeviceNames()`). mDNS must use the same function, it once wrote into a channel of its own. With `useConfiguredNames`, `deleteUnusedDevices()` deletes a channel whose `native.mac` belongs to a configured device but whose ID differs - the user switched the option on, so the old objects go. `useConfiguredNames` is `false` for instances without it and in `io-package.json`: switching it on moves objects which scripts use.
- Every SOAP fault arrives as `err.code === 500` - `tr-O64` drops the UPnP error code - so an unknown MAC (714) and an offline device cannot be told apart. A device which was never seen is logged once and listed as inactive via `onUnknown`.
- Every `GetSpecificHostEntry` is guarded by `callbackTimers.wrap()`. Without it one lost answer stops `updateAll()` for good (issue #660).

### Persons below `presence` (`src/lib/presence.ts`)

- The tab "Persons" (`config.persons`: `enabled`, `name`, `group`, `addresses`, `comment`) is independent of the tab "Devices". `addresses` mixes MAC addresses, IP addresses and host names (`splitAddresses()`: a text which is neither MAC nor IP and has no colon is a host name, compared in lower case with `NewHostName`; an IPv6 address needs a colon, otherwise a name like `cafe` would be an IP); a person is present while one of them is active. IPs and host names are matched only against the XML host list - without it a person with one of them is left unchanged. A host name which the box does not list is warned once (the name itself only with `silly`). The column "MAC / IP" is the custom component `PersonAddresses` (`src-admin`): chips with an autocomplete over `discovery` without `native` (the found devices, asked once per page, not per row) plus the devices of the tab "Devices" (`globalData`); it still stores the comma separated text, so the adapter does not know about it. A table cell gets `custom: true` from `ConfigTable` and therefore `onChange(attr, value)`. `Presence` is created once on the first connection; `init()` deletes every object below `presence` which is not wanted any more and takes over `present`, `lastArrival`/`lastDeparture`, `history` and the sums of today (by the `ts` of the state) from the stored states.
- One XML host list per poll cycle (`getHostListXml()` - **without** the one-by-one fallback of `getHostList()`, that would be 100+ requests every cycle). Without the list only the persons are read, MAC by MAC with `getHostEntries()`; a timeout skips the cycle instead of making somebody absent.
- The first determination after the setup is no event (`lastArrival`/`lastDeparture` stay 0). `presenceDelay` (minutes) keeps a person present while all devices are inactive; the departure is the first inactive poll, not the end of the delay.
- Objects are created with `extendObject()`, which keeps `common.custom`: the widgets read the history of `<person>.present` from a history/sql/influxdb instance if one logs it (`src-shared/presenceApi.ts`), otherwise the JSON `history` of the adapter.
- The channel of a person has `native.person` = the configured name. The widgets store the **name** of the person, not an object ID, and find the channel by it (`loadPersons()`/`findPerson()`).
- Person names are names in the sense of the logging rule - only `log.silly()`.

### Mesh, WAN, event log (issues #383, #269, #432, #444)

- `refreshSlow()` in `src/main.ts` runs from `updateAll()` at most every `SLOW_REFRESH_INTERVAL` (60 s): the mesh list (`useMesh`, writes `devices.<x>.accessPoint`/`connection` for every device with `lastResult`) and the event log (`useDeviceLog`).
- Mesh list and event log are paths (`X_AVM-DE_GetMeshListPath`, `X_AVM-DE_GetDeviceLogPath`) which `boxUrl()` completes to `http://<box>:<port>`. The mesh list is JSON (`getJson()`), the event log XML. The mesh JSON lists every link at both ends - `buildMeshTopology()` deduplicates by link UID and turns every link so that `from` is the upstream side (master < switch < slave < client, `UPLINK` interface is downstream).
- The admin component asks with `sendTo('mesh')` and gets a `MeshResponse` (`src/lib/types.ts`), `error: 'not connected'` while the box is not connected. Keep the interface in sync with `src-admin/src`.
- The manufacturer of a node is `device_manufacturer` of the mesh list - the box knows it from LLDP or the DHCP request - and only without it `lookupVendor()` (`src/lib/oui.ts`), which binary searches the sorted `data/oui.txt` instead of building a map of 50.000 entries; the file is read on the first lookup, i.e. only in an instance which really shows the mesh. A locally administered address (bit `0x02` of the first byte) is the randomized MAC of a phone and belongs to no manufacturer - it becomes `randomMac`, not an unknown vendor, but a manufacturer which the box names still wins over that note. Refresh the list with `npm run update-oui`, never by hand.
- Every value of a link which belongs to one of its two ends is turned with the link in `buildMeshTopology()`: the box reports `rx`/`tx` and `rx_rcpi`/`tx_rcpi` from the view of its own node 1, which is not always the upstream side. `MeshLinkInfo` therefore names them `curDown`/`curUp` (seen from the device) and `rcpiFrom`/`rcpiTo` (access point / device); `reverseLink()` in `src-shared/meshLayout.ts` swaps the pairs when it turns a link. `255` is the "unknown" of AVM for RCPI, RSNI and availability.
- A client chip of the graph carries the symbol of its `device_class` (`src-shared/deviceIcons.tsx`). The names it imports from `@mui/icons-material` have to be listed in `src-devices/src/bridge/mui-icons.ts`. A MUI icon inside the SVG needs `width`/`height` as **attributes** - a browser sizes a nested `<svg>` by them, not by the CSS of `sx`, and without them the icon grows to the size of the whole graph.
- The height of the chips is decided per card by `chipHeight()` (`src-shared/meshLayout.ts`): `CHIP_H_VENDOR` (three lines - name, manufacturer, IP address) only for a card whose devices have a signal, otherwise `CHIP_H` (two lines, manufacturer and IP address next to each other). A card of LAN devices only has a free right side, so it stays compact. The grid of a card is uniform, therefore the decision belongs to the card and not to the single chip.
- `setHostName` (`X_AVM-DE_SetHostNameByMACAddress`, FRITZ!OS 7 and newer) renames a device in the box; `canRename` of the `MeshResponse` says whether the box has the action, so the view shows no rename button for an older firmware. The name of the box decides how the channel below `devices` is called (`deviceChannelName()`), i.e. renaming moves objects unless `useConfiguredNames` is on - the dialog says so.
- `GetDeviceLog` returns a shortened log without events with addresses (logins, WLAN devices); only the XML list of the path has them. `deviceLog.newEvents` is computed by event keys (`date|time|id|msg`) against the previous reading; after a start the previous reading is `deviceLog.json`.
- `states.wlan` uses `X_AVM-DE_SetWLANGlobalEnable` (like the WLAN button, only the last active WLANs come back) and is read from `GetInfo` `NewX_AVM-DE_WLANGlobalEnable`; switching every band was the old way and switched on the guest WLAN (issue #395). It stays as fallback for firmware without the action.
- WAN: `getWANLink()` (`GetCommonLinkProperties` + `X_AVM-DE_GetActiveProvider`) and `getWANTraffic()` (IGD `GetAddonInfos` with 64 bit counters, fallback `GetTotalBytesSent/Received` which are 32 bit). A `PollEntry` can write several states from one answer (`more`); a value which the box does not report is not written.
- `updateUnchanged` (issue #441) makes `CDevice.set()` write an unchanged value too, but it still returns `false` - `setActive()` relies on that to write `lastActive` only on a change.

### WLAN QR code (`Tr064GuestWlan`, `GuestWlanComponent`)

- `sendTo('guestWlan', { wlan })` answers `GuestWlanResponse` (`src/lib/types.ts`, keep `src-shared/types.ts` in sync): SSID, password, `security` (`WPA`/`WEP`/`nopass` from `NewBeaconType`) and `hidden` from `GetBeaconAdvertisement` (`getWlanInfo(kind)`). `wlan` (`WlanQrKind`) is `guest` - the **last** WLAN configuration, also without `wlan` (5.3.0 sent `{}`) - or a band `wlan24`/`wlan50`/`wlan52`/`wlan60` (`WLAN_QR_KINDS` in `src/main.ts`); a band the box does not have answers `not supported`. `GetSecurityKeys` needs the right "FRITZ!Box settings". SSID and password are never written into a state and never logged - not even with `silly`.
- The setting `wlan` of the widgets is missing in widgets of 5.3.0: `wlanQrKind()` makes that the guest WLAN. The names and the states of a WLAN are in `src-shared/guestWlanApi.ts` (`wlanTitleKey()`, `WLAN_QR_STATES`); the texts of the guest WLAN (`tr064_guest*`) name it, the bands use `tr064_wlan*`.
- Three modes: `tile` (the code on the widget, `GuestWlanLoader` refreshes every 10 min and when the switch of the WLAN (`states.wlanGuest`, `states.wlan24`, ...), `info.connection` or its password state (`states.wlanGuestPassword`, `states.wlan24Password`, ...) change), `dialog` and `pin`. In both dialog modes the password is read only while the dialog is open (`useGuestWlanLoader()` inside the dialog) and the dialog closes after `autoClose` seconds. `pin` without a PIN is `dialog`.
- The PIN is checked in the browser: vis-2 has its own `PinPad` (`src-widgets`), ioBroker.devices the PIN pad of the host (`showPinPad()`/`onPinPadSuccess()`, rendered by the `render()` of the host next to the tile). `GuestWlanComponent` deliberately does **not** store the open dialog in the URL hash (`onOpenWidgetDialog`) - a reload would skip the PIN.
- The QR code is generated by `qrcode-generator` (devDependency of `src-widgets` and `src-devices`, imported by `src-shared/guestWlanApi.ts`). Its default `stringToBytes` takes only the low byte of every character, so `qrPath()` hands over the UTF-8 bytes - an SSID with umlauts or emojis would be broken otherwise. `wifiQrText()` escapes `\ ; , : "`. The code is always black on white (also in the dark theme): many phone cameras do not read an inverted code.
- The `PinPad` of vis-2 listens on `window` in the **capture** phase: `GuestWlanDialog` stops the propagation of its key events (otherwise they reach the button of the widget), which would also stop a bubbling listener on `window`.
- vis-2 state names `values` and `data` are taken by the base class - the widget keeps the states in `fb` and the loader state in `guest`.

### System health (`getHealth`)

- `common.supportedMessages.health`: admin sends `getHealth` (`{ lang }`) every hour to the running instance and waits 10 s at most. `healthFindings()` (`src/lib/health.ts`) is a pure function of a `HealthStatus` (unit test `test/health.js`); `healthStatus()` in `src/main.ts` collects it from flags which the adapter keeps anyway. Never ask the box in `getHealth`: what a finding needs is read on its own schedule (`refreshSlow()`: FRITZ!OS update every hour, the host list every 30 min if nothing else read it).
- A finding is a condition: every flag must fall again when the condition is over (`meshFailures`, `deviceLogFailures`, `CallLists.failures`, `Presence.hostListMissing` ...). The `...Logged` flags only control the log and stay set - do not use them for a finding.
- Nothing that admin sees itself: while the box does not answer (`boxConnected` false, i.e. `info.connection`) only `credentialsInvalid` and `loginRejected` are reported.
- `check` names are what users switch off in admin - never rename them. The README table "System health of admin" lists every check; keep it in sync. Texts in `en` and `de`, devices and persons by their configured name - no MAC or IP address, no host name, no password. More than 5 persons/devices of one kind become one finding with the number; at most 20 findings, errors first.
- `settingsRightMissing` needs both: `DeviceInfo:1 GetInfo` refused **and** no `BoxAdmin` in the rights of `X_AVM-DE_GetCurrentUser` - a lost answer alone must not report it. It is only reported if devices, persons, guests/unknown devices or the event log are set up (users with only call list rights are intended, issue #754).
- `deviceUnknown` compares with `TR064Client.knownMacs` (the MACs of the last XML host list, not older than an hour); `GetSpecificHostEntry` cannot tell an unknown device from an offline one. An empty host list is not stored - it would make every device unknown.
- `meshUnreadable` does not count `not supported`: the mesh option is on by default and old boxes have no mesh list.
- `@iobroker/types` 8.0 has no `HealthFinding`; the shape is declared in `src/lib/types.ts` after js-controller (`ioBroker.HealthFinding`).

### Call lists and answering machine

- The call lists and `states.abNewMessages` are refreshed by `refreshCalls()` in `src/main.ts`: on connect, 100 ms after the call monitor wrote `callmonitor.lastCall.timestamp`, and from `updateAll()` at most every `CALLS_REFRESH_INTERVAL` (60 s). The poll path is the only one for an instance without call monitor.
- The call monitor is a TCP stream, not a sequence of messages: `onData()` in `src/lib/callmonitor.ts` collects the data and hands every line (`\r\n` or `\n`) to `onLine()`; a rest without line break is evaluated after `LINE_FLUSH_DELAY`. Never parse a `data` chunk as one event - two events in one packet lost the second one.
- The box does not report internal calls (e.g. a door bell calling `**9`) - neither on port 1012 nor by TR-064 nor in the call list (issue #483). Only an IP phone registered at the box would see them.
- The call monitor socket uses TCP keepalive. Without it a connection which the box dropped silently (reboot) never emits `close`, is never reconnected, and the call lists freeze (issue #690).
- `refresh()` in `src/lib/calllist.ts` requests only the calls after the last known one: `timestamp` (AVM: the ID of the call list, not a point in time - it is stored as delivered, never compared by size) **together with** `id` (one of them alone is ignored by the box). A box which numbers its calls from the beginning again (another box, factory reset, restart) answers that request with an empty list forever, so an empty answer is checked with `&max=1` against the newest call: a smaller ID, or a newer call which the box did not send, rebuilds the lists from the complete list (`CallLists.rebuild()`, issue #582). IDs of the old and the new numbering cannot be compared, therefore a rebuild counts a call as new by its date and not by its ID. A running call (type 9/11) never moves `lastId`.
- A refused connection (`ECONNREFUSED`) must not stop the call monitor: a box which restarts refuses port 1012 for a while. It retries every `REFUSED_RETRY_INTERVAL` (60 s); the `#96*5*` hint is only logged if it was never connected (issue #622). Check `err.code`, not `err.errno` - `errno` is a number.
- `abNewMessages` counts the messages with `<New>1</New>` of `GetMessageList` over all answering machines with `Display` = 1 of `GetList`. **`New` = 1 means not listened yet** - the AVM document TR-064_TAM.pdf describes it the other way round, the boxes and other projects use 1 = new.
- XML files of the box are read with `getXml()`/`parseXml()` of `src/lib/utils.ts`: 10 s timeout (the call list: 30 s), the callback is called exactly once, tag names are lower case and a single element is an object, not an array. Only `http` URLs are read.
- Actions which answer with an XML list in a string (`<List><Item>`, e.g. `GetDeflections`, `X_AVM-DE_GetNumbers`) are unpacked by the wrapper of `getFunctions()` in `src/lib/deflections.ts`: the callback always gets an array, `[]` for an empty list. It once passed the single item as object, so one call forwarding created no state (issue #480).
- There is no TR-064 action for the "new missed calls" counter of a FRITZ!Fon; the call list XML has no seen/unseen flag.
- The call monitor reports only the port of the telephone (`extension`). `CallLists.ports` learns port -> `Device` from the call lists (same numbering, e.g. 10 = first DECT handset) and is stored in the `meta` object; `callmonitor.*.device` uses it (issue #215).
- `phonebooksByNumber` (issue #226): `Phonebook.byNumber(number, ownNumber)` prefers the phone books assigned to the own number (compared by the last digits, phone book by name or ID). The own number is the callee of an inbound and the caller of an outbound call - `_direction` keeps the direction, because `_type` changes with every event.
- `callmonitor.connected` is written on `connect`/`close` of the socket (issue #399).

### Misc conventions

- Use `this.setTimeout()`/`this.clearTimeout()` of adapter-core, never the global ones, so that the timers are stopped on unload.
- **Logging (issue #632):** the debug log must be shareable. Phone numbers, names, phone book and call data, host names, MAC and IP addresses, values of states and command results are logged only with `log.silly()` - a message without the data may stay at `debug`. URLs of the box are logged only through `redactUrl()`, a session ID (`sid=`) never. Warnings and infos name a configured device by its name, not by its MAC.
- `main.ts` ends with the compact mode export (`require.main !== module`) - do not remove it.

## Release flow

Changelog entries go under the `### **WORK IN PROGRESS**` placeholder in `README.md`; `@alcalzone/release-script` moves them into `io-package.json` `common.news` and creates the tag. The GitHub action publishes on a `v*` tag with npm trusted publishing.
