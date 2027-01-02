/**
 * Client for the TR-064 interface of the Fritz!Box.
 *
 * Which services and actions exist depends on model and firmware of the box, therefore every
 * action is fetched with `safeFunction()` and every call has to survive a missing action.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAbsoluteDefaultDataDir } from '@iobroker/adapter-core';
import { TR064 } from 'tr-O64';
import type { Action, ActionArguments, ActionResult, Device, Service, TR064Error } from 'tr-O64';
import { Device as TR064DeviceClass } from 'tr-O64/lib/Device';

import { refresh, ROOT as CALLLIST_ROOT } from './calllist';
import { getJson, getProp, getXml, isOn, normalizeMac, parseXml, safeFunction, splitMacs } from './utils';
import type { MeshList } from './mesh';
import { isolateRequestAuth } from './soapAuth';
import { CHANNEL_STATES, STATES } from './states';
import type {
    DeviceConfigEntry,
    DeviceLogEvent,
    DeviceLogXml,
    GuestWlanInfo,
    HostEntry,
    HostListXml,
    TamListXml,
    TamMessageListXml,
    WlanSecurity,
} from './types';
import type { Tr064Adapter } from '../main';

/** Milliseconds within which the box has to deliver the description (SCPD) of one service */
const SCPD_TIMEOUT = 10_000;

/** Error of `init()` when the box answered, but refused the login (see `checkLogin()`) */
export interface LoginError extends TR064Error {
    loginRejected?: boolean;
}

/**
 * `tr-O64` reads the description (SCPD) of every service of the box and calls back only when all
 * of them arrived. For a description which the box does not deliver - e.g. `x_speedtestSCPD.xml`
 * of several FRITZ!OS 8.24 Labor versions - the library neither calls back nor reports an error,
 * so the adapter would wait forever without any log. After `SCPD_TIMEOUT` such a service is
 * replaced by an empty one with `meta.unavailable`; `safeFunction()` handles its missing actions.
 *
 * The global timer is used on purpose: this is library level without an adapter instance, and the
 * timer is `unref()`ed, so it never keeps the process alive.
 */
function guardServiceDescriptions(): void {
    const proto = TR064DeviceClass.prototype as TR064DeviceClass & { scpdGuarded?: boolean };
    if (proto.scpdGuarded) {
        return;
    }
    proto.scpdGuarded = true;

    const addService = proto._addService;
    proto._addService = function (serviceData, callback): void {
        // one holder for both, because the timer and `finish()` refer to each other
        const guard: { finished: boolean; timer?: NodeJS.Timeout } = { finished: false };
        const finish = (err: Error | null, service: Service): void => {
            if (!guard.finished) {
                guard.finished = true;
                clearTimeout(guard.timer);
                callback(err, service);
            }
        };
        guard.timer = setTimeout(() => {
            const service = { meta: { ...serviceData, unavailable: true }, actions: {}, stateVariables: {} };
            finish(null, service);
        }, SCPD_TIMEOUT);
        guard.timer.unref();

        addService.call(this, serviceData, finish);
    };
}

guardServiceDescriptions();
isolateRequestAuth();

/** The actions of one WLAN configuration service */
interface WlanFunctions {
    setEnable?: Action;
    getInfo?: Action;
    getSecurityKeys?: Action;
    setSecurityKeys?: Action;
    /** `NewBeaconAdvertisementEnabled`: `0` if the SSID is hidden */
    getBeaconAdvertisement?: Action;
}

/** A WLAN band which not every box has - also the name of the attribute of this class */
type OptionalBand = 'wlan50' | 'wlan52' | 'wlan60';

/** Name of a WLAN configuration - also the name of the attribute of this class */
export type WlanKind = 'wlan24' | OptionalBand | 'wlanGuest';

/** Readable names of the optional bands for log messages */
const BAND_NAMES: Record<OptionalBand, string> = {
    wlan50: '5 GHz',
    wlan52: 'second 5 GHz',
    wlan60: '6 GHz',
};

/** Content of the state `command` */
interface CommandRequest {
    service: string;
    action: string;
    params: ActionArguments;
}

export class TR064Client extends TR064 {
    public readonly ip: string;
    public readonly port: number;
    public readonly user: string;
    public readonly password: string;

    /** Index of the answering machine which the states `ab`/`abIndex` address */
    public abIndex: number | undefined = undefined;

    public sslDevice!: Device;
    /** Model and firmware of the box from `DeviceInfo:1 GetInfo` of the connection check */
    public boxInfo: { model: string; firmware: string } = { model: '', firmware: '' };

    public wlan24: WlanFunctions = {};
    /** Undefined if the box has no separate 5 GHz configuration */
    public wlan50: WlanFunctions | undefined = {};
    /** Undefined if the box has no second 5 GHz configuration (5 GHz high, e.g. FRITZ!Box 4060) */
    public wlan52: WlanFunctions | undefined = undefined;
    /** Undefined if the box has no 6 GHz configuration */
    public wlan60: WlanFunctions | undefined = undefined;
    public wlanGuest: WlanFunctions = {};

    /**
     * The user has no right "FRITZ!Box Settings": `DeviceInfo:1 GetInfo` was refused after the login check worked, and
     * the rights of `X_AVM-DE_GetCurrentUser` do not contain it (for the system health)
     */
    public settingsRightMissing = false;
    /** The box does not offer its IGD device - "Transmit status information over UPnP" is off (for the system health) */
    public upnpStatusOff = false;
    /** Short names of the services whose description the box did not deliver (for the system health) */
    public readonly unavailableServices = new Set<string>();
    /** MAC addresses of the last complete XML host list and when it was read (for the system health) */
    public knownMacs: { ts: number; macs: Set<string> } | null = null;
    /** A new FRITZ!OS is available: its version, `''` if the box does not name it; `undefined` if there is none */
    public firmwareUpdate: string | undefined = undefined;

    private readonly adapter: Tr064Adapter;

    private hosts: Service | undefined;
    private deviceInfo: Service | undefined;
    /** `WANCommonInterfaceConfig` of the TR-064 device and of the IGD device */
    private wanCommon: Service | undefined;
    private igdWanCommon: Service | undefined;
    private getWLANConfiguration: Service | undefined;
    private voip: Record<string, Action> | undefined;
    private stateVariables: Record<string, unknown> = {};
    private ringTimeout: ioBroker.Timeout | null = null;

