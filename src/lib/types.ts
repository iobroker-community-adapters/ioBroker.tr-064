/**
 * Shapes of the data which the Fritz!Box delivers.
 *
 * The box answers SOAP calls with flat string records ("out" arguments, all prefixed with `New`)
 * and delivers call list, phone book and deflections as XML which is converted to JSON by
 * `xml2js` (`explicitArray: false`, `normalizeTags: true`) - therefore every value is a string
 * and every list may be a single object instead of an array.
 */

/** One device of the Fritz!Box home network (`GetGenericHostEntry`/`GetSpecificHostEntry`) */
export interface HostEntry {
    NewHostName: string;
    NewIPAddress: string;
    NewMACAddress: string;
    /** `'0'` or `'1'`, the adapter converts it with `~~` */
    NewActive: string | number;
    NewInterfaceType?: string;
    NewAddressSource?: string;
    NewLeaseTimeRemaining?: string;
    [key: string]: unknown;
}

/** Host list of `X_AVM-DE_GetHostListPath` converted to JSON (tags in lower case) */
export interface HostListXml {
    list?: {
        item?: HostListItem | HostListItem[];
    };
}

export interface HostListItem {
    ipaddress?: string;
    macaddress?: string;
    /** `1` if the device is active */
    active?: string;
    hostname?: string;
    interfacetype?: string;
    /** `1` for a device of the guest network */
    'x_avm-de_guest'?: string;
    [key: string]: unknown;
}

/** Device as it is delivered to the admin by the `discovery` message */
export interface DiscoveredDevice {
    name: string;
    ip: string;
    mac: string;
    active: boolean;
}

/** One device of the configuration (tab "Devices") */
export interface DeviceConfigEntry {
    name: string;
    ip: string;
    /** One MAC address, or several separated by comma or semicolon */
    mac: string;
    /**
     * Name of the channel below `devices`, if the objects are named after the configuration
     * (`useConfiguredNames`). Set by the adapter, it differs from `name` for a duplicate name.
     */
    channelName?: string;
    /**
     * Last host entry which the box delivered for this device. It is reused when the box
     * answers with error 500 because the device is not in the host list any more.
     */
    lastResult?: HostEntry;
    /** Set when the "unknown device" hint was logged, so that it is logged only once */
    notFoundLogged?: boolean;
}

/** One person of the configuration (tab "Persons") */
export interface PersonConfigEntry {
    /** `false` switches the person off without deleting the row; missing means on */
    enabled?: boolean;
    name: string;
    /** Group of the person, e.g. `Family` - optional */
    group?: string;
    /**
     * MAC and/or IP addresses of the devices of the person, separated by comma or semicolon. An IP
     * address only works with a fixed address in the box and with the XML host list
     */
    addresses: string;
    comment?: string;
}

/** One coming or going of a person, `history` of a person (newest first) */
export interface PresenceEvent {
    /** time stamp in ms */
    ts: number;
    present: boolean;
}

/** One person in `presence.json` and in the answer of the message `presence` */
export interface PresencePersonInfo {
    name: string;
    /** full ID of the channel, e.g. `tr-064.0.presence.persons.Anna` */
    id: string;
    group: string;
    /** `null` while the presence was never determined */
    present: boolean | null;
    /** last time the person came, ms, 0 = unknown */
    lastArrival: number;
    /** last time the person left, ms, 0 = unknown */
    lastDeparture: number;
}

/** A device of the guest WLAN or a device which is not configured, in `presence.guests/unknown.json` */
export interface PresenceHostInfo {
    name: string;
    ip: string;
    mac: string;
    /** `802.11`, `Ethernet`, ... */
    interface: string;
}

/** Answer of the message `presence` */
export interface PresenceResponse {
    persons: PresencePersonInfo[];
    groups: string[];
}

/** Configuration of one call list (all, inbound, missed, outbound) */
export interface CallListTypeConfig {
    generateJson?: boolean;
    generateHtml?: boolean;
    /** Spelling of adapter versions before 4.x - `normalizeConfig()` converts it */
    generateJSON?: boolean;
    /** Spelling of adapter versions before 4.x - `normalizeConfig()` converts it */
    generateHTML?: boolean;
    maxEntries: number;
}

/** `native.calllists` of the configuration */
export interface CallListsConfig {
    all: CallListTypeConfig;
    inbound: CallListTypeConfig;
    missed: CallListTypeConfig;
    outbound: CallListTypeConfig;
    /** Set by `normalizeConfig()`: true if at least one list is generated */
    use?: boolean;
}

/** Name of one call list */
export type CallListName = 'all' | 'inbound' | 'missed' | 'outbound';

