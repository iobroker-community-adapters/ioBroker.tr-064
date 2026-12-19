/**
 * The answer to the message `getHealth` of admin (page "System health", `common.supportedMessages.health`).
 *
 * Only what admin cannot see itself: a box which does not answer is `info.connection` = `false`, admin reports that.
 * A finding is a condition, not an event. `healthFindings()` builds the list from the flags which the adapter keeps
 * anyway and never asks the box: admin waits 10 seconds at most. Users switch kinds of findings off by `check`, so the
 * names must stay the same between versions; the README lists them.
 *
 * The texts name devices and persons by their configured name - never a MAC or IP address, a host name or a password.
 */
import type { HealthFinding } from './types';

/** Failed reads in a row after which call list, mesh list and event log are a finding */
export const HEALTH_FAILURES = 3;

/** Findings of one kind with a subject of their own (persons, devices); more are reported as one with the number */
const MAX_SINGLE = 5;

/** admin takes at most 20 findings */
const MAX_FINDINGS = 20;

const SEVERITY_ORDER: Record<HealthFinding['severity'], number> = { error: 0, warning: 1, info: 2 };

/** A configured person or device which a finding is about */
export interface HealthSubject {
    /** The name in the configuration */
    name: string;
    /** The subject of the finding: the object ID of the channel, or the name if there is none */
    id: string;
}

/** What the adapter knows about the conditions which `healthFindings()` reports */
export interface HealthStatus {
    /** URL of the user interface of the box, for the links */
    boxUrl: string;
    /** Why the adapter does not connect: the password cannot be decrypted, the credential cannot be read or has no password */
    credentials?: 'password' | 'credentialUnreadable' | 'credentialNoPassword';
    /** Name of the credential of the admin (`credentialId`) */
    credentialId?: string;
    /** The box refuses the login */
    loginRejected?: boolean;
    /** The user has no right "FRITZ!Box Settings", and a function which needs it is set up */
    settingsRightMissing?: boolean;
    /** The call monitor is on, the box refuses port 1012 and it was never connected since the start */
    callMonitorPortClosed?: boolean;
    /** The box does not offer its IGD device (UPnP status) */
    upnpStatusOff?: boolean;
    /** No XML host list, and persons with IP addresses or host names, guests or unknown devices are set up */
    hostListMissing?: boolean;
    /** Persons with a host name which the box does not list */
    personsWithUnknownNames?: HealthSubject[];
    /** Devices of the tab "Devices" which are not in the host list of the box */
    unknownDevices?: HealthSubject[];
    /** Failed reads of the call list in a row */
    callListFailures?: number;
    /** Failed reads of the mesh list in a row */
    meshFailures?: number;
    /** Failed reads of the event log in a row */
    deviceLogFailures?: number;
    /** Services whose description the box did not deliver */
    unavailableServices?: string[];
    /** A new FRITZ!OS is available: its version, `''` if the box does not name it */
    firmwareUpdate?: string;
    /** The installed FRITZ!OS, `''` if unknown */
    firmware?: string;
}

/**
 * One finding per subject, or one finding with the number if there are too many: 20 single findings with the same
 * cause say less than one
 */
function perSubject(
    subjects: HealthSubject[] | undefined,
    single: (subject: HealthSubject) => HealthFinding,
    many: (count: number) => HealthFinding,
): HealthFinding[] {
    if (!subjects?.length) {
        return [];
    }
    return subjects.length > MAX_SINGLE ? [many(subjects.length)] : subjects.map(single);
}