    /** Actions of the box - they only exist after `init()` and only if the box offers them */
    private GetCallList!: Action;
    private getABInfo!: Action;
    private setEnableAB!: Action;
    private getTAMList!: Action;
    private getTAMMessageList!: Action;
    /** Set while `refreshTAMMessages()` runs, so that two refreshes do not overlap */
    private tamRefreshRunning = false;
    private getSpecificHostEntry!: Action;
    private getGenericHostEntry!: Action;
    private GetSpecificHostEntryExt!: Action;
    private GetChangeCounter!: Action;
    /** `UserInterface:1 GetInfo`: whether a new FRITZ!OS is available */
    private getUserInterfaceInfo!: Action;
    private getConfigFile: Action | undefined;
    private getExternalIPAddress: Action | undefined;
    private getExternalIPv6Address: Action | undefined;
    private getExternalIPv6Prefix: Action | undefined;

    /**
     * `reboot` and `reconnectInternet` are named like the states in `STATES`, because
     * `onStateChange()` calls the method with the name from `native.func`.
     */
    public reboot: Action | undefined;
    public reconnectInternet: Action | undefined;

    public constructor(adapter: Tr064Adapter, user: string, password: string, ip: string, port?: number) {
        super();
        this.adapter = adapter;
        this.ip = ip;
        this.port = port || 49000;
        this.user = user;
        this.password = password;
    }

    /** Shortcut for `safeFunction()` with the logger of this adapter */
    private safe(root: unknown, path: string, log?: boolean): Action {
        return safeFunction(root, path, this.adapter.log, log);
    }

    /** Logs the services whose description the box did not deliver (see `guardServiceDescriptions()`) */
    private logUnavailableServices(device: Device): void {
        const unavailable = Object.values(device.services)
            .filter(service => service?.meta?.unavailable)
            .map(service => service.meta.serviceType);

        for (const type of unavailable) {
            // `urn:dslforum-org:service:X_AVM-DE_Speedtest:1` -> `X_AVM-DE_Speedtest:1`
            this.unavailableServices.add(String(type).replace(/^urn:[^:]+:service:/, ''));
        }
        if (unavailable.length) {
            this.adapter.log.warn(
                `The FRITZ!Box did not deliver the description of ${unavailable.join(', ')} within ${SCPD_TIMEOUT / 1000} seconds - the functions of ${unavailable.length > 1 ? 'these services' : 'this service'} are not available`,
            );
        }
    }

    /**
     * Assigns the WLAN configurations of the box.
     *
     * AVM lists one service per physical access point and one more for the guest WLAN, which is
     * therefore always the last one: `1` is 2.4 GHz, `2` is 5 GHz, a third physical access point is
     * a second 5 GHz (5 GHz high) or a 6 GHz one. A box with one band has 1-2 (guest = 2), a 7590
     * has 1-3 (guest = 3), a 4060 and a 5690 Pro have 1-4 (guest = 4) - the 4060 with a second
     * 5 GHz band, the 5690 Pro with 6 GHz. `GetInfo` of the third access point tells which.
     *
     * `done` is called when the bands are known, because the WLAN states are created afterwards.
     */
    private initWLANs(device: Device, done: () => void): void {
        const configs: Service[] = [];
        for (let i = 1; device.services[`urn:dslforum-org:service:WLANConfiguration:${i}`]; i++) {
            configs.push(device.services[`urn:dslforum-org:service:WLANConfiguration:${i}`]);
        }
        // a configuration which cannot be read or switched is not used as the guest WLAN
        while (
            configs.length > 1 &&
            !(configs[configs.length - 1].actions?.GetInfo && configs[configs.length - 1].actions?.SetEnable)
        ) {
            configs.pop();
        }

        const functions = (service: Service | undefined): WlanFunctions => ({
            setEnable: service?.actions?.SetEnable,
            getInfo: service?.actions?.GetInfo,
            getSecurityKeys: service?.actions?.GetSecurityKeys,
            setSecurityKeys: service?.actions?.SetSecurityKeys,
            getBeaconAdvertisement: service?.actions?.GetBeaconAdvertisement,
        });
        const bands = configs.slice(1, -1);

        this.getWLANConfiguration = configs[0];
        this.wlan24 = functions(configs[0]);
        this.wlanGuest = functions(configs.length > 1 ? configs[configs.length - 1] : undefined);
        this.wlan50 = bands[0] ? functions(bands[0]) : undefined;
        this.wlan52 = undefined;
        this.wlan60 = undefined;

        const finish = (): void => {
            this.adapter.log.debug(
                `${configs.length} WLAN configurations: 5 GHz ${this.wlan50 ? 'yes' : 'no'}, ${
                    this.wlan52 ? 'second 5 GHz yes, ' : ''
                }6 GHz ${this.wlan60 ? 'yes' : 'no'}, guest = ${configs.length > 1 ? configs.length : 'none'}`,
            );
            done();
        };

        const third = bands[1];
        if (!third) {
            finish();
            return;
        }
        if (!third.actions?.GetInfo) {
            this.wlan52 = functions(third);
            finish();
            return;
        }

        third.actions.GetInfo(
            this.adapter.callbackTimers.wrap<ActionResult>(2000, (_err, info) => {
                // `5000`, a firmware which does not report the band yet, and no answer: second 5 GHz
                if (info?.['NewX_AVM-DE_FrequencyBand'] === '6000') {
                    this.wlan60 = functions(third);
                } else {
                    this.wlan52 = functions(third);
                }
                finish();
            }),
        );
    }

    /** Reads model and firmware of the box (`DeviceInfo:1 GetInfo`, needs the right "FRITZ!Box settings") */
    private readBoxInfo(device: Device, callback: (err: TR064Error | null) => void): void {
        this.safe(
            device,
            'services.urn:dslforum-org:service:DeviceInfo:1.actions.GetInfo',
            true,
        )((err: TR064Error | null, info: ActionResult) => {
            if (!err && info) {
                // shown as title of the widgets
                this.boxInfo = { model: info.NewModelName || '', firmware: info.NewSoftwareVersion || '' };
            }
            callback(err);
        });
    }