/** One entry of the call list XML (`root.call`) */
export interface CallEntry {
    id: number;
    /** 1 = inbound, 2 = missed, 3 = outbound, 9/10/11 = still running */
    type: number | string;
    caller?: string;
    called?: string;
    callednumber?: string;
    name?: string;
    numbertype?: string;
    device?: string;
    port?: string;
    date?: string;
    duration?: string;
    count?: string;
    path?: string;
    /** Added by the adapter: `>`, `x` or `<` */
    sym?: string;
    /** Added by the adapter: the external number of this call */
    external?: string;
    [key: string]: unknown;
}

/** Call list XML converted to JSON */
export interface CallListXml {
    root?: {
        timestamp?: string;
        call?: CallEntry | CallEntry[];
    };
}

/** One event of the event log of the box (`X_AVM-DE_GetDeviceLogPath`, issue #444) */
export interface DeviceLogEvent {
    id: number;
    /** `sys`, `net`, `fon`, `wlan` or `usb` */
    group: string;
    /** `dd.mm.yy` */
    date: string;
    /** `hh:mm:ss` */
    time: string;
    msg: string;
}

/** Event log of the box converted to JSON */
export interface DeviceLogXml {
    devicelog?: {
        event?: DeviceLogEvent | DeviceLogEvent[];
    };
}

/** Phone book which is searched first for the calls of one own number (issue #226) */
export interface PhonebookByNumberConfig {
    /** Own number, compared by its last digits */
    number: string;
    /** Name of the phone book in the box, or its index */
    phonebook: string;
}

/** Node of the mesh topology as the admin component gets it (issue #383) */
export interface MeshNodeInfo {
    uid: string;
    name: string;
    mac: string;
    ip?: string;
    model?: string;
    role: 'master' | 'slave' | 'switch' | 'client';
    /** Name in the tab "Devices", if this is a configured device */
    configured?: string;
    /**
     * Manufacturer: `device_manufacturer` of the box, which knows it from LLDP or DHCP, otherwise
     * the owner of the first bytes of the MAC address (`src/lib/oui.ts`)
     */
    vendor?: string;
    /** A randomized (locally administered) MAC address, which belongs to no manufacturer */
    randomMac?: boolean;
    /** WLAN: how the box rates the signal of the uplink of this device (`client_position`) */
    position?: 'too_close' | 'too_far' | 'ok';
    /**
     * Kind of the device as the box knows it: `COMPUTER`, `SMARTPHONE`, `CAMERA`, `LAMP`, ... The
     * class the user has set in the box (`device_class_user`) wins over the estimated one.
     */
    deviceClass?: string;
}

/** Connection between two nodes of the mesh topology */
export interface MeshLinkInfo {
    /** The access point or upstream side */
    from: string;
    to: string;
    /** `WLAN`, `LAN`, ... */
    type: string;
    /** `CONNECTED` or `DISCONNECTED` */
    state: string;
    /** Name of the interface on the `from` side, e.g. `AP:5G:0`, `LAN:1` */
    interface: string;
    band?: '2.4' | '5' | '6';
    /**
     * Data rates in kbit/s, seen from the device (`to`): `down` is `from` -> `to`. The box reports
     * them as `rx`/`tx` of its node 1, which is not always the access point - they are turned with
     * the link in `buildMeshTopology()`.
     */
    curDown?: number;
    curUp?: number;
    maxDown?: number;
    maxUp?: number;
    /** WLAN: signal strength in dBm, measured at the access point (`from`) and at the device (`to`) */
    rcpiFrom?: number;
    rcpiTo?: number;
    /** WLAN: signal to noise in dB, measured at the same two sides */
    rsniFrom?: number;
    rsniTo?: number;
    /** `last_connected` of the box as a UNIX time stamp in milliseconds */
    lastConnected?: number;
}

/** Answer of the message `mesh` */
export interface MeshResponse {
    /** `not connected`, `not supported` or another error text */
    error?: string;
    ts?: number;
    nodes: MeshNodeInfo[];
    links: MeshLinkInfo[];
    /** The box offers `X_AVM-DE_SetHostNameByMACAddress`, i.e. a device can be renamed */
    canRename?: boolean;
}

/** Answer of the message `setHostName`: empty if the device was renamed */
export interface RenameResponse {
    /** `not connected`, `not supported` or the error text of the box */
    error?: string;
}

/** Encryption of a WLAN as the `T:` of a `WIFI:` QR code: WPA/WPA2/WPA3, WEP or an open network */
export type WlanSecurity = 'WPA' | 'WEP' | 'nopass';

/** `wlan` of the message `guestWlan`: the guest WLAN (default) or one band of the own WLAN */
export type WlanQrKind = 'guest' | 'wlan24' | 'wlan50' | 'wlan52' | 'wlan60';

