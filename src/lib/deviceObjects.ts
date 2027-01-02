/** Conversion of the device objects below `devices` for the option `devicesAsChannels` (issue #838) */

/** Attributes of `common` which only a state has */
const STATE_ATTRIBUTES = ['type', 'read', 'write', 'def', 'min', 'max', 'step', 'unit', 'states'];

/** Converts the object of one device, everything which is not bound to the type is kept */
function convertObject(obj: ioBroker.Object, asChannel: boolean): ioBroker.SettableObject {
    const common: Record<string, any> = { ...obj.common };

    if (asChannel) {
        for (const attr of STATE_ATTRIBUTES) {
            delete common[attr];
        }
        common.role = 'channel';
        if (common.custom) {
            // `setObject()` takes over the stored `custom` if it is missing, only `null` removes the entry of an instance
            common.custom = Object.fromEntries(Object.keys(common.custom).map(instance => [instance, null]));
        }
    } else {
        common.type = 'boolean';
        common.read = true;
        common.write = false;
    }

    return {
        type: asChannel ? 'channel' : 'state',
        common,
        native: obj.native || {},
        ...(obj.acl ? { acl: obj.acl } : {}),
    } as ioBroker.SettableObject;
}

/**
 * Returns the device objects which do not have the type of the option yet, converted, by their ID.
 *
 * A device is a direct child of `devices` with an `active` below it. Everything else, e.g.
 * `jsonDeviceList`, is ignored.
 *
 * @param objects all states and channels below `devices`
 * @param prefix ID of `devices` with a dot at the end, e.g. `tr-064.0.devices.`
 * @param asChannels value of the option `devicesAsChannels`
 */
export function convertDeviceObjects(
    objects: Record<string, ioBroker.Object>,
    prefix: string,
    asChannels: boolean,
): Record<string, ioBroker.SettableObject> {
    const oldType = asChannels ? 'state' : 'channel';
    const converted: Record<string, ioBroker.SettableObject> = {};

    for (const [id, obj] of Object.entries(objects)) {
        if (
            id.startsWith(prefix) &&
            !id.substring(prefix.length).includes('.') &&
            obj.type === oldType &&
            objects[`${id}.active`]
        ) {
            converted[id] = convertObject(obj, asChannels);
        }
    }

    return converted;
}