    /**
     * Checks with the first authenticated requests that the box answers and accepts the login.
     *
     * `LANConfigSecurity:1 X_AVM-DE_GetCurrentUser` is allowed for every user with one of the
     * rights App, Dial, Phone, NAS or HomeAuto (AVM: TR-064_LAN_Config_Security.pdf) and returns
     * the rights of the user. `DeviceInfo:1 GetInfo` needs the right "FRITZ!Box settings": a user
     * with only the rights for call lists and voice messages was refused there and never connected
     * (issue #754). It is therefore only the check for a firmware without `X_AVM-DE_GetCurrentUser`
     * or a user who has no other right than the settings. `GetInfo` of the WLAN, used before
     * 5.1.0, answers with error 820 when the WLAN is off (issue #527).
     *
     * `tr-O64` drops the UPnP error code of a SOAP fault and reports HTTP 500 only, so a wrong
     * password and a missing right cannot be told apart. The login counts as refused when the
     * library reports "Credentials incorrect" or when none of the requests is accepted: wrong user
     * or password, a user without any right, or logins blocked after wrong attempts.
     */
    private checkLogin(device: Device, callback: (err?: TR064Error | string | null) => void): void {
        const done = (err: TR064Error | null): void => {
            if (err && (err.code === 500 || err.code === 401 || /credentials/i.test(err.message))) {
                (err as LoginError).loginRejected = true;
            }
            callback(err);
        };

        const getCurrentUser = getProp<Action>(
            device,
            'services.urn:dslforum-org:service:LANConfigSecurity:1.actions.X_AVM-DE_GetCurrentUser',
        );
        if (typeof getCurrentUser !== 'function') {
            this.readBoxInfo(device, done);
            return;
        }

        getCurrentUser((err, result) => {
            if (err && /credentials/i.test(err.message)) {
                done(err);
                return;
            }
            if (err) {
                // e.g. a user with only the right for the settings
                this.adapter.log.debug(`X_AVM-DE_GetCurrentUser failed: ${err.message}`);
                this.readBoxInfo(device, done);
                return;
            }

            const rights = new Map(
                [
                    ...String(result?.['NewX_AVM-DE_CurrentUserRights'] || '').matchAll(
                        /<path>([^<]*)<\/path>\s*<access>([^<]*)<\/access>/g,
                    ),
                ].map(m => [m[1], m[2]]),
            );
            this.adapter.log.debug(
                `Rights of the FritzBox user: ${[...rights].map(([path, access]) => `${path}=${access}`).join(', ') || 'unknown'}`,
            );

            this.readBoxInfo(device, err => {
                // a refusal of `GetInfo` alone could also be a lost answer - the rights must not contain the settings
                const settings = rights.get('BoxAdmin');
                this.settingsRightMissing = !!err && (!settings || settings === 'none');
                if (err) {
                    this.adapter.log.warn(
                        'The FritzBox user has no right for the FritzBox settings. Functions which need it (e.g. WLAN, devices, persons, mesh, event log) are not available.',
                    );
                    this.adapter.log.warn(
                        'If you need them, enable "FRITZ!Box settings" for the user in the FritzBox under System > FRITZ!Box Users.',
                    );
                }
                callback(null);
            });
        });
    }

    /** Connects to the box and collects all actions which the adapter uses */
    public init(callback: (err?: TR064Error | string | null) => void): void {
        this.initTR064Device(this.ip, this.port, (err, device) => {
            if (err || !device) {
                callback(err || '!device');
                return;
            }

            device.login(this.user, this.password);
            this.sslDevice = device;
            this.logUnavailableServices(device);

            this.hosts = device.services['urn:dslforum-org:service:Hosts:1'];
            this.deviceInfo = device.services['urn:dslforum-org:service:DeviceInfo:1'];
            this.wanCommon = device.services['urn:dslforum-org:service:WANCommonInterfaceConfig:1'];
            this.reboot = device.services['urn:dslforum-org:service:DeviceConfig:1']?.actions.Reboot;
            // in: NewX_AVM-DE_Password, NewX_AVM-DE_ConfigFileUrl
            this.getConfigFile =
                device.services['urn:dslforum-org:service:DeviceConfig:1']?.actions['X_AVM-DE_GetConfigFile'];

            this.GetCallList = this.safe(
                device,
                'services.urn:dslforum-org:service:X_AVM-DE_OnTel:1.actions.GetCallList',
            );

            this.getUserInterfaceInfo = this.safe(
                device,
                'services.urn:dslforum-org:service:UserInterface:1.actions.GetInfo',
            );
            this.getABInfo = this.safe(device, 'services.urn:dslforum-org:service:X_AVM-DE_TAM:1.actions.GetInfo');
            this.setEnableAB = this.safe(device, 'services.urn:dslforum-org:service:X_AVM-DE_TAM:1.actions.SetEnable');
            this.getTAMList = this.safe(device, 'services.urn:dslforum-org:service:X_AVM-DE_TAM:1.actions.GetList');
            this.getTAMMessageList = this.safe(
                device,
                'services.urn:dslforum-org:service:X_AVM-DE_TAM:1.actions.GetMessageList',
            );

            this.voip = this.sslDevice.services['urn:dslforum-org:service:X_VoIP:1']?.actions;

            this.getSpecificHostEntry = this.safe(this, 'hosts.actions.GetSpecificHostEntry');
            this.getGenericHostEntry = this.safe(this, 'hosts.actions.GetGenericHostEntry');
            this.GetSpecificHostEntryExt = this.safe(this, 'hosts.actions.X_AVM-DE_GetSpecificHostEntryExt');
            this.GetChangeCounter = this.safe(this, 'hosts.actions.X_AVM-DE_GetChangeCounter');

            this.stateVariables = {};
            if (this.hosts?.stateVariables) {
                this.stateVariables.HostNumberOfEntries = this.hosts.stateVariables.HostNumberOfEntries;
                this.stateVariables.changeCounter = this.hosts.stateVariables['X_AVM-DE_ChangeCounter'];
            }

            this.initIGDDevice(this.ip, this.port, (err, device) => {
                // the TR-064 device answered, so a missing IGD device is the setting of the box
                this.upnpStatusOff = !!err || !device;
                if (err) {
                    this.adapter.log.error(`initIGDDevice:${err.message} - ${JSON.stringify(err)}`);
                    return;
                }
                if (!device) {
                    return;
                }
                this.logUnavailableServices(device);
                this.igdWanCommon = device.services['urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1'];

                const wanIp = device.services['urn:schemas-upnp-org:service:WANIPConnection:1'];
                if (!wanIp) {
                    return;
                }
                this.getExternalIPAddress = wanIp.actions.GetExternalIPAddress;
                this.getExternalIPv6Address = wanIp.actions.X_AVM_DE_GetExternalIPv6Address;
                this.getExternalIPv6Prefix = wanIp.actions.X_AVM_DE_GetIPv6Prefix;
                this.reconnectInternet = wanIp.actions.ForceTermination;
            });

            // the time limit of the whole connection (`INIT_TIMEOUT` in main.ts) also covers this request
            this.initWLANs(device, () => this.checkLogin(device, callback));
        });
    }

    /**
     * Reads whether a new FRITZ!OS is available (`UserInterface:1 GetInfo`, needs the right "FRITZ!Box Settings").
     * A box without the action or a refused request keeps the last value.
     */
    public refreshFirmwareUpdate(): void {
        this.getUserInterfaceInfo(
            this.adapter.callbackTimers.wrap<ActionResult>(5000, (err, info) => {
                if (err || !info || info.NewUpgradeAvailable === undefined) {
                    return;
                }
                this.firmwareUpdate = isOn(info.NewUpgradeAvailable)
                    ? String(info['NewX_AVM-DE_Version'] || '')
                    : undefined;
            }),
        );
    }

