// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import { Router } from 'express';
import { bearer } from '../middleware/oauth-bearer.js';
import { DPT_NAME_MAP } from '../../utils/dpt-map.js';
import { paginate, parsePage, stableUuid } from './helpers/knx-iot-uuid.js';
import { toDatapointResource, toDeviceResource, toFunctionResource } from './helpers/knx-iot-transform.js';
import { decodeValueForKnx, toSpecValue } from './helpers/knx-iot-dpt.js';
import { parseFilters } from './helpers/knx-iot-filters.js';
import { hasValidLeadingDateTime, isRfc3339DateTime } from './helpers/rfc3339.js';
import { createLogger } from '../../utils/logger.js';
import {
    HistoryRequestError,
    decodeHistoryCursor,
    encodeHistoryCursor,
    parseHistoryQuery,
    syntheticDatapointId,
    toHistoryEventResource,
} from './helpers/history-events.js';

// ── KNX IoT Spec §Errors ──────────────────────────────────────────────────────
const KNX_SCHEMA_LINK = 'https://schema.knx.org/2020/api';

const logger = createLogger('DatapointsRouter');

function knxError(status, title, detail) {
    return { errors: [{ title, links: KNX_SCHEMA_LINK, status: String(status), detail }] };
}

// ── Filter Helpers (identical to devices.js) ──────────────────────────────────

/**
 * Reads a field value from a JSON:API resource object.
 * Supports: "meta.@type", "attributes.title", "title" (shorthand).
 */
function getField(resource, key) {
    const parts = key.split('.');

    let val = resource;
    for (const p of parts) {
        if (val == null) return undefined;
        val = val[p];
    }
    if (val !== undefined) return val;

    if (parts.length === 1) {
        return resource?.attributes?.[key];
    }

    return undefined;
}

/**
 * Evaluates a comparison – string lexicographically, number numerically.
 * Namespace prefix (e.g. "knx:") is ignored during comparison.
 */
function matchValue(fieldVal, filterVal, operator) {
    if (Array.isArray(fieldVal)) {
        return fieldVal.some(v => matchValue(v, filterVal, operator));
    }

    const a = String(fieldVal ?? '').toLowerCase();
    const b = filterVal.toLowerCase();
    const aStripped = a.includes(':') ? a.split(':').pop() : a;
    const bStripped = b.includes(':') ? b.split(':').pop() : b;

    switch (operator) {
    case 'eq':  return aStripped === bStripped;
    case 'le':  return isNaN(fieldVal) ? a <= b : Number(fieldVal) <= Number(filterVal);
    case 'ge':  return isNaN(fieldVal) ? a >= b : Number(fieldVal) >= Number(filterVal);
    case 'lt':  return isNaN(fieldVal) ? a <  b : Number(fieldVal) <  Number(filterVal);
    case 'gt':  return isNaN(fieldVal) ? a >  b : Number(fieldVal) >  Number(filterVal);
    default:    return aStripped === bStripped;
    }
}

/**
 * Applies a single filter to an array of JSON:API resources.
 * operator=or  → at least one value must match
 * operator=and → all values must match
 */
function applyFilter(resources, { key, operator, values }) {
    return resources.filter(resource => {
        const fieldVal = getField(resource, key);
        if (fieldVal === undefined || fieldVal === null) return false;

        if (operator === 'or')  return values.some(v  => matchValue(fieldVal, v, 'eq'));
        if (operator === 'and') return values.every(v => matchValue(fieldVal, v, 'eq'));

        return matchValue(fieldVal, values[0] ?? '', operator);
    });
}

/**
 * Applies all filters sequentially (AND-conjunction between filters).
 */
function applyAllFilters(resources, filters) {
    let result = resources;
    for (const filter of filters) {
        result = applyFilter(result, filter);
    }
    return result;
}

const TIMESTAMP_OPERATORS = new Set(['ge', 'gt', 'le', 'lt', 'eq']);

/**
 * Translates filter[timestamp][ge/gt/le/lt/eq] into conditions for
 * EventStore.getTimeseriesPage(), which applies them in SQL.
 *
 * @param {Array<{key: string, operator: string, values: string[]}>} filters
 * @returns {Array<{operator: string, value: string}>}
 * @throws {Error} with status 400 for unsupported operators or invalid timestamps
 */
