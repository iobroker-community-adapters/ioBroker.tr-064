'use strict';

// the unit tests run against the TypeScript sources
require('tsx/cjs');

const assert = require('node:assert');
const { convertDeviceObjects } = require('../src/lib/deviceObjects');

const PREFIX = 'tr-064.0.devices.';
const PHONE = `${PREFIX}Phone`;
const MAC = 'AA:BB:CC:DD:EE:FF';
const ACL = { object: 1636, owner: 'system.user.admin', ownerGroup: 'system.group.administrator', state: 1636 };

const state = (id, common = {}, native = {}) => ({
    _id: id,
    type: 'state',
    common: { name: id, type: 'boolean', role: 'state', read: true, write: false, ...common },
    native,
});

/** The objects of one device (and of the JSON list), the device itself is a state */
const asStates = (common = {}) => ({
    [PHONE]: {
        ...state(PHONE, { name: 'Phone (192.168.178.20)', role: 'channel', ...common }, { mac: MAC }),
        acl: ACL,
    },
    [`${PHONE}.active`]: state(`${PHONE}.active`),
    [`${PREFIX}jsonDeviceList`]: state(`${PREFIX}jsonDeviceList`, { type: 'json' }),
});

/** The same objects, the device itself is a channel */
const asChannels = () => ({
    ...asStates(),
    [PHONE]: {
        _id: PHONE,
        type: 'channel',
        common: { name: 'Phone (192.168.178.20)', role: 'channel', icon: 'phone.svg' },
        native: { mac: MAC },
        acl: ACL,
    },
});

describe('deviceObjects', () => {
    it('converts a state into a channel and keeps name, icon, native and acl', () => {
        const objects = asStates({ def: false, icon: 'phone.svg', color: '#ff0000', desc: 'Phone of Anna' });
        assert.deepStrictEqual(convertDeviceObjects(objects, PREFIX, true), {
            [PHONE]: {
                type: 'channel',
                common: {
                    name: 'Phone (192.168.178.20)',
                    role: 'channel',
                    icon: 'phone.svg',
                    color: '#ff0000',
                    desc: 'Phone of Anna',
                },
                native: { mac: MAC },
                acl: ACL,
            },
        });
    });

    it('removes the settings of the history instances', () => {
        const objects = asStates({ custom: { 'history.0': { enabled: true }, 'sql.0': { enabled: true } } });
        const converted = convertDeviceObjects(objects, PREFIX, true);
        assert.deepStrictEqual(converted[PHONE].common.custom, { 'history.0': null, 'sql.0': null });
        // the given object is not changed
        assert.deepStrictEqual(objects[PHONE].common.custom['history.0'], { enabled: true });
    });

    it('converts a channel back into a state', () => {
        assert.deepStrictEqual(convertDeviceObjects(asChannels(), PREFIX, false), {
            [PHONE]: {
                type: 'state',
                common: {
                    name: 'Phone (192.168.178.20)',
                    role: 'channel',
                    icon: 'phone.svg',
                    type: 'boolean',
                    read: true,
                    write: false,
                },
                native: { mac: MAC },
                acl: ACL,
            },
        });
    });

    it('does not return objects which already have the right type', () => {
        assert.deepStrictEqual(convertDeviceObjects(asChannels(), PREFIX, true), {});
        assert.deepStrictEqual(convertDeviceObjects(asStates(), PREFIX, false), {});
    });

    it('ignores everything which is not a device', () => {
        const objects = {
            [`${PREFIX}jsonDeviceList`]: state(`${PREFIX}jsonDeviceList`, { type: 'json' }),
            // no `active` below it
            [`${PREFIX}Other`]: state(`${PREFIX}Other`),
            // not a direct child of `devices`
            [`${PREFIX}Other.sub`]: state(`${PREFIX}Other.sub`),
            [`${PREFIX}Other.sub.active`]: state(`${PREFIX}Other.sub.active`),
        };
        assert.deepStrictEqual(convertDeviceObjects(objects, PREFIX, true), {});
    });
});