    /** Reads the call list of the box and writes the states of the lists */
    public refreshCalllist(): void {
        if (!this.adapter.config.calllists.use) {
            return;
        }

        this.GetCallList((err, data) => {
            refresh(
                this.adapter,
                this.adapter.systemData,
                err,
                data,
                (list, n, html) => {
                    const id = `${CALLLIST_ROOT}.${n}`;
                    if (list.cfg?.generateJson) {
                        this.adapter.devices.root.set(`${id}.json`, JSON.stringify(list.array));
                    }
                    this.adapter.devices.root.set(`${id}.count`, list.count);
                    if (list.cfg?.generateHtml) {
                        this.adapter.devices.root.set(`${id}.html`, html);
                    }
                    this.adapter.log.debug(`Calllist ${n} regenerated`);
                },
                () => {
                    this.adapter.devices.root.update();
                    this.adapter.log.debug('Calllist states updated');
                },
            );
        });
    }

    /**
     * Counts the new messages of all answering machines and writes `states.abNewMessages`.
     *
     * A message with `<New>1</New>` has not been listened to yet. The box clears the flag when the
     * message is played (e.g. on a FRITZ!Fon), so the number goes down again with the next refresh.
     * The AVM documentation describes `New` the other way round, which does not match the boxes.
     * The state is only written if at least one message list could be read.
     */
    public refreshTAMMessages(done?: () => void): void {
        if (this.tamRefreshRunning) {
            done?.();
            return;
        }
        this.tamRefreshRunning = true;

        this.getTAMList(
            this.adapter.callbackTimers.wrap<ActionResult>(3000, (err, data) => {
                this.getTAMIndexes(err ? undefined : data?.NewTAMList, indexes => {
                    let count = 0;
                    let readable = 0;

                    const next = (): void => {
                        const index = indexes.shift();
                        if (index === undefined) {
                            this.tamRefreshRunning = false;
                            if (!readable) {
                                done?.();
                                return;
                            }
                            this.adapter.devStates.setAndUpdate(STATES.abNewMessages.name, count, () => done?.());
                            return;
                        }

                        this.countNewTAMMessages(index, newMessages => {
                            if (newMessages !== undefined) {
                                readable++;
                                count += newMessages;
                            }
                            next();
                        });
                    };

                    next();
                });
            }),
        );
    }

    /** Indexes of the answering machines which are shown in the web interface, out of `GetList` */
    private getTAMIndexes(tamList: string | undefined, cb: (indexes: number[]) => void): void {
        if (!tamList) {
            // a firmware without `GetList` (added 2016) has only the first answering machine
            cb([0]);
            return;
        }

        parseXml<TamListXml>(tamList, (_err, json) => {
            const items = json?.list?.item;
            const list = Array.isArray(items) ? items : items ? [items] : [];
            cb(list.filter(item => item.display === '1').map(item => ~~Number(item.index)));
        });
    }

    /** Counts the new messages of one answering machine - `undefined` if its list cannot be read */
    private countNewTAMMessages(index: number, cb: (count: number | undefined) => void): void {
        this.getTAMMessageList(
            { NewIndex: index },
            this.adapter.callbackTimers.wrap<ActionResult>(3000, (err, data) => {
                const url = data?.NewURL;
                // like the call list, the message list is only read by http
                if (err || !url || url.startsWith('https:')) {
                    cb(undefined);
                    return;
                }

                getXml<TamMessageListXml>(url, (httpErr, json) => {
                    if (httpErr) {
                        this.adapter.log.debug(
                            `Cannot read the messages of answering machine ${index}: ${httpErr.message}`,
                        );
                        cb(undefined);
                        return;
                    }
                    const messages = json?.root?.message;
                    const list = Array.isArray(messages) ? messages : messages ? [messages] : [];
                    cb(list.filter(message => message.new === '1').length);
                });
            }),
        );
    }

    /** Reads the state of the answering machine with the index `val` */
    public setABIndex(val?: ioBroker.StateValue, cb?: () => void): void {
        if (val === undefined) {
            val = this.abIndex ?? null;
        }
        if (val === null || val === undefined) {
            val = this.adapter.devices.getval('states.abIndex', 0) ?? 0;
        }
        this.abIndex = ~~Number(val);

        this.getABInfo({ NewIndex: this.abIndex }, (err, data) => {
            if (err || !data) {
                return;
            }
            this.adapter.devStates.setAndUpdate('ab', !!data.NewEnable, cb);
        });
    }

    /** Switches the answering machine on or off. `val` may be `<index>,<state>` */
    public setAB(val: ioBroker.StateValue): void {
        let idx = this.abIndex;

        if (typeof val === 'string') {
            const ar = val.replace(/\s/g, '').split(',');
            if (ar.length > 1) {
                val = ar[1];
                idx = ~~Number(ar[0]);
            }
        }

        // the part after the comma is a string: "0", "false" and "off" must switch off
        this.setEnableAB({ NewIndex: idx ?? 0, NewEnable: isOn(val) ? 1 : 0 }, () => {});
    }

    /**
     * Lets a phone ring. `val` is `<number>[,<seconds>]` - with an internal number like `**610`
     * that phone rings, with an external one the box calls it.
     */
    public ring(val: ioBroker.StateValue): void {
        if (!val) {
            return;
        }

        const ar = val.toString().split(',');
        if (!ar.length || !this.voip) {
            return;
        }

        this.adapter.log.debug(`Ring${ar.length >= 2 ? ` for ${~~Number(ar[1].trim())} s` : ''}`);
        this.adapter.log.silly(`Ring: ${JSON.stringify(ar)}`);
        this.safe(
            this.voip,
            'X_AVM-DE_DialNumber',
            true,
        )({ 'NewX_AVM-DE_PhoneNumber': ar[0] }, err => {
            if (err) {
                this.adapter.log.warn(`Ring Error: ${err.message}`);
                return;
            }

            if (ar.length >= 2) {
                const duration = ~~Number(ar[1].trim());
                this.ringTimeout =
                    this.adapter.setTimeout(() => {
                        this.adapter.log.debug(`End Ring after ${duration}s`);
                        this.ringTimeout = null;
                        this.safe(this.voip, 'X_AVM-DE_DialHangup', true)({}, () => {});
                    }, duration * 1000) ?? null;
            }
        });
    }