function toTimestampConditions(filters) {
    return filters
        .filter(f => f.key === 'timestamp')
        .map(({ operator, values }) => {
            if (!TIMESTAMP_OPERATORS.has(operator)) {
                throw Object.assign(new Error(`Unsupported operator for filter[timestamp]: ${operator}`), { status: 400 });
            }
            const raw = values[0];
            const parsed = new Date(raw);
            // Date rolls impossible dates over (2024-02-30 → 2024-03-01); reject them
            if (values.length !== 1 || Number.isNaN(parsed.getTime()) || !hasValidLeadingDateTime(raw)) {
                throw Object.assign(
                    new Error(`filter[timestamp][${operator}] must be a single RFC 3339 timestamp`),
                    { status: 400 },
                );
            }
            // RFC 3339 with offset: pass the string to SQL unchanged, so fractions
            // beyond milliseconds are not truncated by Date. Other formats accepted
            // by Date (e.g. without offset) are normalized to UTC as before.
            return { operator, value: isRfc3339DateTime(raw) ? raw : parsed.toISOString() };
        });
}

// ── KNX Datapoint Helper ──────────────────────────────────────────────────────────

function normalizeDpt(inputDpt) {
    if (!inputDpt) return null;
    if (/^\d+\.\d+$/.test(inputDpt)) return inputDpt; // already numeric

    const resolved = DPT_NAME_MAP[inputDpt];
    if (resolved) return resolved;

    // Unknown symbolic DPT name: log it explicitly so missing DPT_NAME_MAP
    // entries (e.g. "value1Ucount") are immediately visible in the logs and
    // can be added to src/utils/dpt-map.js.
    logger.warn({
        msg: '⚠️ Unknown DPT name – not present in DPT_NAME_MAP',
        dpt: inputDpt,
        hint: 'Add a mapping to the numeric DPT in src/utils/dpt-map.js, e.g. "value1Ucount": "5.010".',
    });
    return null;
}

function getDatapointUnionKey(item) {
    const datapointId = item?.datapointId ?? item?.datapoint_id;
    if (datapointId) return `id:${datapointId}`;
    if (item?.ga) return `ga:${item.ga}`;
    return null;
}

async function getDatapointMappings(stateEngine) {
    try {
        return await stateEngine.getDatapointMappings();
    } catch (error) {
        logger.error({ msg: 'getDatapointMappings query failed', error: error.message });
        return [];
    }
}

async function getDatapointMappingByUuid(uuid, stateEngine) {
    const mappings = await getDatapointMappings(stateEngine);
    return mappings.find(m => stableUuid(m.datapointId) === uuid) ?? null;
}

/**
 * Builds the union of projected datapoint mappings and current runtime states.
 *
 * A single group address must yield exactly one datapoint resource. Runtime
 * states created from telegrams that arrived before the mapping was loaded use a
 * synthetic id (e.g. "ga-2-4-0"). When a projected mapping exists for the same
 * GA, such states are canonicalized onto the mapping's datapointId (e.g.
 * "GA-471") so they collapse onto the canonical datapoint instead of appearing
 * as a second resource.
 *
 * Conflict resolution: if several states collapse onto the same canonical key,
 * the one with the newest updatedAt wins.
 *
 * @param {Array} datapointMappings - Rows from datapoint_mappings.
 * @param {Array} allStates         - Current states from the state store.
 * @returns {Array} Union datapoint records (one per canonical key).
 */
