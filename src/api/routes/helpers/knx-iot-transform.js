// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

// helpers/knx-iot-transform.js – JSON:API Resource-Transformationen
// `related` links are relative to the API base (`api.base` of /.well-known/knx).

import { stableUuid } from './knx-iot-uuid.js';
import { gaToInteger, resolveDatapointTypes, toSpecValue } from './knx-iot-dpt.js';

/**
 * Transforms an internal datapoint state into a JSON:API resource.
 * @param {Object} state - Row from current_state + optional semantic data
 * @param {Object} options - Optional { dptAtCapture: string } for historical DPT
 */
export function toDatapointResource(state, options = {}) {
    const uuid     = stableUuid(state.datapointId ?? state.datapoint_id ?? '');
    const gaInt    = gaToInteger(state.ga);
    const dptTypes = resolveDatapointTypes(state.dpt);
    const { value, valueType } = toSpecValue(state.value);

    return {
        id:   uuid,
        type: 'datapoint',
        attributes: {
            title:    state.name ?? state.datapointId ?? state.ga ?? '',
            readable: state.readable ?? true,
            writable: state.writable ?? true,
            value,
            valueType,
            timestamp:     state.updatedAt ?? state.updated_at ?? null,
            datapointType: dptTypes,
            ...(gaInt !== null ? { 'knx:groupAddress': gaInt } : {}),
        },
        meta: {
            '@type':     dptTypes.map(t => t.replace('knx:', 'knx:dpa.')),
            datapointId: state.datapointId,
            ga:          state.ga,
            dpt:         state.dpt,
            ...(options.dptAtCapture ? { 'knx:dptAtCapture': options.dptAtCapture } : {}),
        },
        relationships: {
            datapointFunctions: { links: { related: `/datapoints/${uuid}/functions` } },
            datapointDevice:    { links: { related: `/datapoints/${uuid}/device` } },
        },
    };
}

/**
 * Transforms a location into a JSON:API resource.
 */
export function toLocationResource(loc) {
    const uuid = stableUuid(loc.id ?? loc.uri ?? '');
    return {
        id:   uuid,
        type: 'location',
        attributes: { title: loc.name ?? '', subtype: loc.subtype ?? 'room' },
        meta: { '@type': [`knx:${loc.subtype ?? 'location'}`], internalId: loc.id, uri: loc.uri },
        relationships: {
            childLocations:    { links: { related: `/locations/${uuid}/childlocations` } },
            parentLocation:    { links: { related: `/locations/${uuid}/parentlocation` } },
            locationFunctions: { links: { related: `/locations/${uuid}/functions` } },
            locationDevices:   { links: { related: `/locations/${uuid}/devices` } },
        },
    };
}

const isBlank = (value) => value === undefined || value === null || value === '';

/**
 * Transforms a device into a JSON:API resource.
 * Attributes without information are omitted. `mediaType` and `state` are not part of
 * the specification and carry the namespace of the KNX core ontology they are read from.
 * `physAddr` is deprecated and only kept for one release; use `individualAddress`.
 */
export function toDeviceResource(dev) {
    const uuid = stableUuid(dev.id ?? dev.uri ?? '');
    const candidates = {
        title:             dev.name ?? '',
        description:       dev.description,
        manufacturer:      dev.manufacturer,
        orderNumber:       dev.orderNumber,
        serialNumber:      dev.serialNumber,
        individualAddress: dev.physAddr,
        physAddr:          dev.physAddr,
        lastModified:      dev.lastModified,
        lastDownloaded:    dev.lastDownloaded,
        'core:mediaType':  dev.mediaType,
        'core:state':      dev.state,
    };
    const attributes = Object.fromEntries(
        Object.entries(candidates).filter(([key, value]) => key === 'title' || !isBlank(value)),
    );
    return {
        id:   uuid,
        type: 'device',
        attributes,
        meta: { '@type': ['knx:device'], internalId: dev.id, uri: dev.uri },
        relationships: {
            deviceLocation:   { links: { related: `/devices/${uuid}/location` } },
            deviceDatapoints: { links: { related: `/devices/${uuid}/datapoints` } },
        },
    };
}

/**
 * Transforms a function into a JSON:API resource.
 */
export function toFunctionResource(fn) {
    const uuid = stableUuid(fn.id ?? fn.uri ?? '');
    return {
        id:   uuid,
        type: 'function',
        attributes: { title: fn.name ?? '' },
        meta: {
            '@type':           ['knx:function'],
            internalId:        fn.id,
            uri:               fn.uri,
            groupAddressCount: fn.groupAddressUris?.length ?? fn.groupAddressCount ?? 0,
        },
        relationships: {
            // Spec §FunctionCollection: both functionLocation and functionDatapoints required
            functionLocation: {
                links: { related: `/functions/${uuid}/location` },
            },
            functionDatapoints: {
                links: { related: `/functions/${uuid}/datapoints` },
            },
        },
    };
}

/**
 * * Loads all locations from the SemanticEngine.
 *  * Supports both known access paths (direct or via semanticMapper).
 */
export async function getAllLocations(semanticEngine) {
    return await semanticEngine.resourceStore?.getResourcesByType('location')
        ?? await semanticEngine.semanticMapper?.resourceStore?.getResourcesByType('location')
        ?? [];
}
