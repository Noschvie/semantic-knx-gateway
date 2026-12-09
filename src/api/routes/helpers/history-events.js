// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

// helpers/history-events.js - Request validation, cursor handling and
// serialization for GET /api/v2/datapoints/:id/history-events (vendor extension, #83)

export const HISTORY_DEFAULT_LIMIT = 500;
export const HISTORY_MAX_LIMIT = 1000;
const CURSOR_VERSION = 1;

// RFC 3339 date-time with mandatory offset (Z or ±hh:mm)
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/i;
// Microsecond UTC text produced by PostgreSQL to_char(... 'US')
const PG_UTC_MICROS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

export class HistoryRequestError extends Error {
    constructor(detail) {
        super(detail);
        this.name = 'HistoryRequestError';
        this.status = 400;
    }
}

function isRfc3339(value) {
    return typeof value === 'string' && RFC3339.test(value) && !Number.isNaN(Date.parse(value));
}

function single(value, name) {
    if (Array.isArray(value)) {
        throw new HistoryRequestError(`Parameter '${name}' must be given once`);
    }
    return value;
}

/**
 * Validates query parameters.
 * @returns {{start: string, end: string, limit: number, cursor: string|undefined}}
 * @throws {HistoryRequestError}
 */
export function parseHistoryQuery(query) {
    const start  = single(query.start, 'start');
    const end    = single(query.end, 'end');
    const rawLimit = single(query.limit, 'limit');
    const cursor = single(query.cursor, 'cursor');

    if (start === undefined || end === undefined) {
        throw new HistoryRequestError('Parameters \'start\' and \'end\' are required');
    }
    if (!isRfc3339(start)) {
        throw new HistoryRequestError('Parameter \'start\' must be an RFC 3339 timestamp with UTC offset');
    }
    if (!isRfc3339(end)) {
        throw new HistoryRequestError('Parameter \'end\' must be an RFC 3339 timestamp with UTC offset');
    }
    if (Date.parse(start) >= Date.parse(end)) {
        throw new HistoryRequestError('Parameter \'start\' must be before \'end\'');
    }

    let limit = HISTORY_DEFAULT_LIMIT;
    if (rawLimit !== undefined) {
        if (!/^\d+$/.test(rawLimit)) {
            throw new HistoryRequestError(`Parameter 'limit' must be an integer between 1 and ${HISTORY_MAX_LIMIT}`);
        }
        limit = Number(rawLimit);
        if (limit < 1 || limit > HISTORY_MAX_LIMIT) {
            throw new HistoryRequestError(`Parameter 'limit' must be an integer between 1 and ${HISTORY_MAX_LIMIT}`);
        }
    }

    if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length === 0)) {
        throw new HistoryRequestError('Parameter \'cursor\' must not be empty');
    }

    return { start, end, limit, cursor };
}

/**
 * Encodes the continuation state as an opaque base64url token.
 * The cursor is bound to the request (datapoint, start, end, limit) and carries
 * the frozen upper bound (asOf) and the last returned key (ts, ga).
 */
export function encodeHistoryCursor({ id, start, end, limit, asOf, lastTs, lastGa }) {
    const payload = { v: CURSOR_VERSION, id, s: start, e: end, l: limit, a: asOf, t: lastTs, g: lastGa };
    return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Decodes and validates a cursor against the current request.
 * @returns {{asOf: string, after: {ts: string, ga: string}}}
 * @throws {HistoryRequestError}
 */
export function decodeHistoryCursor(cursor, { id, start, end, limit }) {
    let payload;
    try {
        payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
        throw new HistoryRequestError('Invalid cursor');
    }

    if (
        !payload || typeof payload !== 'object' ||
        payload.v !== CURSOR_VERSION ||
        typeof payload.a !== 'string' || !PG_UTC_MICROS.test(payload.a) ||
        typeof payload.t !== 'string' || !PG_UTC_MICROS.test(payload.t) ||
        typeof payload.g !== 'string' || payload.g.length === 0
    ) {
        throw new HistoryRequestError('Invalid cursor');
    }

    if (payload.id !== id || payload.s !== start || payload.e !== end || payload.l !== limit) {
        throw new HistoryRequestError('Cursor does not match datapoint, start, end or limit of this request');
    }

    return { asOf: payload.a, after: { ts: payload.t, ga: payload.g } };
}

/**
 * Opaque, stable event id derived from the primary key (ts, ga).
 */
export function historyEventId(tsKey, ga) {
    return Buffer.from(`${tsKey}|${ga}`, 'utf8').toString('base64url');
}

/**
 * Maps the typed storage columns of knx_events onto value + valueType.
 * The stored value is returned as is; it is not reinterpreted with the current DPT.
 */
export function toHistoryValue(row) {
    if (row.value_bool !== null && row.value_bool !== undefined) {
        return { value: row.value_bool, valueType: 'boolean' };
    }
    if (row.value_float !== null && row.value_float !== undefined) {
        return { value: Number(row.value_float), valueType: 'number' };
    }
    if (row.value_int !== null && row.value_int !== undefined) {
        // BIGINT is returned as string by node-postgres; keep precision beyond 2^53
        const n = Number(row.value_int);
        return Number.isSafeInteger(n)
            ? { value: n, valueType: 'number' }
            : { value: String(row.value_int), valueType: 'string' };
    }
    if (row.value_text !== null && row.value_text !== undefined) {
        return { value: row.value_text, valueType: 'string' };
    }
    return { value: null, valueType: null };
}

/**
 * Serializes one knx_events row as a history-event resource.
 *
 * dptAtCapture is the DPT stored with the event. For events imported from
 * knx-lens it reflects the mapping at import time, not necessarily the DPT of
 * the original recording, so it is returned as null and the event is flagged.
 */
export function toHistoryEventResource(row) {
    const imported = row.imported === true;
    const timestamp = row.ts instanceof Date ? row.ts.toISOString() : new Date(row.ts).toISOString();

    return {
        id: historyEventId(row.ts_key, row.ga),
        type: 'history-event',
        attributes: {
            timestamp,
            ...toHistoryValue(row),
            dptAtCapture: imported ? null : (row.dpt ?? null),
        },
        meta: {
            ga: row.ga,
            imported,
        },
    };
}

/**
 * Synthetic datapoint id used for telegrams received before a mapping existed
 * (see StateEngine.reconcileFallbackStates).
 */
export function syntheticDatapointId(ga) {
    return ga ? `ga-${ga.replace(/\//g, '-')}` : null;
}