function buildDatapointUnion(datapointMappings, allStates) {
    const mappingByDatapointId = new Map();
    const mappingByGa = new Map();
    const unionByKey = new Map();

    for (const mapping of datapointMappings) {
        if (mapping.datapointId) mappingByDatapointId.set(mapping.datapointId, mapping);
        if (mapping.ga) mappingByGa.set(mapping.ga, mapping);

        const key = getDatapointUnionKey(mapping);
        if (!key) continue;

        unionByKey.set(key, {
            ...mapping,
            value: null,
            updatedAt: null,
            hasCurrentState: false,
        });
    }

    for (const state of allStates) {
        const mapping = mappingByDatapointId.get(state.datapointId)
            ?? mappingByGa.get(state.ga)
            ?? null;

        // Skip orphaned states without a mapping
        // (prevents duplicate/stale datapoints from old KNX systems appearing in API)
        if (!mapping) continue;

        const merged = {
            ...mapping,
            ...state,
            // Canonicalize onto the projected datapointId so a synthetic runtime
            // state ("ga-2-4-0") collapses onto the canonical datapoint ("GA-471").
            datapointId: mapping.datapointId ?? state.datapointId,
            ga: state.ga ?? mapping.ga,
            dpt: state.dpt ?? mapping.dpt,
            name: state.name ?? mapping.name,
            locationId: state.locationId ?? mapping.locationId ?? null,
            deviceId: mapping.deviceId ?? null,
            hasCurrentState: true,
        };

        const key = getDatapointUnionKey(merged);
        if (!key) continue;

        // Conflict resolution: keep the newest state when several collapse onto
        // the same canonical key.
        const existing = unionByKey.get(key);
        if (
            existing?.hasCurrentState &&
            existing.updatedAt &&
            merged.updatedAt &&
            new Date(existing.updatedAt).getTime() >= new Date(merged.updatedAt).getTime()
        ) {
            continue;
        }

        unionByKey.set(key, merged);
    }

    return Array.from(unionByKey.values());
}

/**
 * Loads mappings and current states and returns their union.
 * @param {Object} stateEngine - State engine
 * @returns {Promise<Array>} Union datapoint records
 */
export async function getDatapointUnion(stateEngine) {
    const [allStates, datapointMappings] = await Promise.all([
        stateEngine.getAllStates(),
        getDatapointMappings(stateEngine),
    ]);
    return buildDatapointUnion(datapointMappings, allStates);
}

/**
 * Finds a datapoint by UUID, internal id or group address.
 */
async function findDatapoint(stateEngine, id) {
    return (await getDatapointUnion(stateEngine)).find(
        (dp) => stableUuid(dp.datapointId ?? '') === id
            || dp.datapointId === id
            || dp.ga === id
            || stableUuid(dp.ga ?? '') === id,
    );
}

/**
 * Enriches a datapoint resource with historical DPT information
 * @param {Object} state - Datapoint state
 * @param {DptHistoryManager} dptHistory - DPT history manager instance
 * @returns {Promise<Object>} Enriched resource
 */
export async function toDatapointResourceWithHistoricalDpt(state, dptHistory) {
    const resource = toDatapointResource(state);

    resource.meta = {
        ...(resource.meta ?? {}),
        hasCurrentState: state.hasCurrentState === true,
    };

    if (state.hasCurrentState !== true) {
        resource.attributes = {
            ...(resource.attributes ?? {}),
            value: null,
            valueType: 'string',
            timestamp: null,
        };
    }

    // Add historical DPT if state has a timestamp
    if (dptHistory && state.ga && state.updated_at) {
        try {
            const dptAtCapture = await dptHistory.getDptAtTime(state.ga, state.updated_at);
            if (dptAtCapture && dptAtCapture !== state.dpt) {
                resource.meta['knx:dptAtCapture'] = dptAtCapture;
            }
        } catch (_err) {
            // Silently fail - historical DPT is optional
        }
    }

    return resource;
}

// ── KNX Write Helper ──────────────────────────────────────────────────────────

function normalizeIncomingValue(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value) || (value && typeof value === 'object')) return JSON.stringify(value);
    return String(value);
}