    /** Stops a running ring timer - used on unload */
    public clearRingTimeout(): void {
        if (this.ringTimeout) {
            this.adapter.clearTimeout(this.ringTimeout);
            this.ringTimeout = null;
        }
    }

    /**
     * Reads all devices which the box knows. `callback` is called exactly once.
     *
     * `X_AVM-DE_GetHostListPath` returns all of them in one XML list. Asking every device with
     * `GetGenericHostEntry` - as before - took longer than the 20 seconds of the admin button
     * for a box with 100 and more devices, and it never answered if one request failed or the box
     * had no device at all (issue #742). The single requests stay for a firmware without the list.
     */
    public getHostList(callback: (err: Error | null, hosts: HostEntry[]) => void): void {
        this.adapter.log.debug('getHostList');
        this.getHostListXml((err, hosts) => {
            if (err) {
                this.adapter.log.debug(`Host list: ${err.message}`);
                this.getHostListOneByOne(callback);
            } else {
                callback(null, hosts);
            }
        });
    }

    /**
     * Reads the XML host list of `X_AVM-DE_GetHostListPath` without the slow fallback of
     * `getHostList()`: a box without the list answers with an error. `callback` is called exactly
     * once. `NewX_AVM-DE_Guest` is `'1'` for a device of the guest network.
     */
    public getHostListXml(callback: (err: Error | null, hosts: HostEntry[]) => void): void {
        const getPath = this.hosts?.actions?.['X_AVM-DE_GetHostListPath'];
        if (!getPath) {
            callback(new Error('not supported'), []);
            return;
        }

        getPath(
            this.adapter.callbackTimers.wrap<ActionResult>(5000, (err, res) => {
                const path = res?.['NewX_AVM-DE_HostListPath'];
                if (err || !path) {
                    callback(new Error(`X_AVM-DE_GetHostListPath: ${err ? JSON.stringify(err) : 'no path'}`), []);
                    return;
                }
                getXml<HostListXml>(this.boxUrl(path), (xmlErr, json) => {
                    if (xmlErr) {
                        callback(xmlErr, []);
                        return;
                    }
                    const item = typeof json?.list === 'object' ? json.list.item : undefined;
                    const items = item ? (Array.isArray(item) ? item : [item]) : [];
                    // the list holds at least the host of ioBroker - an empty one would make every device unknown
                    if (items.length) {
                        this.knownMacs = {
                            ts: Date.now(),
                            macs: new Set(
                                items.map(host => normalizeMac(String(host.macaddress ?? ''))).filter(mac => mac),
                            ),
                        };
                    }
                    callback(
                        null,
                        items.map(host => ({
                            NewHostName: String(host.hostname ?? ''),
                            NewIPAddress: String(host.ipaddress ?? ''),
                            NewMACAddress: String(host.macaddress ?? ''),
                            NewActive: String(host.active ?? '0'),
                            NewInterfaceType: String(host.interfacetype ?? ''),
                            'NewX_AVM-DE_Guest': String(host['x_avm-de_guest'] ?? '0'),
                        })),
                    );
                });
            }),
        );
    }

    /** Fallback of `getHostList()`: asks for every device on its own; a failed request is skipped */
    private getHostListOneByOne(callback: (err: Error | null, hosts: HostEntry[]) => void): void {
        const getCount = this.hosts?.actions?.GetHostNumberOfEntries;
        const getEntry = this.hosts?.actions?.GetGenericHostEntry;
        if (!getCount || !getEntry) {
            callback(new Error('the FritzBox does not deliver its host list'), []);
            return;
        }

        getCount(
            this.adapter.callbackTimers.wrap<ActionResult>(5000, (err, res) => {
                if (err || !res) {
                    callback(new Error(`GetHostNumberOfEntries: ${typeof err === 'string' ? err : err?.message}`), []);
                    return;
                }
                const all = ~~Number(res.NewHostNumberOfEntries);
                this.adapter.log.debug(`getHostList: ${all} devices, one by one`);
                const hosts: HostEntry[] = [];

                const next = (index: number): void => {
                    if (index >= all) {
                        callback(null, hosts);
                        return;
                    }
                    getEntry(
                        { NewIndex: index },
                        this.adapter.callbackTimers.wrap<ActionResult>(3000, (entryErr, entry) => {
                            if (!entryErr && entry) {
                                hosts.push(entry as unknown as HostEntry);
                            }
                            this.adapter.setTimeout(() => next(index + 1), 10);
                        }),
                    );
                };
                next(0);
            }),
        );
    }

    /**
     * Calls `callback` for every device of the configuration which the box knows, at the end with `null`.
     *
     * The box answers every fault with HTTP 500 and the library drops the UPnP error code, so an
     * unknown MAC address cannot be told apart from a device which is offline. A device which was
     * seen before is then reported with its last entry as inactive; a device which was never seen
     * is logged once and reported by `onUnknown`. Every request has a timeout, otherwise one lost
     * answer would stop the presence detection and the poll cycle.
     *
     * A device with several MAC addresses is active if one of them is active. `NewMACAddress` of the
     * reported entry is the address as written in the configuration.
     */
    public forEachConfiguredDevice(
        callback: (device: HostEntry | null, entry?: DeviceConfigEntry) => void,
        onUnknown?: (entry: DeviceConfigEntry) => void,
    ): void {
        let i = 0;
        this.adapter.log.debug('forEachConfiguredDevice');

        const doIt = (): void => {
            if (i >= this.adapter.config.devices.length) {
                callback(null);
                return;
            }

            const dev = this.adapter.config.devices[i++];
            const macs = splitMacs(dev.mac || '');

            if (!macs.length) {
                setImmediate(doIt);
                return;
            }

            this.getHostEntries(macs, answers => {
                const found = answers.filter(answer => answer.entry);
                let device = found.find(answer => ~~Number(answer.entry!.NewActive))?.entry ?? found[0]?.entry ?? null;
                const errors = answers.filter(answer => answer.error && answer.error !== 'unknown');

                if (device) {
                    // store last result to reuse if device goes offline and error 500 is returned
                    dev.lastResult = device;
                    dev.notFoundLogged = false;
                } else if (errors.some(answer => answer.error === 'timeout')) {
                    this.adapter.log.warn(`GetSpecificHostEntry: no answer for "${dev.name}"`);
                    device = dev.lastResult ?? null;
                } else if (errors.length) {
                    this.adapter.log.warn(
                        `forEachConfiguredDevice: in GetSpecificHostEntry ${i - 1} (${dev.name}): ${errors[0].error}`,
                    );
                } else if (dev.lastResult) {
                    device = dev.lastResult;
                    device.NewActive = false as unknown as string;
                } else {
                    if (!dev.notFoundLogged) {
                        dev.notFoundLogged = true;
                        this.adapter.log.info(
                            `Device "${dev.name}" is unknown to the FRITZ!Box or offline since the adapter was started. If it is online, check its MAC address in the tab "Devices"`,
                        );
                    }
                    onUnknown?.(dev);
                }

                if (device) {
                    this.adapter.log.debug(`forEachConfiguredDevice: i=${i - 1} active=${device.NewActive}`);
                    this.adapter.log.silly(
                        `forEachConfiguredDevice: i=${i - 1} ${device.NewHostName} active=${device.NewActive}`,
                    );
                    callback(device, dev);
                }
                setImmediate(doIt);
            });
        };

        doIt();
    }

