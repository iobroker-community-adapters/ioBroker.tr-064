'use strict';

// the unit tests run against the TypeScript sources
require('tsx/cjs');

const assert = require('node:assert');
const http = require('node:http');
const { Device } = require('tr-O64/lib/Device');
const { Service } = require('tr-O64/lib/Service');
const { isolateRequestAuth } = require('../src/lib/soapAuth');

const USER = 'user';
const PASSWORD = 'correct';
const REALM = 'realm';
const RUNS = 10;
// the library gives up when it is challenged with `chCount > 2`
const MAX_HTTP_REQUESTS = 4;

/** Mock of the box (by michiproep, #836): every nonce which it issued is valid once */
class MockBox {
    constructor() {
        this.nonces = new Set();
        this.issued = 0;
        this.requests = 0;
        this.server = http.createServer((req, res) => {
            let body = '';
            req.on('data', data => (body += data));
            req.on('end', () => setTimeout(() => res.end(this.answer(body)), 1 + Math.random() * 5));
        });
    }

    start() {
        return new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve));
    }

    stop() {
        return new Promise(resolve => {
            this.server.close(resolve);
            this.server.closeAllConnections();
        });
    }

    issueNonce() {
        const nonce = `N${++this.issued}`;
        this.nonces.add(nonce);
        return nonce;
    }

    answer(body) {
        this.requests++;
        const nonce = body.match(/<Nonce>(.*?)</)?.[1];
        const auth = body.match(/<Auth>(.*?)</)?.[1];
        const action = body.match(/<u:(\w+)/)[1];
        const accepted =
            this.nonces.delete(nonce) && auth === Device.prototype._calcAuthDigest(USER, PASSWORD, REALM, nonce);

        const header = accepted ? 'NextChallenge' : 'Challenge';
        const content = accepted
            ? `<u:${action}Response xmlns:u="z"><A>1</A></u:${action}Response>`
            : '<s:Fault><faultcode>s:Client</faultcode></s:Fault>';
        return (
            `<s:Envelope xmlns:s="x"><s:Header><h:${header} xmlns:h="y"><Nonce>${this.issueNonce()}</Nonce>` +
            `<Realm>${REALM}</Realm></h:${header}></s:Header><s:Body>${content}</s:Body></s:Envelope>`
        );
    }
}

describe('isolateRequestAuth', function () {
    this.timeout(20_000);

    let box;

    before(() => {
        isolateRequestAuth();
        // a second call must not patch the library again
        const patched = Service.prototype._sendSOAPActionRequest;
        isolateRequestAuth();
        assert.strictEqual(Service.prototype._sendSOAPActionRequest, patched);
    });

    beforeEach(async () => {
        box = new MockBox();
        await box.start();
    });

    afterEach(() => box.stop());

    function createDevice(pwd) {
        const device = Object.create(Device.prototype);
        device.meta = { host: '127.0.0.1', port: box.server.address().port };
        device._auth = { uid: USER, pwd, realm: REALM, chCount: 0 };
        return device;
    }

    /** Sends one request and resolves with its error, `null` if it was accepted */
    function send(device) {
        const service = Object.create(Service.prototype);
        return new Promise(resolve =>
            service._sendSOAPActionRequest(device, '/', 't', 'Get', [], ['A'], {}, err => resolve(err || null)),
        );
    }

    const sendParallel = (device, count) => Promise.all(Array.from({ length: count }, () => send(device)));

    for (let count = 1; count <= 8; count++) {
        it(`accepts ${count} parallel request(s) with the correct password (#836)`, async () => {
            for (let run = 0; run < RUNS; run++) {
                const device = createDevice(PASSWORD);
                // all parallel requests start with the nonce of this one
                assert.strictEqual(await send(device), null);
                assert.deepStrictEqual(await sendParallel(device, count), new Array(count).fill(null));
                // the state which they leave behind is usable
                assert.strictEqual(await send(device), null);
            }
        });
    }

    for (const count of [1, 5]) {
        it(`refuses ${count} parallel request(s) with a wrong password after a few attempts`, async () => {
            const errors = await sendParallel(createDevice('wrong'), count);
            for (const err of errors) {
                assert.match(String(err?.message), /Credentials incorrect/);
            }
            assert.ok(box.requests <= count * MAX_HTTP_REQUESTS, `${box.requests} HTTP requests`);
        });
    }
});