async function writeDatapointValue(uuid, value, stateEngine, tunnelManager) {
    const valueStr = normalizeIncomingValue(value);

    const allStates = await stateEngine.getAllStates().catch((err) => {
        logger.warn({ msg: 'writeDatapointValue: getAllStates failed, continuing with mapping only', uuid, error: err.message });
        return [];
    });
    const currentState = allStates.find(s => stableUuid(s.datapointId) === uuid) ?? null;
    const mapping = await getDatapointMappingByUuid(uuid, stateEngine);

    // If neither a current state nor a mapping exists, > a true 404 error
    if (!currentState && !mapping) {
        logger.info({ msg: 'writeDatapointValue: datapoint not found', uuid });
        return {
            error: {
                status: 404,
                payload: knxError(404, 'Not Found', `Datapoint with id "${uuid}" not found`),
            },
        };
    }

    // Assemble writing context from state + mapping
    const datapointId = currentState?.datapointId ?? mapping?.datapointId;
    const ga = currentState?.ga ?? mapping?.ga;
    const dpt = currentState?.dpt ?? mapping?.dpt;
    const name = currentState?.name ?? mapping?.name ?? ga;

    // Only strictly prohibit writable if explicitly false.
    const writable = currentState?.writable;
    if (writable === false) {
        logger.warn({ msg: 'writeDatapointValue: datapoint not writable', uuid, ga, name });
        return {
            error: {
                status: 403,
                payload: knxError(403, 'Forbidden', `Datapoint "${name}" is not writable`),
            },
        };
    }

    // KNX write is not possible without GA/DPT
    if (!ga || !dpt || !datapointId) {
        logger.warn({ msg: 'writeDatapointValue: missing datapoint metadata', uuid, ga, dpt, datapointId });
        return {
            error: {
                status: 422,
                payload: knxError(422, 'Unprocessable Entity', `Missing datapoint metadata for "${uuid}" (ga/dpt/datapointId)`),
            },
        };
    }

    const resolvedDpt = normalizeDpt(dpt);
    if (!resolvedDpt) {
        const isSymbolicName = !/^\d+\.\d+$/.test(String(dpt));
        logger.warn({
            msg: 'writeDatapointValue: unknown or unsupported DPT – cannot encode value for KNX',
            uuid,
            ga,
            name,
            dpt,
            isSymbolicName,
        });
        return {
            error: {
                status: 400,
                payload: knxError(
                    400,
                    'Bad Request',
                    `Unknown or unsupported DPT: ${dpt} (GA ${ga}, "${name}")` +
                    (isSymbolicName
                        ? '. Symbolic name not found in DPT_NAME_MAP – add a mapping in src/utils/dpt-map.js.'
                        : '.'),
                ),
            },
        };
    }

    let nativeValue;
    try {
        nativeValue = decodeValueForKnx(valueStr, resolvedDpt);
    } catch (err) {
        logger.warn({ msg: 'writeDatapointValue: value decode failed', uuid, ga, dpt: resolvedDpt, value: valueStr, error: err.message });
        return {
            error: {
                status: 422,
                payload: knxError(422, 'Unprocessable Entity', err.message),
            },
        };
    }

    if (!tunnelManager) {
        logger.error({ msg: 'writeDatapointValue: no tunnelManager available', uuid, ga });
        return {
            error: {
                status: 503,
                payload: knxError(503, 'Service Unavailable', 'No KNX connection'),
            },
        };
    }

    try {
        await tunnelManager.write(ga, nativeValue, resolvedDpt);
    } catch (err) {
        if (err?.code === 'KNX_DISABLED') {
            logger.warn({ msg: '🚫 KNX write rejected: bus disabled', uuid, ga, dpt: resolvedDpt });
            return {
                error: {
                    status: 503,
                    payload: knxError(503, 'Service Unavailable', 'KNX bus is administratively disabled (KNX_DISABLED=true)'),
                },
            };
        }
        if (err?.code === 'KNX_READONLY_ENABLED') {
            logger.warn({ msg: '🔒 KNX write rejected: read-only mode', uuid, ga, dpt: resolvedDpt });
            return {
                error: {
                    status: 403,
                    payload: knxError(403, 'Forbidden', 'KNX bus is in read-only mode (KNX_READONLY_ENABLED=true)'),
                },
            };
        }
        logger.error({ msg: '❌ KNX write failed', uuid, ga, dpt: resolvedDpt, error: err.message, stack: err.stack });
        return {
            error: {
                status: 502,
                payload: knxError(502, 'Bad Gateway', err.message),
            },
        };
    }

    const timestamp = new Date();
    try {
        await stateEngine.updateState(datapointId, {
            ga,
            value: nativeValue,
            dpt,
            source: 'api',
            timestamp,
        });
    } catch (err) {
        // State update failure is non-fatal for the caller: the KNX bus write already succeeded.
        // Log it, but still return success — the next incoming bus echo will reconcile the state.
        logger.warn({ msg: 'writeDatapointValue: state update after KNX write failed (non-fatal)', uuid, ga, error: err.message });
    }

    return {
        data: {
            id: uuid,
            type: 'datapoint',
            attributes: {
                value: valueStr,
                valueType: 'string',
                timestamp: timestamp.toISOString(),
            },
            meta: { datapointId, ga, dpt },
        },
    };
}