    /**
     * Asks the box for the MAC addresses of one device, one after the other.
     *
     * `error` of an answer is `unknown` for error 500 (unknown address or device offline),
     * `timeout` if the box did not answer, otherwise the error text.
     */
    public getHostEntries(
        macs: string[],
        cb: (answers: { entry?: HostEntry; error?: string }[]) => void,
        answers: { entry?: HostEntry; error?: string }[] = [],
    ): void {
        if (answers.length >= macs.length) {
            cb(answers);
            return;
        }

        const mac = macs[answers.length];
        // the box writes MAC addresses as `AA:BB:CC:DD:EE:FF`, the configuration may not
        this.safe(this, 'getSpecificHostEntry')(
            { NewMACAddress: normalizeMac(mac) },
            this.adapter.callbackTimers.wrap<ActionResult>(3000, (err, result) => {
                const entry = result as unknown as HostEntry | null;
                if (err === 'timeout') {
                    answers.push({ error: 'timeout' });
                } else if (err && typeof err === 'object' && err.code === 500) {
                    answers.push({ error: 'unknown' });
                } else if (err) {
                    answers.push({
                        error: typeof err === 'string' ? err : `${err.message} - ${JSON.stringify(err)}`,
                    });
                } else if (entry) {
                    // the MAC as configured: states, `native.mac` and `jsonDeviceList` keep the spelling of the user
                    entry.NewMACAddress = mac;
                    answers.push({ entry });
                } else {
                    answers.push({ error: 'unknown' });
                }
                setImmediate(() => this.getHostEntries(macs, cb, answers));
            }),
        );
    }

    /** Writes all services and actions of the box into `commandResult` and optionally into a file */
    private dumpServices(ar: string[]): void {
        let toFile = false;
        let doLog = false;

        if (ar?.length) {
            switch (ar[1]) {
                case 'log':
                    doLog = true;
                    break;

                case 'fs':
                    toFile = true;
                    break;
            }
        }

        const services: Record<string, { actions: Record<string, unknown> }> = {};

        for (const service in this.sslDevice.services) {
            services[service] = { actions: {} };
            const oService = this.sslDevice.services[service];
            if (oService.actions) {
                for (const action in oService.actions) {
                    const v: unknown = oService.actions[action];
                    services[service].actions[action] = typeof v === 'function' ? 'fn' : v;
                    if (doLog) {
                        this.adapter.log.debug(`${service}.actions.${action}`);
                    }
                }
            }
        }

        const dump = JSON.stringify(services);

        this.adapter.devStates.setAndUpdate(STATES.commandResult.name, dump);

        if (toFile) {
            // `getAbsoluteDefaultDataDir()` is `<iobroker>/iobroker-data`, the log is next to it
            const logName = join(getAbsoluteDefaultDataDir(), '..', 'log', 'tr-64-services.json');

            try {
                writeFileSync(logName, dump);
            } catch {
                this.adapter.log.error(`Cannot write file: ${logName}`);
            }
        }
    }

    /** Executes any TR-064 command out of the state `command` */
    public command(command: ioBroker.StateValue, callback?: () => void): void {
        if (typeof command === 'string' && command.toLowerCase().startsWith('dumpservices')) {
            this.dumpServices(command.toLowerCase().split('.'));
            return;
        }

        let o: CommandRequest;
        try {
            o = JSON.parse(command as string);
        } catch {
            return;
        }

        if (!o || typeof o.params !== 'object' || o.params === null) {
            return;
        }

        this.safe(this.sslDevice.services, `${o.service}.actions.${o.action}`)(o.params, (err, res) => {
            if (err || !res) {
                void this.adapter.setState(
                    `${CHANNEL_STATES}.${STATES.commandResult.name}`,
                    JSON.stringify(err || {}),
                    true,
                    callback,
                );
                return;
            }
            // the result may contain passwords (e.g. `GetSecurityKeys`), it is in `commandResult` anyway
            this.adapter.log.debug(`Command ${o.service}#${o.action} executed`);
            this.adapter.log.silly(`Command ${o.service}#${o.action}: ${JSON.stringify(res)}`);
            void this.adapter.setState(
                `${CHANNEL_STATES}.${STATES.commandResult.name}`,
                JSON.stringify(res),
                true,
                callback,
            );
        });
    }

    public setWLAN24(
        val: ioBroker.StateValue,
        callback?: (err: TR064Error | null, result: ActionResult) => void,
    ): void {
        this.safe(this.wlan24, 'setEnable', true)({ NewEnable: val ? 1 : 0 }, (err, result) => callback?.(err, result));
    }

    public setWLAN50(val: ioBroker.StateValue): void {
        this.setWLANBand('wlan50', val);
    }

    public setWLAN52(val: ioBroker.StateValue): void {
        this.setWLANBand('wlan52', val);
    }

    public setWLAN60(val: ioBroker.StateValue): void {
        this.setWLANBand('wlan60', val);
    }

    /** Switches a WLAN band which not every box has */
    private setWLANBand(kind: OptionalBand, val: ioBroker.StateValue): void {
        const wlan = this[kind];
        if (!wlan?.setEnable) {
            return;
        }

        this.safe(
            wlan,
            'setEnable',
            true,
        )({ NewEnable: val ? 1 : 0 }, err => {
            if (err) {
                this.adapter.log.error(`${BAND_NAMES[kind]} WLAN: ${err.message} - ${JSON.stringify(err)}`);
            }
        });
    }

    public setWLANGuest(
        val: ioBroker.StateValue,
        callback?: (err: TR064Error | null, result: ActionResult) => void,
    ): void {
        this.safe(
            this.wlanGuest,
            'setEnable',
            true,
        )({ NewEnable: val ? 1 : 0 }, (err, result) => callback?.(err, result));
    }