/** The findings for `getHealth`, errors first, at most `MAX_FINDINGS` */
export function healthFindings(status: HealthStatus): HealthFinding[] {
    const findings: HealthFinding[] = [];
    // the settings of the instance if there is no link
    const boxLink = status.boxUrl ? { link: status.boxUrl } : {};

    if (status.credentials) {
        const id = status.credentialId || '';
        const message =
            status.credentials === 'password'
                ? {
                      en: 'The stored password cannot be decrypted, the adapter does not connect to the FRITZ!Box. Enter the password in the settings of the instance again.',
                      de: 'Das gespeicherte Passwort kann nicht entschlüsselt werden, der Adapter verbindet sich nicht mit der FRITZ!Box. Das Passwort in den Einstellungen der Instanz neu eingeben.',
                  }
                : status.credentials === 'credentialUnreadable'
                  ? {
                        en: `The credential "${id}" cannot be read, the adapter does not connect to the FRITZ!Box. Select another credential in the tab "Options", or clear the field to use user and password of the instance.`,
                        de: `Die Zugangsdaten „${id}“ können nicht gelesen werden, der Adapter verbindet sich nicht mit der FRITZ!Box. Im Reiter „Optionen“ andere Zugangsdaten wählen oder das Feld leeren, um Benutzer und Passwort der Instanz zu verwenden.`,
                    }
                  : {
                        en: `The credential "${id}" has no password, the adapter does not connect to the FRITZ!Box. Select a credential with login and password in the tab "Options".`,
                        de: `Die Zugangsdaten „${id}“ haben kein Passwort, der Adapter verbindet sich nicht mit der FRITZ!Box. Im Reiter „Optionen“ Zugangsdaten mit Benutzer und Passwort wählen.`,
                    };
        findings.push({
            check: 'credentialsInvalid',
            severity: 'error',
            lens: 'config',
            title: { en: 'Login data that cannot be used', de: 'Anmeldedaten, die nicht verwendet werden können' },
            message,
        });
    } else if (status.loginRejected) {
        const id = status.credentialId;
        findings.push({
            check: 'loginRejected',
            severity: 'error',
            lens: 'running',
            title: { en: 'The FRITZ!Box refuses the login', de: 'Die FRITZ!Box lehnt die Anmeldung ab' },
            message: {
                en: `The FRITZ!Box does not accept user and password ${id ? `of the credential "${id}"` : 'of the instance'}. Check both, and that the user has at least one right in the FRITZ!Box (System > FRITZ!Box Users). After wrong logins the FRITZ!Box blocks further logins for a while.`,
                de: `Die FRITZ!Box akzeptiert Benutzer und Passwort ${id ? `der Zugangsdaten „${id}“` : 'der Instanz'} nicht. Beides prüfen und ob der Benutzer in der FRITZ!Box mindestens ein Recht hat (System > FRITZ!Box-Benutzer). Nach falschen Anmeldungen sperrt die FRITZ!Box weitere Anmeldungen eine Zeit lang.`,
            },
        });
    }

    if (status.settingsRightMissing) {
        findings.push({
            check: 'settingsRightMissing',
            severity: 'error',
            lens: 'config',
            title: { en: 'Missing right "FRITZ!Box Settings"', de: 'Fehlendes Recht „FRITZ!Box Einstellungen“' },
            message: {
                en: 'The FRITZ!Box user of the adapter has no right "FRITZ!Box Settings": devices, persons, WLAN, mesh and event log cannot be read. Enable the right for the user in the FRITZ!Box under System > FRITZ!Box Users.',
                de: 'Der FRITZ!Box-Benutzer des Adapters hat das Recht „FRITZ!Box Einstellungen“ nicht: Geräte, Personen, WLAN, Mesh und Ereignisse können nicht gelesen werden. Das Recht in der FRITZ!Box unter System > FRITZ!Box-Benutzer für den Benutzer aktivieren.',
            },
            ...boxLink,
        });
    }

    if (status.callMonitorPortClosed) {
        findings.push({
            check: 'callMonitorPortClosed',
            severity: 'error',
            lens: 'config',
            title: {
                en: 'Call monitor not enabled in the FRITZ!Box',
                de: 'Anrufmonitor in der FRITZ!Box nicht aktiviert',
            },
            message: {
                en: 'The FRITZ!Box refuses connections to port 1012, so no calls are reported. Dial #96*5* on a telephone connected to the FRITZ!Box, or switch the call monitor off in the settings of the instance.',
                de: 'Die FRITZ!Box lehnt Verbindungen auf Port 1012 ab, deshalb werden keine Anrufe gemeldet. An einem Telefon an der FRITZ!Box #96*5* wählen oder den Anrufmonitor in den Einstellungen der Instanz ausschalten.',
            },
        });
    }

    if (status.hostListMissing) {
        findings.push({
            check: 'hostListMissing',
            severity: 'warning',
            lens: 'config',
            title: { en: 'Host list of the FRITZ!Box not available', de: 'Geräteliste der FRITZ!Box nicht verfügbar' },
            message: {
                en: 'The FRITZ!Box does not deliver its host list: persons are detected only by their MAC addresses, not by IP addresses or host names, and guests and unknown devices are not detected. Update FRITZ!OS, or use MAC addresses in the tab "Persons".',
                de: 'Die FRITZ!Box liefert ihre Geräteliste nicht: Personen werden nur an ihren MAC-Adressen erkannt, nicht an IP-Adressen oder Hostnamen, Gäste und unbekannte Geräte gar nicht. FRITZ!OS aktualisieren oder im Reiter „Personen“ MAC-Adressen verwenden.',
            },
        });
    }

    const personTitle = {
        en: 'Persons with host names that the FRITZ!Box does not know',
        de: 'Personen mit Hostnamen, die die FRITZ!Box nicht kennt',
    };
    findings.push(
        ...perSubject(
            status.personsWithUnknownNames,
            person => ({
                check: 'personHostNameUnknown',
                severity: 'warning',
                lens: 'config',
                subject: person.id,
                title: personTitle,
                message: {
                    en: `Person "${person.name}": the FRITZ!Box has no device with one of the host names of this person. Check the spelling in the tab "Persons"; perhaps the device was renamed in the FRITZ!Box.`,
                    de: `Person „${person.name}“: Die FRITZ!Box hat kein Gerät mit einem der Hostnamen dieser Person. Die Schreibweise im Reiter „Personen“ prüfen; vielleicht wurde das Gerät in der FRITZ!Box umbenannt.`,
                },
            }),
            count => ({
                check: 'personHostNameUnknown',
                severity: 'warning',
                lens: 'config',
                title: personTitle,
                message: {
                    en: `${count} persons have host names that the FRITZ!Box does not know. Check the spelling in the tab "Persons".`,
                    de: `${count} Personen haben Hostnamen, die die FRITZ!Box nicht kennt. Die Schreibweise im Reiter „Personen“ prüfen.`,
                },
            }),
        ),
    );

    const deviceTitle = { en: 'Devices that the FRITZ!Box does not know', de: 'Geräte, die die FRITZ!Box nicht kennt' };
    findings.push(
        ...perSubject(
            status.unknownDevices,
            device => ({
                check: 'deviceUnknown',
                severity: 'warning',
                lens: 'config',
                subject: device.id,
                title: deviceTitle,
                message: {
                    en: `"${device.name}" is not in the host list of the FRITZ!Box. Check its MAC address in the tab "Devices", or remove the device there.`,
                    de: `„${device.name}“ steht nicht in der Geräteliste der FRITZ!Box. Die MAC-Adresse im Reiter „Geräte“ prüfen oder das Gerät dort entfernen.`,
                },
            }),
            count => ({
                check: 'deviceUnknown',
                severity: 'warning',
                lens: 'config',
                title: deviceTitle,
                message: {
                    en: `${count} devices of the tab "Devices" are not in the host list of the FRITZ!Box. Check their MAC addresses.`,
                    de: `${count} Geräte im Reiter „Geräte“ stehen nicht in der Geräteliste der FRITZ!Box. Ihre MAC-Adressen prüfen.`,
                },
            }),
        ),
    );

    if ((status.callListFailures ?? 0) >= HEALTH_FAILURES) {
        const n = status.callListFailures;
        findings.push({
            check: 'callListUnreadable',
            severity: 'warning',
            lens: 'running',
            title: { en: 'Call list cannot be read', de: 'Anrufliste kann nicht gelesen werden' },
            message: {
                en: `The FRITZ!Box did not deliver the call list ${n} times in a row, the call lists are not up to date. Check the rights of the FRITZ!Box user for the call list.`,
                de: `Die FRITZ!Box hat die Anrufliste ${n} Mal in Folge nicht geliefert, die Anruflisten sind nicht aktuell. Die Rechte des FRITZ!Box-Benutzers für die Anrufliste prüfen.`,
            },
        });
    }

    if ((status.meshFailures ?? 0) >= HEALTH_FAILURES) {
        const n = status.meshFailures;
        findings.push({
            check: 'meshUnreadable',
            severity: 'warning',
            lens: 'running',
            title: { en: 'Mesh topology cannot be read', de: 'Mesh-Topologie kann nicht gelesen werden' },
            message: {
                en: `The FRITZ!Box did not deliver its mesh list ${n} times in a row, the access points of the devices are not up to date. Switch the mesh off in the settings of the instance if it is not needed.`,
                de: `Die FRITZ!Box hat ihre Mesh-Liste ${n} Mal in Folge nicht geliefert, die Zugangspunkte der Geräte sind nicht aktuell. Das Mesh in den Einstellungen der Instanz ausschalten, wenn es nicht gebraucht wird.`,
            },
        });
    }

    if ((status.deviceLogFailures ?? 0) >= HEALTH_FAILURES) {
        const n = status.deviceLogFailures;
        findings.push({
            check: 'deviceLogUnreadable',
            severity: 'warning',
            lens: 'running',
            title: { en: 'Event log cannot be read', de: 'Ereignisse können nicht gelesen werden' },
            message: {
                en: `The FRITZ!Box did not deliver its event log ${n} times in a row, deviceLog is not up to date. Switch the event log off in the settings of the instance if the FRITZ!Box does not offer it.`,
                de: `Die FRITZ!Box hat ihre Ereignisse ${n} Mal in Folge nicht geliefert, deviceLog ist nicht aktuell. Die Ereignisse in den Einstellungen der Instanz ausschalten, wenn die FRITZ!Box sie nicht anbietet.`,
            },
        });
    }

    if (status.upnpStatusOff) {
        findings.push({
            check: 'upnpStatusOff',
            severity: 'info',
            lens: 'config',
            title: { en: 'External IP address not available', de: 'Externe IP-Adresse nicht verfügbar' },
            message: {
                en: 'The FRITZ!Box does not offer its status over UPnP: the external IP addresses, the WAN traffic and the new internet connection are not available. If this FRITZ!Box is the internet router, enable "Transmit status information over UPnP" under Home Network > Network > Network Settings.',
                de: 'Die FRITZ!Box bietet ihren Status nicht über UPnP an: externe IP-Adressen, WAN-Verkehr und die neue Internetverbindung sind nicht verfügbar. Ist diese FRITZ!Box der Internet-Router, unter Heimnetz > Netzwerk > Netzwerkeinstellungen „Statusinformationen über UPnP übertragen“ aktivieren.',
            },
            ...boxLink,
        });
    }

    if (status.firmwareUpdate !== undefined) {
        const version = status.firmwareUpdate;
        const installed = status.firmware ? ` (installed: ${status.firmware})` : '';
        const installiert = status.firmware ? ` (installiert: ${status.firmware})` : '';
        findings.push({
            check: 'firmwareUpdate',
            severity: 'info',
            lens: 'devices',
            title: { en: 'FRITZ!OS update available', de: 'FRITZ!OS-Update verfügbar' },
            message: {
                en: `${version ? `FRITZ!OS ${version}` : 'A new FRITZ!OS'} is available for the FRITZ!Box${installed}. Install it in the FRITZ!Box under System > Update.`,
                de: `Für die FRITZ!Box ist ${version ? `FRITZ!OS ${version}` : 'ein neues FRITZ!OS'} verfügbar${installiert}. In der FRITZ!Box unter System > Update installieren.`,
            },
            ...boxLink,
        });
    }

    if (status.unavailableServices?.length) {
        const services = status.unavailableServices.join(', ');
        findings.push({
            check: 'servicesUnavailable',
            severity: 'info',
            lens: 'devices',
            title: {
                en: 'Services that the FRITZ!Box does not describe',
                de: 'Dienste, die die FRITZ!Box nicht beschreibt',
            },
            message: {
                en: `The FRITZ!Box did not deliver the description of ${services}, their functions are not available. An update of FRITZ!OS usually helps.`,
                de: `Die FRITZ!Box hat die Beschreibung von ${services} nicht geliefert, deren Funktionen sind nicht verfügbar. Meist hilft ein Update von FRITZ!OS.`,
            },
            ...boxLink,
        });
    }

    return findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]).slice(0, MAX_FINDINGS);
}