// ── Router ────────────────────────────────────────────────────────────────────

export function datapointsRouter(stateEngine, tunnelManager, semanticEngine) {
    const router = Router();
    const dptHistory = stateEngine.dptHistory;  // Reuse instance from StateEngine

    // ── GET /api/v2/datapoints ────────────────────────────────────────────
    // Spec parameters: page[number], page[size], typeFilter, tagFilter,
    //                  attributeFilter, timeFilter
    // Vendor extensions: filter[deviceId], filter[locationId], filter[ga],
    //                    filter[datapointId]  (not in Spec, but harmless)
    router.get('/', bearer('read'), async(req, res) => {
        try {
            const rawNumber = req.query['page[number]'] ?? req.query.page?.number;
            const rawSize   = req.query['page[size]']   ?? req.query.page?.size;

            const filterDeviceId    = req.query['filter[deviceId]']    ?? req.query.filter?.deviceId;
            const filterLocationId  = req.query['filter[locationId]']  ?? req.query.filter?.locationId;
            const filterGa          = req.query['filter[ga]']          ?? req.query.filter?.ga;
            const filterDatapointId = req.query['filter[datapointId]'] ?? req.query.filter?.datapointId;

            const [allStates, datapointMappings] = await Promise.all([
                stateEngine.getAllStates(),
                getDatapointMappings(stateEngine),
            ]);

            let unionDatapoints = buildDatapointUnion(datapointMappings, allStates);

            if (filterGa) {
                unionDatapoints = unionDatapoints.filter((s) => s.ga === filterGa);
            }

            if (filterDatapointId) {
                unionDatapoints = unionDatapoints.filter((s) =>
                    s.datapointId === filterDatapointId || stableUuid(s.datapointId ?? '') === filterDatapointId,
                );
            }

            if (filterLocationId) {
                unionDatapoints = unionDatapoints.filter(
                    (s) => s.locationId && stableUuid(s.locationId) === filterLocationId,
                );
            }

            if (filterDeviceId) {
                unionDatapoints = unionDatapoints.filter(
                    (s) => s.deviceId && stableUuid(s.deviceId) === filterDeviceId,
                );
            }

            const resources = await Promise.all(
                unionDatapoints.map(state => toDatapointResourceWithHistoricalDpt(state, dptHistory)),
            );

            const filters = parseFilters(req.query);
            const specFilters = filters.filter(f => f.key !== 'deviceId' &&
                f.key !== 'locationId' &&
                f.key !== 'ga' &&
                f.key !== 'datapointId');
            const filteredResources = applyAllFilters(resources, specFilters);

            const { items, total, number, size } = paginate(filteredResources, rawNumber, rawSize);

            res.json({
                meta: { collection: { number, size, total } },
                data: items,
            });
        } catch (error) {
            res.status(500).json(knxError(500, 'Internal Server Error', error.message));
        }
    });

    // ── GET /api/v2/datapoints/values (must come BEFORE /:id!) ───────────
    // Not in Spec as GET – vendor extension for bulk-read
    router.get('/values', bearer('read'), async(req, res) => {
        try {
            const allStates = await stateEngine.getAllStates();
            const enrichedStates = await Promise.all(
                allStates.map(state => toDatapointResourceWithHistoricalDpt({
                    ...state,
                    hasCurrentState: true,
                }, dptHistory)),
            );
            res.json({
                meta: { collection: { total: allStates.length } },
                data: enrichedStates,
            });
        } catch (error) {
            res.status(500).json(knxError(500, 'Internal Server Error', error.message));
        }
    });

    // ── PUT /api/v2/datapoints/by-ga ──────────────────────────────────────
    // Vendor extension: write value by group address.
    // GA is passed via data.meta.ga (JSON:API-compliant: meta for
    // non-standard fields, no id required since GA-lookup).
    //
    // Request body:
    //   {
    //     "data": {
    //       "type": "datapoint",
    //       "attributes": { "value": "1" },
    //       "meta": { "ga": "1/1/114" }
    //     }
    //   }
    //
    // Response: 200 + written value (analogous to PUT /datapoints)
    router.put('/by-ga', bearer('write'), async(req, res) => {
        const body = req.body;
        const ga    = body?.data?.meta?.ga;
        const value = body?.data?.attributes?.value;

        if (!ga) {
            return res.status(400).json(
                knxError(400, 'Bad Request', 'Body must contain data.meta.ga'),
            );
        }

        if (value === undefined) {
            return res.status(400).json(
                knxError(400, 'Bad Request', 'Body must contain data.attributes.value'),
            );
        }

        if (body?.data?.type !== 'datapoint') {
            return res.status(400).json(
                knxError(400, 'Bad Request', `data.type must be "datapoint", got "${body?.data?.type}"`),
            );
        }

        // Resolve GA → state
        const allStates = await stateEngine.getAllStates().catch(() => []);
        const state = allStates.find(s => s.ga === ga);

        if (!state) {
            return res.status(404).json(
                knxError(404, 'Not Found', `No datapoint found for group address "${ga}"`),
            );
        }

        // Write via writeDatapointValue using UUID (unified logic)
        const uuid   = stableUuid(state.datapointId);
        const result = await writeDatapointValue(uuid, value, stateEngine, tunnelManager);
        if (result.error) return res.status(result.error.status).json(result.error.payload);

        return res.status(200).json({ data: result.data });
    });

    // ── GET /api/v2/datapoints/:id/history-events ────────────────────────
    // Vendor extension (not in Spec, #83) – stored events of one datapoint in
    // [start, end), ascending, keyset-paginated via an opaque cursor. The first
    // request freezes the upper bound (asOf = min(end, now())), so events that
    // arrive during the traversal cannot shift, duplicate or skip results.
    router.get('/:id/history-events', bearer('read'), async(req, res) => {
        try {
            const { id } = req.params;

            let params;
            try {
                params = parseHistoryQuery(req.query);
            } catch (error) {
                if (error instanceof HistoryRequestError) {
                    return res.status(400).json(knxError(400, 'Bad Request', error.message));
                }
                throw error;
            }
            const { start, end, limit, cursor } = params;

            let continuation = null;
            if (cursor !== undefined) {
                try {
                    continuation = decodeHistoryCursor(cursor, { id, start, end, limit });
                } catch (error) {
                    if (error instanceof HistoryRequestError) {
                        return res.status(400).json(knxError(400, 'Bad Request', error.message));
                    }
                    throw error;
                }
            }

            const [allStates, datapointMappings] = await Promise.all([
                stateEngine.getAllStates(),
                getDatapointMappings(stateEngine),
            ]);
            const datapoint = buildDatapointUnion(datapointMappings, allStates).find(
                (dp) => stableUuid(dp.datapointId ?? '') === id
                    || dp.datapointId === id
                    || dp.ga === id
                    || stableUuid(dp.ga ?? '') === id,
            );

            if (!datapoint) {
                return res.status(404).json(knxError(404, 'Not Found', `Datapoint ${id} not found`));
            }

            // Include events stored under the synthetic id of the GA (telegrams
            // received before the mapping existed). Independent of current state.
            const datapointIds = [...new Set(
                [datapoint.datapointId, syntheticDatapointId(datapoint.ga)].filter(Boolean),
            )];

            const asOf = continuation?.asOf ?? await stateEngine.getHistoryAsOf(end);

            // Fetch one extra row to know whether another page exists.
            const rows = await stateEngine.getHistoryPage({
                datapointIds,
                start,
                asOf,
                after: continuation?.after ?? null,
                limit: limit + 1,
            });

            const hasMore = rows.length > limit;
            const pageRows = hasMore ? rows.slice(0, limit) : rows;
            const last = pageRows[pageRows.length - 1];

            const nextCursor = hasMore
                ? encodeHistoryCursor({ id, start, end, limit, asOf, lastTs: last.ts_key, lastGa: last.ga })
                : null;

            res.json({
                meta: {
                    query: { datapointId: id, start, end, asOf },
                    page:  { limit, returned: pageRows.length, nextCursor },
                },
                data: pageRows.map(toHistoryEventResource),
            });
        } catch (error) {
            logger.error({ msg: 'history-events query failed', error: error.message });
            res.status(500).json(knxError(500, 'Internal Server Error', error.message));
        }
    });

    // ── GET /api/v2/datapoints/:id/timeseries ─────────────────────────────
    // Spec parameters: page[number], page[size], filter[timestamp][ge/le/gt/lt]
    router.get('/:id/timeseries', bearer('read'), async(req, res) => {
        try {
            const { id } = req.params;
            const rawNumber = req.query['page[number]'] ?? req.query.page?.number;
            const rawSize   = req.query['page[size]']   ?? req.query.page?.size;

            const [allStates, datapointMappings] = await Promise.all([
                stateEngine.getAllStates(),
                getDatapointMappings(stateEngine),
            ]);

            const unionDatapoints = buildDatapointUnion(datapointMappings, allStates);

            const datapoint = unionDatapoints.find(
                (dp) => stableUuid(dp.datapointId ?? '') === id
                    || dp.datapointId === id
                    || dp.ga === id
                    || stableUuid(dp.ga ?? '') === id,
            );

            if (!datapoint) {
                return res.status(404).json(knxError(404, 'Not Found', `Datapoint ${id} not found`));
            }

            // Filter by timestamp in SQL before counting and paging (#88).
            // Without filter[timestamp] the last 24 hours are returned (unchanged default).
            let conditions;
            try {
                conditions = toTimestampConditions(parseFilters(req.query));
            } catch (error) {
                if (error.status === 400) {
                    return res.status(400).json(knxError(400, 'Bad Request', error.message));
                }
                throw error;
            }

            const { number, size } = parsePage(rawNumber, rawSize);

            // Include events stored under the synthetic id of the GA (telegrams
            // received before the mapping existed). Independent of current state.
            const datapointIds = [...new Set(
                [datapoint.datapointId, syntheticDatapointId(datapoint.ga)].filter(Boolean),
            )];

            const { total, rows } = await stateEngine.getTimeseriesPage({
                datapointIds,
                conditions,
                limit:  size,
                offset: number * size,
            });

            const enrichedItems = rows.map((event) => {
                // id and timestamp are built exactly as before to keep item ids stable
                const item = {
                    id:         stableUuid(`${datapoint.datapointId}-${event.timestamp}`),
                    type:       'datapoint',
                    attributes: {
                        timestamp: event.timestamp,
                        ...toSpecValue(event.value),
                    },
                };

                // Historical DPT as stored with the event (knx_events.dpt). Not for
                // knx-lens imports: their DPT is the mapping at import time.
                if (!event.imported && event.dpt && event.dpt !== datapoint.dpt) {
                    item.meta = { 'knx:dptAtCapture': event.dpt };
                }

                return item;
            });

            res.json({
                meta: { collection: { number, size, total } },
                data: enrichedItems,
            });
        } catch (error) {
            res.status(500).json(knxError(500, 'Internal Server Error', error.message));
        }
    });

    // ── GET /api/v2/datapoints/:id ────────────────────────────────────────
    router.get('/:id', bearer('read'), async(req, res) => {
        try {
            const { id } = req.params;

            const [allStates, datapointMappings] = await Promise.all([
                stateEngine.getAllStates(),
                getDatapointMappings(stateEngine),
            ]);

            const unionDatapoints = buildDatapointUnion(datapointMappings, allStates);

            const datapoint = unionDatapoints.find(
                (dp) => stableUuid(dp.datapointId ?? '') === id
                    || dp.datapointId === id
                    || dp.ga === id
                    || stableUuid(dp.ga ?? '') === id,
            );

            if (!datapoint) {
                return res.status(404).json(knxError(404, 'Not Found', `Datapoint ${id} not found`));
            }

            const resource = await toDatapointResourceWithHistoricalDpt(datapoint, dptHistory);
            res.json({ data: resource });
        } catch (error) {
            res.status(500).json(knxError(500, 'Internal Server Error', error.message));
        }
    });

    // ── GET /api/v2/datapoints/:id/device ─────────────────────────────────
    // Spec: single item, data MAY be null. A group address is often connected to several
    // devices: the primary one is returned, i.e. the one with the lowest individual address
    // (same device as filter[deviceId]).
    router.get('/:id/device', bearer('read'), async(req, res) => {
        try {
            const { id } = req.params;

            const datapoint = await findDatapoint(stateEngine, id);
            if (!datapoint) {
                return res.status(404).json(knxError(404, 'Not Found', `Datapoint ${id} not found`));
            }

            const device = datapoint.deviceId ? await semanticEngine.getDevice(datapoint.deviceId) : null;
            res.json({ data: device ? toDeviceResource(device) : null });
        } catch (error) {
            res.status(500).json(knxError(500, 'Internal Server Error', error.message));
        }
    });

    // ── GET /api/v2/datapoints/:id/functions ──────────────────────────────
    // Spec parameters: page[number], page[size], typeFilter, tagFilter, attributeFilter
    router.get('/:id/functions', bearer('read'), async(req, res) => {
        try {
            const { id } = req.params;
            const rawNumber = req.query['page[number]'] ?? req.query.page?.number;
            const rawSize   = req.query['page[size]']   ?? req.query.page?.size;

            const datapoint = await findDatapoint(stateEngine, id);
            if (!datapoint) {
                return res.status(404).json(knxError(404, 'Not Found', `Datapoint ${id} not found`));
            }

            const resources = (await semanticEngine.getDatapointFunctions(datapoint.datapointId)).map(toFunctionResource);

            const filteredResources = applyAllFilters(resources, parseFilters(req.query));
            const { items, total, number, size } = paginate(filteredResources, rawNumber, rawSize);

            res.json({ meta: { collection: { number, size, total } }, data: items });
        } catch (error) {
            res.status(500).json(knxError(500, 'Internal Server Error', error.message));
        }
    });

    // ── GET /api/v2/datapoints/:id/history ───────────────────────────────
    // Vendor extension (not in Spec) – proprietary format for internal use.
    // Supports startTime/endTime as convenience aliases for filter[timestamp].
    router.get('/:id/history', bearer('read'), async(req, res) => {
        try {
            const { id }                        = req.params;
            const { startTime, endTime, limit } = req.query;

            const options = {
                startTime: startTime ? new Date(startTime) : undefined,
                endTime:   endTime   ? new Date(endTime)   : undefined,
                limit:     limit     ? parseInt(limit)     : 1000,
            };

            const history = await stateEngine.getHistory(id, options);

            res.json({ datapointId: id, events: history, count: history.length });
        } catch (error) {
            res.status(500).json(knxError(500, 'Internal Server Error', error.message));
        }
    });

    // ── PUT /api/v2/datapoints/values ─────────────────────────────────────
    // Spec §/datapoints/values – bulk write, responds with 204 No Content
    router.put('/values', bearer('write'), async(req, res) => {
        const body = req.body;

        if (!Array.isArray(body?.data) || body.data.length === 0) {
            return res.status(400).json(
                knxError(400, 'Bad Request', 'Body must contain data[] with datapoint id and attributes.value'),
            );
        }

        for (const item of body.data) {
            if (!item?.id || item?.attributes?.value === undefined) {
                return res.status(400).json(
                    knxError(400, 'Bad Request', 'Each data item must contain id and attributes.value'),
                );
            }

            if (item.type !== 'datapoint') {
                return res.status(400).json(
                    knxError(400, 'Bad Request', `Each data item must have type "datapoint", got "${item.type}"`),
                );
            }

            const result = await writeDatapointValue(item.id, item.attributes.value, stateEngine, tunnelManager);
            if (result.error) return res.status(result.error.status).json(result.error.payload);
        }

        // Spec §/datapoints/values: 204 No Content for synchronous processing
        return res.status(204).end();
    });

    return router;
}