/** Access data of a WLAN for the QR code */
export interface GuestWlanInfo {
    /** The WLAN is switched on */
    enabled: boolean;
    ssid: string;
    /** Empty for an open network */
    password: string;
    security: WlanSecurity;
    /** The box does not send the SSID */
    hidden: boolean;
}

/**
 * Answer of the message `guestWlan` (`{ wlan?: WlanQrKind }`) - the access data for the QR code of the widgets. Only an
 * answer to a request: the password is never written into a state and never logged.
 */
export interface GuestWlanResponse extends Partial<GuestWlanInfo> {
    /** `not connected`, `not supported` or the error text of the box */
    error?: string;
}

/** One answering machine of `X_AVM-DE_TAM:GetList` */
export interface TamListItem {
    index: string;
    /** `1` if the answering machine is shown in the web interface */
    display: string;
    enable: string;
    name: string;
}

/** `NewTAMList` of `X_AVM-DE_TAM:GetList` converted to JSON */
export interface TamListXml {
    list?: {
        item?: TamListItem | TamListItem[];
    };
}

/** One message of the message list of an answering machine */
export interface TamMessage {
    index: string;
    tam: string;
    number: string;
    name: string;
    date: string;
    /** `1` if the message has not been listened to yet - contrary to the AVM documentation */
    new: string;
}

/** Message list of `X_AVM-DE_TAM:GetMessageList` converted to JSON - `root` is `''` without messages */
export interface TamMessageListXml {
    root?: {
        message?: TamMessage | TamMessage[];
    };
}

/** One entry of the phone book */
export interface PhonebookEntry {
    name: string;
    normalizedName: string;
    number: string;
    id: string;
    phonebookId: string;
    imageurl?: string;
}

/** Phone book XML converted to JSON */
export interface PhonebookXml {
    phonebooks?: {
        /** A single phone book is not an array, and neither is a single contact in it */
        phonebook?: PhonebookXmlBook | PhonebookXmlBook[];
    };
}

export interface PhonebookXmlBook {
    contact?: PhonebookContact | PhonebookContact[];
}

export interface PhonebookContact {
    uniqueid: string;
    person: {
        realname: string;
        imageurl?: string;
    };
    telephony: {
        number: string | string[];
    };
}

/** One call forwarding (`GetDeflections`) */
export interface DeflectionEntry {
    deflectionid: string;
    type: string;
    number: string;
    deflectiontonumber: string;
    /** `'0'` or `'1'` */
    enable: string;
    [key: string]: unknown;
}

/** One VoIP account (`X_AVM-DE_GetVoIPAccount`) */
export interface VoIPAccount {
    NewVoIPNumber?: string;
    /** Added by the adapter from the list of numbers */
    name?: string;
    [key: string]: unknown;
}

/** One number of `X_AVM-DE_GetNumbers` */
export interface VoIPNumber {
    number: string;
    name: string;
    [key: string]: unknown;
}

/** Data of a call which the call monitor reports */
export interface CallMonitorMessage {
    id: number;
    timestamp: string;
    caller?: string;
    callee?: string;
    extension?: number;
    duration?: number;
    /** `missed`, `disconnect` or `unreached`, set when the call is finished */
    type?: string;
    /** Internal: name of the state channel this call was written to last */
    _type?: string;
    /** Internal: `inbound` or `outbound` */
    _direction?: string;
    /** Name of the telephone of `extension`, learned from the call lists */
    device?: string;
    callerName?: string;
    calleeName?: string;
    imageurlcaller?: string;
    imageurlcallee?: string;
    [key: string]: unknown;
}

/** Area of the system health of admin that a finding counts in (`ioBroker.HealthLens` of js-controller) */
export type HealthLens = 'running' | 'config' | 'devices' | 'security' | 'recovery' | 'tidy';

/** Text in several languages, `en` at least */
export type HealthText = { en: string } & Partial<Record<ioBroker.Languages, string>>;

/**
 * One finding of the answer to `getHealth` (`ioBroker.HealthFinding` of js-controller, which
 * `@iobroker/types` 8.0 does not have yet): a condition, not an event. It is reported as long as
 * it is true and disappears when the adapter no longer reports it.
 */
export interface HealthFinding {
    /** The kind of finding: letters, digits, `_` and `-`. Users switch kinds off by it - keep it stable */
    check: string;
    severity: 'error' | 'warning' | 'info';
    /** `config` if not set */
    lens?: HealthLens;
    /** What it is about; the instance if not set. Two findings of one kind need different subjects */
    subject?: string;
    title: HealthText;
    message: HealthText;
    /** A route inside admin (`#...`) or a URL; the settings of the instance if not set */
    link?: string;
}
