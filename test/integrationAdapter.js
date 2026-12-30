'use strict';

const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { tests } = require('@iobroker/testing');

const channelId = 'tr-064.0.info';
const connectionId = `${channelId}.connection`;

async function startOffline(harness) {
    // Only connect to loopback; no physical FritzBox or real credentials are used.
    await harness.changeAdapterConfig('tr-064', {
        native: { ip: '127.0.0.1', iporhost: '127.0.0.1', port: 1, useMDNS: false },
    });
    await harness.startAdapterAndWait();
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
        const state = await harness.states.getStateAsync(connectionId);
        if (state?.val === false && state.ack) {
            return;
        }
        await delay(50);
    }
    assert.fail('Adapter did not initialize info.connection');
}

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        suite('Information channel on a new installation', getHarness => {
            it('creates the info channel and connection state even without a reachable FritzBox', async function () {
                this.timeout(30000);
                const harness = getHarness();
                assert.ok(!(await harness.objects.getObjectAsync(connectionId)));
                try {
                    await startOffline(harness);
                    assert.equal((await harness.objects.getObjectAsync(channelId))?.type, 'channel');
                    assert.equal((await harness.objects.getObjectAsync(connectionId))?.type, 'state');
                } finally {
                    await harness.stopAdapter();
                }
            });
        });

        suite('Information channel on an existing installation', getHarness => {
            it('restores a missing parent without replacing existing connection metadata', async function () {
                this.timeout(30000);
                const harness = getHarness();
                assert.ok(!(await harness.objects.getObjectAsync(channelId)));
                await harness.objects.setObjectAsync(connectionId, {
                    _id: connectionId,
                    type: 'state',
                    common: {
                        name: 'Custom connection name',
                        type: 'boolean',
                        role: 'indicator.connected',
                        read: true,
                        write: false,
                        def: false,
                    },
                    native: {},
                });
                const connection = await harness.objects.getObjectAsync(connectionId);
                await harness.states.setStateAsync(connectionId, { val: true, ack: true });
                try {
                    await startOffline(harness);
                    assert.equal((await harness.objects.getObjectAsync(channelId))?.type, 'channel');
                    assert.deepEqual((await harness.objects.getObjectAsync(connectionId))?.common, connection.common);
                } finally {
                    await harness.stopAdapter();
                }
            });
        });
    },
});
