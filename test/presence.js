'use strict';

// the unit tests run against the TypeScript sources
require('tsx/cjs');

const assert = require('node:assert');
const Module = require('node:module');

// @iobroker/adapter-core ends the process when no js-controller is installed, see test/ab.js
const adapterCoreId = require.resolve('@iobroker/adapter-core');
const adapterCoreStub = new Module(adapterCoreId);
adapterCoreStub.filename = adapterCoreId;
adapterCoreStub.loaded = true;
adapterCoreStub.exports = { getAbsoluteDefaultDataDir: () => '', Adapter: class { on() {} } };
const savedCore = require.cache[adapterCoreId];
require.cache[adapterCoreId] = adapterCoreStub;

const { Presence } = require('../src/lib/presence');
const createAdapter = require('../src/main');

if (savedCore) {
    require.cache[adapterCoreId] = savedCore;
}

const ROLE = 'sensor.presence';

describe('role of the presence states', () => {
    it('is sensor.presence for persons, groups, guests and unknown devices', async () => {
        const objects = {};
        const adapter = {
            namespace: 'tr-064.0',
            FORBIDDEN_CHARS: /[^._\-/ :!#$%&()+=@^{}|~\p{Ll}\p{Lu}\p{Nd}]+/gu,
            log: { debug() {}, info() {}, warn() {}, error() {} },
            config: {
                persons: [{ name: 'Anna', group: 'Family', addresses: 'AA:BB:CC:DD:EE:FF' }],
                presenceGuests: true,
                presenceUnknown: true,
            },
            getForeignObjectsAsync: () => Promise.resolve({}),
            getStatesAsync: () => Promise.resolve({}),
            extendObjectAsync: (id, obj) => Promise.resolve((objects[id] = obj)),
        };
        await new Presence(adapter, {}).init();

        const present = Object.keys(objects).filter(id => id.endsWith('.present'));
        assert.deepStrictEqual(present.sort(), [
            'presence.groups.Family.present',
            'presence.guests.present',
            'presence.persons.Anna.present',
            'presence.present',
            'presence.unknown.present',
        ]);
        for (const id of present) {
            assert.strictEqual(objects[id].common.role, ROLE, id);
            assert.strictEqual(objects[id].common.write, false, id);
        }
        // "all are present" is no presence sensor of its own
        assert.strictEqual(objects['presence.allPresent'].common.role, 'indicator');
    });

    it('is set for the devices of older versions, but a role of the user is kept', async () => {
        const extended = {};
        const adapter = Object.create(Object.getPrototypeOf(createAdapter({})));
        Object.assign(adapter, {
            namespace: 'tr-064.0',
            getForeignObjectsAsync: () =>
                Promise.resolve({
                    'tr-064.0.devices.Old.active': { common: { role: 'state' } },
                    'tr-064.0.devices.New.active': { common: { role: ROLE } },
                    'tr-064.0.devices.Own.active': { common: { role: 'switch' } },
                }),
            extendForeignObjectAsync: (id, obj) => Promise.resolve((extended[id] = obj)),
        });
        await adapter.updateActiveRoles();
        assert.deepStrictEqual(extended, {
            'tr-064.0.devices.Old.active': { common: { role: ROLE, read: true, write: false } },
        });
    });

    it('is set for a new device, and a known one only gets the value', () => {
        const calls = [];
        const adapter = Object.create(Object.getPrototypeOf(createAdapter({})));
        adapter.ipActive = {};
        const dev = { set: (id, value) => calls.push([id, value]) && false };
        adapter.setActive(dev, '0', '192.168.178.2');
        assert.deepStrictEqual(calls, [
            ['active', { common: { role: ROLE, read: true, write: false }, val: false }],
        ]);
    });
});
