/**
 * Minimal typings for the untyped CommonJS package `tr-O64` (a fork of `tr-064`).
 *
 * Only the parts that this adapter uses are declared. The library builds its API at runtime
 * from the SCPD description of the Fritz!Box, so `services`, `actions` and `stateVariables`
 * are plain records whose content depends on the box and its firmware.
 */
declare module 'tr-O64' {
    /** Error as it is passed to the callbacks of the library */
    export interface TR064Error extends Error {
        /** HTTP status of the SOAP request, e.g. 500 if the box does not know the device */
        code?: number | string;
    }

    /** Arguments of a SOAP action - the library sends every value as a string */
    export type ActionArguments = Record<string, string | number | boolean>;

    /** Result of a SOAP action - the "out" arguments of the action */
    export type ActionResult = Record<string, string>;

    /** Callback of a SOAP action */
    export type ActionCallback = (err: TR064Error | null, result: ActionResult) => void;

    /** One SOAP action of a service. The arguments may be omitted if the action has no input */
    export interface Action {
        (vars: ActionArguments, callback: ActionCallback): void;
        (callback: ActionCallback): void;
    }

    export interface Service {
        meta: {
            serviceType: string;
            serviceId: string;
            controlURL: string;
            eventSubURL: string;
            SCPDURL: string;
            /** Set by the adapter: the box did not deliver the description, the service has no actions */
            unavailable?: boolean;
        };
        actions: Record<string, Action>;
        stateVariables: Record<string, unknown>;
    }

    export interface Device {
        meta: Record<string, unknown>;
        services: Record<string, Service>;
        login(user: string, password: string): void;
        logout(): void;
        startTransaction(callback: (err: TR064Error | null, device: Device) => void): void;
        stopTransaction(callback: (err: TR064Error | null, device: Device) => void): void;
        startEncryptedCommunication(callback: (err: TR064Error | null, device: Device) => void): void;
        stopEncryptedCommunication(): void;
    }

    export type DeviceCallback = (err: TR064Error | null, device: Device) => void;

    export class TR064 {
        /** Reads `/tr64desc.xml` and creates the device with all its services */
        initTR064Device(host: string, port: number, callback: DeviceCallback): void;
        /** Reads `/igddesc.xml` (internet gateway device) */
        initIGDDevice(host: string, port: number, callback: DeviceCallback): void;
        /** Reads `/pmr/PersonalMessageReceiver.xml` */
        initPMRDevice(host: string, port: number, callback: DeviceCallback): void;
        startEventServer(port: number): void;
        stopEventServer(): void;
    }
}

/**
 * The device class of `tr-O64` - only needed to guard the reading of the service descriptions and to
 * isolate the authentication state of the requests
 */
declare module 'tr-O64/lib/Device' {
    import type { Service } from 'tr-O64';

    /** One service as it is listed in `tr64desc.xml` */
    export interface ServiceInfo {
        serviceType: string;
        serviceId: string;
        controlURL: string;
        eventSubURL: string;
        SCPDURL: string;
    }

    /** Authentication state of a device, shared by all its requests */
    export interface DeviceAuth {
        /** User name, not set without a login (e.g. the IGD device) */
        uid?: string | null;
        pwd?: string | null;
        /** Last nonce of the box */
        sn?: string | null;
        realm?: string | null;
        /** Digest of user, password, realm and nonce */
        auth?: string | null;
        /** Number of challenges since the last accepted request */
        chCount: number;
    }

    export class Device {
        _auth: DeviceAuth;
        /** Reads the description (SCPD) of one service. `callback` is only called if it could be read */
        _addService(serviceData: ServiceInfo, callback: (err: Error | null, service: Service) => void): void;
        _calcAuthDigest(uid: string, pwd: string, realm: string, sn: string): string;
    }
}

/** The service class of `tr-O64` - only needed to isolate the authentication state of the requests */
declare module 'tr-O64/lib/Service' {
    import type { ActionArguments, ActionCallback } from 'tr-O64';
    import type { Device } from 'tr-O64/lib/Device';

    export class Service {
        /** Sends one SOAP request. After a challenge of the box it calls itself again with the same arguments */
        _sendSOAPActionRequest(
            device: Device,
            url: string,
            serviceType: string,
            action: string,
            inArguments: string[],
            outArguments: string[],
            vars: ActionArguments,
            callback: ActionCallback,
        ): void;
    }
}