    /** Switches all WLANs of the box */
    /**
     * Switches all WLANs like the WLAN button of the box (`X_AVM-DE_SetWLANGlobalEnable`): only the
     * WLANs which were active before are switched on again. Switching every band on its own, as
     * before, also switched on the guest WLAN and bands which the user had switched off (issue
     * #395). A firmware without that action still switches every band.
     */
    public setWLAN(val: ioBroker.StateValue, callback: (err?: TR064Error | number | null) => void): void {
        const setGlobal = this.getWLANConfiguration?.actions?.['X_AVM-DE_SetWLANGlobalEnable'];
        if (setGlobal) {
            setGlobal({ 'NewX_AVM-DE_WLANGlobalEnable': val ? 1 : 0 }, err => {
                if (err) {
                    this.adapter.log.error(`setWLAN: ${err.message} - ${JSON.stringify(err)}`);
                }
                callback(err ? -1 : null);
            });
            return;
        }

        this.setWLAN24(val, (err, result) => {
            if (err) {
                this.adapter.log.error(`setWLAN24: ${err.message} - ${JSON.stringify(err)}`);
            }
            if (err || !result) {
                callback(-1);
                return;
            }

            this.setWLANGuest(val, err => {
                if (err) {
                    this.adapter.log.error(`setWLANGuest: ${err.message} - ${JSON.stringify(err)}`);
                }
                this.setWLAN50(val);
                this.setWLAN52(val);
                this.setWLAN60(val);
                callback(null);
            });
        });
    }

    private setWLANPassword(kind: WlanKind, pw: ioBroker.StateValue): void {
        const wlan = this[kind];
        if (!wlan?.getSecurityKeys || !wlan.setSecurityKeys) {
            return;
        }

        wlan.getSecurityKeys((err, ret) => {
            if (err || !ret || ret.NewKeyPassphrase === pw) {
                return;
            }
            ret.NewKeyPassphrase = pw as string;

            wlan.setSecurityKeys!(ret, () => {});
        });
    }

    public setWLAN24Password(val: ioBroker.StateValue): boolean {
        this.setWLANPassword('wlan24', val);
        return true;
    }

    public setWLAN50Password(val: ioBroker.StateValue): boolean {
        this.setWLANPassword('wlan50', val);
        return true;
    }

    public setWLAN52Password(val: ioBroker.StateValue): boolean {
        this.setWLANPassword('wlan52', val);
        return true;
    }

    public setWLAN60Password(val: ioBroker.StateValue): boolean {
        this.setWLANPassword('wlan60', val);
        return true;
    }

    public setWLANGuestPassword(val: ioBroker.StateValue): boolean {
        this.setWLANPassword('wlanGuest', val);
        return true;
    }

    /** Starts or stops the WPS process */
    public setWPSMode(modeOrOnOff: ioBroker.StateValue): void {
        let mode = modeOrOnOff;
        if (typeof modeOrOnOff === 'boolean') {
            mode = modeOrOnOff ? 'pbc' : 'stop';
        }

        const actions = this.getWLANConfiguration?.actions;
        if (!actions?.['X_AVM-DE_SetWPSConfig'] || !actions['X_AVM-DE_GetWPSInfo']) {
            this.adapter.log.error('WPS control options not available');
            return;
        }

        actions['X_AVM-DE_SetWPSConfig'](
            {
                'NewX_AVM-DE_WPSMode': mode as string,
                'NewX_AVM-DE_WPSClientPIN': '',
            },
            () =>
                actions['X_AVM-DE_GetWPSInfo'](err => {
                    if (err) {
                        this.adapter.log.error(`X_AVM-DE_GetWPSInfo error: ${err.message}`);
                    }
                }),
        );
    }

    /** Complete URL of a path which the box returned, e.g. `/devicelog.lua?sid=...` */
    private boxUrl(path: string): string {
        if (/^https?:\/\//i.test(path)) {
            return path;
        }
        const host = this.ip.includes(':') && !this.ip.startsWith('[') ? `[${this.ip}]` : this.ip;
        return `http://${host}:${this.port}${path.startsWith('/') ? '' : '/'}${path}`;
    }

    /**
     * Kind and state of the internet connection (issue #269): `NewWANAccessType` (DSL, Ethernet,
     * X_AVM-DE_Fiber, X_AVM-DE_Cable, X_AVM-DE_LTE, X_AVM-DE_UMTS), `NewPhysicalLinkStatus`, the
     * line speeds and `NewX_AVM-DE_Provider`.
     */
    public getWANLink(callback: (err: TR064Error | null, result: ActionResult) => void): void {
        const getLink =
            this.wanCommon?.actions?.GetCommonLinkProperties ?? this.igdWanCommon?.actions?.GetCommonLinkProperties;
        if (!getLink) {
            callback(new Error('no WANCommonInterfaceConfig'), {});
            return;
        }
        getLink((err, link) => {
            const getProvider = this.wanCommon?.actions?.['X_AVM-DE_GetActiveProvider'];
            if (err || !link || !getProvider) {
                callback(err, link);
                return;
            }
            getProvider((_err, provider) => callback(null, { ...link, ...(provider || {}) }));
        });
    }

    /**
     * Bytes over the internet connection and the current rates in bytes per second (issue #432).
     * `GetAddonInfos` of the IGD has 64 bit counters; the counters of `GetTotalBytesSent` and
     * `GetTotalBytesReceived` are 32 bit and overflow after 4 GiB, they are only the fallback.
     * The result is `{ sent, received, sendRate, receiveRate }`.
     */
    public getWANTraffic(callback: (err: TR064Error | null, result: ActionResult) => void): void {
        const addonInfos = this.igdWanCommon?.actions?.GetAddonInfos;
        if (addonInfos) {
            addonInfos((err, res) => {
                if (err || !res) {
                    callback(err, res);
                    return;
                }
                callback(null, {
                    sent: res.NewX_AVM_DE_TotalBytesSent64 ?? res.NewTotalBytesSent,
                    received: res.NewX_AVM_DE_TotalBytesReceived64 ?? res.NewTotalBytesReceived,
                    sendRate: res.NewByteSendRate,
                    receiveRate: res.NewByteReceiveRate,
                });
            });
            return;
        }

        const getSent = this.wanCommon?.actions?.GetTotalBytesSent;
        const getReceived = this.wanCommon?.actions?.GetTotalBytesReceived;
        if (!getSent || !getReceived) {
            callback(new Error('no traffic counters'), {});
            return;
        }
        getSent((err, sent) => {
            if (err || !sent) {
                callback(err, sent);
                return;
            }
            getReceived((err2, received) =>
                callback(err2, { sent: sent.NewTotalBytesSent, received: received?.NewTotalBytesReceived }),
            );
        });
    }

