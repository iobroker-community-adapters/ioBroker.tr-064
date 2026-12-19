'use strict';

// the unit tests run against the TypeScript sources
require('tsx/cjs');

const assert = require('node:assert');
const { HEALTH_FAILURES, healthFindings } = require('../src/lib/health');

const BOX = 'http://fritz.box';

/** Every condition which `healthFindings()` knows, with one person and one device */
const EVERYTHING = {
    boxUrl: BOX,
    loginRejected: true,
    settingsRightMissing: true,
    callMonitorPortClosed: true,
    upnpStatusOff: true,
    hostListMissing: true,
    personsWithUnknownNames: [{ name: 'Anna', id: 'tr-064.0.presence.persons.Anna' }],
    unknownDevices: [{ name: 'Tablet', id: 'Tablet' }],
    callListFailures: HEALTH_FAILURES,
    meshFailures: HEALTH_FAILURES,
    deviceLogFailures: HEALTH_FAILURES,
    unavailableServices: ['X_AVM-DE_Speedtest:1'],
    firmwareUpdate: '8.20',
    firmware: '8.03',
};

const checks = findings => findings.map(finding => finding.check);

describe('health', () => {
    it('reports nothing when all is well', () => {
        assert.deepStrictEqual(healthFindings({ boxUrl: BOX }), []);
        assert.deepStrictEqual(
            healthFindings({
                boxUrl: BOX,
                personsWithUnknownNames: [],
                unknownDevices: [],
                callListFailures: HEALTH_FAILURES - 1,
                meshFailures: 0,
                unavailableServices: [],
            }),
            [],
        );
    });

    it('gives every finding a valid check, severity, lens and texts in English and German', () => {
        const findings = healthFindings(EVERYTHING);
        assert.strictEqual(findings.length, 12);
        for (const finding of findings) {
            assert.match(finding.check, /^[A-Za-z0-9_-]+$/);
            assert.ok(['error', 'warning', 'info'].includes(finding.severity), finding.check);
            assert.ok(
                ['running', 'config', 'devices', 'security', 'recovery', 'tidy'].includes(finding.lens),
                finding.check,
            );
            for (const text of [finding.title, finding.message]) {
                assert.ok(text.en && text.de, finding.check);
                assert.ok(!text.en.includes('undefined') && !text.de.includes('undefined'), finding.check);
            }
            if ('link' in finding) {
                assert.strictEqual(finding.link, BOX, finding.check);
            }
        }
    });

    it('sorts the errors first', () => {
        const order = { error: 0, warning: 1, info: 2 };
        const severities = healthFindings(EVERYTHING).map(finding => order[finding.severity]);
        assert.deepStrictEqual(
            severities,
            [...severities].sort((a, b) => a - b),
        );
    });

    it('reports a login data problem instead of the refused login', () => {
        for (const credentials of ['password', 'credentialUnreadable', 'credentialNoPassword']) {
            const findings = healthFindings({ boxUrl: BOX, credentials, credentialId: 'fritz', loginRejected: true });
            assert.deepStrictEqual(checks(findings), ['credentialsInvalid'], credentials);
            assert.strictEqual(findings[0].severity, 'error');
            assert.ok(!('link' in findings[0]), 'the settings of the instance');
        }
        assert.match(
            healthFindings({ boxUrl: BOX, credentials: 'credentialUnreadable', credentialId: 'fritz' })[0].message.en,
            /"fritz"/,
        );
    });

    it('names the credential of a refused login', () => {
        assert.match(
            healthFindings({ boxUrl: BOX, loginRejected: true, credentialId: 'fritz' })[0].message.en,
            /credential "fritz"/,
        );
        assert.match(healthFindings({ boxUrl: BOX, loginRejected: true })[0].message.en, /of the instance/);
    });

    it('reports a few persons and devices one by one, many as one finding with the number', () => {
        const few = Array.from({ length: 5 }, (_, i) => ({ name: `Person ${i}`, id: `p${i}` }));
        const single = healthFindings({ boxUrl: BOX, personsWithUnknownNames: few, unknownDevices: few });
        assert.strictEqual(single.length, 10);
        assert.deepStrictEqual(
            single.filter(finding => finding.check === 'deviceUnknown').map(finding => finding.subject),
            ['p0', 'p1', 'p2', 'p3', 'p4'],
        );

        const many = Array.from({ length: 6 }, (_, i) => ({ name: `Device ${i}`, id: `d${i}` }));
        const findings = healthFindings({ boxUrl: BOX, unknownDevices: many });
        assert.strictEqual(findings.length, 1);
        assert.ok(!('subject' in findings[0]));
        assert.match(findings[0].message.en, /^6 devices/);
    });

    it('reports the failed reads only from the third one in a row', () => {
        for (const key of ['callListFailures', 'meshFailures', 'deviceLogFailures']) {
            assert.strictEqual(healthFindings({ boxUrl: BOX, [key]: HEALTH_FAILURES - 1 }).length, 0, key);
            assert.strictEqual(healthFindings({ boxUrl: BOX, [key]: HEALTH_FAILURES }).length, 1, key);
        }
    });

    it('reports a new FRITZ!OS with and without version', () => {
        assert.match(
            healthFindings({ boxUrl: BOX, firmwareUpdate: '8.20', firmware: '8.03' })[0].message.en,
            /FRITZ!OS 8\.20 is available for the FRITZ!Box \(installed: 8\.03\)/,
        );
        assert.match(healthFindings({ boxUrl: BOX, firmwareUpdate: '' })[0].message.de, /ein neues FRITZ!OS verfügbar\./);
    });

    it('leaves the link out without the address of the box', () => {
        for (const finding of healthFindings({ ...EVERYTHING, boxUrl: '' })) {
            assert.ok(!('link' in finding), finding.check);
        }
    });

    it('answers at most 20 findings', () => {
        const persons = Array.from({ length: 5 }, (_, i) => ({ name: `Person ${i}`, id: `p${i}` }));
        const devices = Array.from({ length: 5 }, (_, i) => ({ name: `Device ${i}`, id: `d${i}` }));
        const findings = healthFindings({ ...EVERYTHING, personsWithUnknownNames: persons, unknownDevices: devices });
        assert.strictEqual(findings.length, 20);
        assert.strictEqual(findings[0].severity, 'error');
    });
});
