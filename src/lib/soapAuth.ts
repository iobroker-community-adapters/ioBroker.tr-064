/**
 * Gives every SOAP request of `tr-O64` its own authentication state (issue #836).
 *
 * Must not import `@iobroker/adapter-core`, so that the unit test runs without js-controller.
 */
import type { Device } from 'tr-O64/lib/Device';
import { Service } from 'tr-O64/lib/Service';

/**
 * `tr-O64` keeps nonce, digest and the counter of the refused attempts (`chCount`) once per device.
 * Parallel requests which are challenged at the same time push the shared counter over its limit and
 * fail with "Credentials incorrect" although the login is correct. Every request therefore works on a
 * view of the device with its own `_auth`; the limit of the library then applies to each request.
 *
 * The library repeats a challenged request by calling `_sendSOAPActionRequest()` - i.e. the patched
 * function - again with the view. A view is handed over unchanged: a new one would start with
 * `chCount` 0 every time, and a wrong password would be repeated forever.
 */
export function isolateRequestAuth(): void {
    const proto = Service.prototype as Service & { authIsolated?: boolean };
    if (proto.authIsolated) {
        return;
    }
    proto.authIsolated = true;

    const views = new WeakSet<Device>();
    const sendRequest = proto._sendSOAPActionRequest;
    proto._sendSOAPActionRequest = function (
        device,
        url,
        serviceType,
        action,
        inArguments,
        outArguments,
        vars,
        callback,
    ): void {
        // without a login (e.g. the IGD device) there is nothing to isolate
        if (!device._auth.uid || views.has(device)) {
            sendRequest.call(this, device, url, serviceType, action, inArguments, outArguments, vars, callback);
            return;
        }

        const view: Device = Object.create(device);
        view._auth = { ...device._auth, chCount: 0 };
        views.add(view);
        const startNonce = view._auth.sn;

        sendRequest.call(this, view, url, serviceType, action, inArguments, outArguments, vars, (err, result) => {
            // the next request continues with the last nonce of the box, but never with the counter
            const { sn, realm, auth } = view._auth;
            if (sn !== startNonce && !(err && /credentials incorrect/i.test(err.message))) {
                Object.assign(device._auth, { sn, realm, auth });
            }
            callback(err, result);
        });
    };
}