    /**
     * Reads the event log of the box, the newest event first (issue #444).
     *
     * `GetDeviceLog` returns a shortened log without the events with addresses (e.g. the logins to
     * the user interface); the XML list of `X_AVM-DE_GetDeviceLogPath` contains all of them.
     */
    public getDeviceLog(callback: (err: Error | null, events?: DeviceLogEvent[]) => void): void {
        const getPath = this.deviceInfo?.actions?.['X_AVM-DE_GetDeviceLogPath'];
        if (!getPath) {
            callback(new Error('not supported'));
            return;
        }
        getPath((err, res) => {
            const path = res?.NewDeviceLogPath;
            if (err || !path) {
                callback(err || new Error('no path of the event log'));
                return;
            }
            getXml<DeviceLogXml>(this.boxUrl(path), (xmlErr, json) => {
                if (xmlErr) {
                    callback(xmlErr);
                    return;
                }
                const event = typeof json?.devicelog === 'object' ? json.devicelog.event : undefined;
                const events = event ? (Array.isArray(event) ? event : [event]) : [];
                callback(
                    null,
                    events.map(e => ({
                        id: ~~Number(e.id),
                        group: String(e.group ?? ''),
                        date: String(e.date ?? ''),
                        time: String(e.time ?? ''),
                        msg: String(e.msg ?? ''),
                    })),
                );
            });
        });
    }

    /** Reads the JSON list of the mesh topology (issue #383) */
    public getMeshList(callback: (err: Error | null, list?: MeshList) => void): void {
        const getPath = this.hosts?.actions?.['X_AVM-DE_GetMeshListPath'];
        if (!getPath) {
            callback(new Error('not supported'));
            return;
        }
        getPath((err, res) => {
            const path = res?.['NewX_AVM-DE_MeshListPath'];
            if (err || !path) {
                callback(err || new Error('no path of the mesh list'));
                return;
            }
            getJson<MeshList>(this.boxUrl(path), callback);
        });
    }

    /** Whether the firmware of the box offers `X_AVM-DE_SetHostNameByMACAddress` */
    public canSetHostName(): boolean {
        return !!this.hosts?.actions?.['X_AVM-DE_SetHostNameByMACAddress'];
    }

    /**
     * Renames a device in the box, i.e. changes the name which the box shows everywhere.
     *
     * The action was added with FRITZ!OS 7, a box without it answers with `not supported` instead
     * of failing silently. `callback` is called exactly once.
     *
     * @param mac the address of the device, in any notation
     * @param name the new name
     */
    public setHostName(mac: string, name: string, callback: (err: Error | null) => void): void {
        const setName = this.hosts?.actions?.['X_AVM-DE_SetHostNameByMACAddress'];
        if (!setName) {
            callback(new Error('not supported'));
            return;
        }
        this.adapter.log.debug('setHostName');
        this.adapter.log.silly(`setHostName: ${mac} -> ${name}`);

        setName(
            { NewMACAddress: normalizeMac(mac), NewHostName: name },
            this.adapter.callbackTimers.wrap<ActionResult>(10_000, err => {
                if (err) {
                    callback(new Error(typeof err === 'string' ? err : err.message || 'unknown error'));
                    return;
                }
                callback(null);
            }),
        );
    }

    public getWLAN(callback: (err: TR064Error | null, result: ActionResult) => void): void {
        this.safe(this.wlan24, 'getInfo', true)(callback);
    }

    public getWLAN5(callback: (err: TR064Error | null, result: ActionResult) => void): void {
        this.getWLANBand('wlan50', callback);
    }

    public getWLAN52(callback: (err: TR064Error | null, result: ActionResult) => void): void {
        this.getWLANBand('wlan52', callback);
    }

    public getWLAN6(callback: (err: TR064Error | null, result: ActionResult) => void): void {
        this.getWLANBand('wlan60', callback);
    }

    /** Reads a WLAN band which not every box has */
    private getWLANBand(kind: OptionalBand, callback: (err: TR064Error | null, result: ActionResult) => void): void {
        const wlan = this[kind];
        if (!wlan?.getInfo) {
            // the caller must be answered, otherwise it waits for its own timeout
            callback(new Error(`no ${BAND_NAMES[kind]} WLAN configuration`), {});
            return;
        }
        this.safe(wlan, 'getInfo', true)(callback);
    }

    public getWLANGuest(callback: (err: TR064Error | null, result: ActionResult) => void): void {
        this.safe(this.wlanGuest, 'getInfo', true)(callback);
    }

    /**
     * Reads SSID, password and encryption of a WLAN for the QR code of the widgets.
     *
     * `GetSecurityKeys` needs the right "FRITZ!Box settings". `NewBeaconType` is `None` for an open
     * network, `Basic` for WEP and one of the WPA types otherwise (`WPA`, `11i`, `WPAand11i`,
     * `11iandWPA3`, `WPA3`) - the QR code knows only `WPA` for all of them. The password and the
     * SSID must not be logged.
     *
     * @param kind the guest WLAN or one band
     * @param callback `not supported` if the box has no such WLAN (no guest WLAN, no such band)
     */
    public getWlanInfo(kind: WlanKind, callback: (err: TR064Error | null, info?: GuestWlanInfo) => void): void {
        const wlan = this[kind];
        if (!wlan?.getInfo || !wlan.getSecurityKeys) {
            callback(new Error('not supported'));
            return;
        }
        wlan.getInfo((err, info) => {
            if (err || !info) {
                callback(err || new Error('no answer'));
                return;
            }
            wlan.getSecurityKeys!((err, keys) => {
                if (err || !keys) {
                    callback(err || new Error('no answer'));
                    return;
                }
                const beaconType = String(info.NewBeaconType ?? '');
                const password = String(keys.NewKeyPassphrase ?? '');
                let security: WlanSecurity = 'WPA';
                if (beaconType === 'None' || (!password && beaconType !== 'Basic')) {
                    security = 'nopass';
                } else if (beaconType === 'Basic') {
                    security = 'WEP';
                }
                const result: GuestWlanInfo = {
                    enabled: !!~~Number(info.NewEnable),
                    ssid: String(info.NewSSID ?? ''),
                    // WEP has its own keys, `NewKeyPassphrase` is the one of WPA
                    password:
                        security === 'nopass' ? '' : security === 'WEP' ? String(keys.NewWEPKey0 ?? '') : password,
                    security,
                    hidden: false,
                };
                if (!wlan.getBeaconAdvertisement) {
                    callback(null, result);
                    return;
                }
                // optional: a firmware without the action or an error means a visible SSID
                wlan.getBeaconAdvertisement((err, beacon) => {
                    if (!err && beacon?.NewBeaconAdvertisementEnabled !== undefined) {
                        result.hidden = !~~Number(beacon.NewBeaconAdvertisementEnabled);
                    }
                    callback(null, result);
                });
            });
        });
    }
}
