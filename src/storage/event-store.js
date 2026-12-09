// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import { createLogger } from '../utils/logger.js';

export class EventStore {
    constructor(db) {
        this.logger = createLogger('EventStore');
        this.db = db;
    }

    /**
     * Store a KNX event in the TimescaleDB hypertable
     *
     * Timestamp Convention (see docs/API_TIMESTAMP_CONVENTION.md):
     * - Accepts timestamps as ISO 8601 UTC strings (e.g., '2026-07-13T15:30:00.000Z')
     * - Always stores as UTC in the database
     * - Internal database operations use UTC exclusively
     *
     * (ts, ga) is the primary key. An event whose timestamp and group address
     * already exist is not stored (ON CONFLICT DO NOTHING, see #90).
     *
     * @returns {Promise<boolean>} true if the event was stored, false if an
     *   event with the same (ts, ga) already existed
     */
    async storeEvent(event) {
        const {
            timestamp,
            datapointId,
            ga,
            source,
            eventType,
            value,
            dpt,
            rawPayload,
        } = event;

        // Handle Buffer objects
        let actualValue = value;
        let valueType = typeof value;

        if (value && typeof value === 'object' && value.type === 'Buffer') {
            const buffer = Buffer.from(value.data);
            actualValue = buffer.toString('hex');
            valueType = 'string';
        } else if (value !== null && typeof value === 'object') {
            // Store objects (e.g. DPT 11.001 date, 10.001 time) as JSON string
            actualValue = JSON.stringify(value);
            valueType = 'string';
        }

        const query = `
          INSERT INTO knx_events (
            ts, datapoint_id, ga, source, event_type,
            value_bool, value_float, value_int, value_text,
            dpt, payload
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          ON CONFLICT DO NOTHING
        `;

        const params = [
            timestamp,
            datapointId,
            ga,
            source,
            eventType || 'GroupValue_Write',
            valueType === 'boolean' ? actualValue : null,
            valueType === 'number' && !Number.isInteger(actualValue) ? actualValue : null,
            valueType === 'number' && Number.isInteger(actualValue) ? actualValue : null,
            valueType === 'string' ? actualValue : null,
            dpt,
            JSON.stringify(rawPayload || {}),
        ];

        try {
            this.logger.debug({
                msg: '💾 Storing event to TimescaleDB',
                ga: ga,
                datapointId: datapointId,
                value: actualValue,
                originalValueType: typeof value,
                valueType: valueType,
            });

            const result = await this.db.query(query, params);
            const stored = result.rowCount === 1;
            this.logger.debug(stored
                ? `Event stored: ${ga} = ${actualValue}`
                : `Event not stored, (ts, ga) already exists: ${ga} @ ${timestamp}`);
            return stored;
        } catch (error) {
            this.logger.error({
                msg: 'Failed to store event',
                errorMessage: error.message,
                errorDetail: error.detail,
                errorCode: error.code,
                query: query,
                params: params,
            });
            throw error;
        }
    }

    /**
     * Returns which (ts, ga) keys already exist in knx_events. Read-only; used by
     * the knx-lens import dry run to predict duplicates (#90).
     *
     * @param {Array<{timestamp: Date, ga: string}>} keys
     * @param {number} [chunkSize=5000]
     * @returns {Promise<Set<string>>} existing keys as `${ISO timestamp}|${ga}`
     */
    async findExistingKeys(keys, chunkSize = 5000) {
        const existing = new Set();
        for (let i = 0; i < keys.length; i += chunkSize) {
            const chunk = keys.slice(i, i + chunkSize);
            const result = await this.db.query(
                `SELECT e.ts, e.ga
                   FROM knx_events e
                   JOIN unnest($1::timestamptz[], $2::text[]) AS k(ts, ga)
                     ON e.ts = k.ts AND e.ga = k.ga`,
                [chunk.map(k => k.timestamp), chunk.map(k => k.ga)],
            );
            for (const row of result.rows) {
                existing.add(`${new Date(row.ts).toISOString()}|${row.ga}`);
            }
        }
        return existing;
    }

    /**
     * Get events for a specific group address
     *
     * Timestamp Convention:
     * - startTime and endTime should be Date objects representing UTC equivalents
     * - All timestamps in results are returned as UTC ISO 8601 strings
     * - See docs/API_TIMESTAMP_CONVENTION.md for details
     */
    async getEventsByGA(ga, options = {}) {
        const {
            startTime = new Date(Date.now() - 24 * 60 * 60 * 1000),
            endTime = new Date(),
            limit = 1000,
        } = options;

        const query = `
            SELECT
                ts AS timestamp,
                datapoint_id,
                ga,
                source,
                event_type,
                dpt,
                COALESCE(
                        value_text,
                        value_bool::text,
                        value_float::text,
                        value_int::text
                ) AS value
            FROM knx_events
            WHERE ga = $1 AND ts BETWEEN $2 AND $3
            ORDER BY ts DESC
            LIMIT $4
        `;

        const result = await this.db.query(query, [ga, startTime, endTime, limit]);
        return result.rows;
    }

    /**
     * Get events for a specific datapoint
     */
    async getEventsByDatapoint(datapointId, options = {}) {
        const {
            startTime = new Date(Date.now() - 24 * 60 * 60 * 1000),
            endTime = new Date(),
            limit = 1000,
        } = options;

        const query = `
            SELECT
                ts AS timestamp,
                datapoint_id,
                ga,
                source,
                event_type,
                dpt,
                COALESCE(
                        value_text,
                        value_bool::text,
                        value_float::text,
                        value_int::text
                ) AS value
            FROM knx_events
            WHERE datapoint_id = $1 AND ts BETWEEN $2 AND $3
            ORDER BY ts DESC
            LIMIT $4
        `;

        const result = await this.db.query(query, [datapointId, startTime, endTime, limit]);
        return result.rows;
    }

    /**
     * Offset-paginated timeseries of a datapoint for GET /datapoints/:id/timeseries.
     *
     * Timestamp conditions are applied in SQL before counting and paging. Without
     * any condition the previous default window applies (last 24 hours up to now).
     * Order: newest first, ties broken by group address.
     *
     * @param {object}   options
     * @param {string[]} options.datapointIds - Datapoint ids to include
     * @param {Array<{operator: 'ge'|'gt'|'le'|'lt'|'eq', value: Date|string}>} [options.conditions]
     *        value: Date or RFC 3339 string (strings keep sub-millisecond precision)
     * @param {number}   options.limit  - Page size
     * @param {number}   options.offset - Number of rows to skip
     * @returns {Promise<{total: number, rows: Array}>}
     */
    async getTimeseriesPage({ datapointIds, conditions = [], limit, offset }) {
        const SQL_OPERATORS = { ge: '>=', gt: '>', le: '<=', lt: '<', eq: '=' };

        const params = [datapointIds];
        const clauses = ['datapoint_id = ANY($1::text[])'];

        if (conditions.length === 0) {
            clauses.push('ts BETWEEN now() - INTERVAL \'24 hours\' AND now()');
        }
        for (const { operator, value } of conditions) {
            const sqlOperator = SQL_OPERATORS[operator];
            if (!sqlOperator) throw new Error(`Unsupported timestamp operator: ${operator}`);
            params.push(value);
            clauses.push(`ts ${sqlOperator} $${params.length}::timestamptz`);
        }

        const where = clauses.join(' AND ');

        // Count and page in one statement, so both see the same snapshot.
        // LEFT JOIN keeps the total when the page is empty.
        const pageParams = [...params, limit, offset];
        const result = await this.db.query(`
            WITH total AS (
                SELECT COUNT(*)::bigint AS n FROM knx_events WHERE ${where}
            ),
            page AS (
                SELECT
                    ts AS timestamp,
                    datapoint_id,
                    ga,
                    dpt,
                    COALESCE(
                            value_text,
                            value_bool::text,
                            value_float::text,
                            value_int::text
                    ) AS value,
                    COALESCE(payload ? 'importMeta', false) AS imported
                FROM knx_events
                WHERE ${where}
                ORDER BY ts DESC, ga DESC
                LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}
            )
            SELECT total.n AS total, page.*
            FROM total LEFT JOIN page ON true
            ORDER BY page.timestamp DESC, page.ga DESC
        `, pageParams);

        const total = Number(result.rows[0]?.total ?? 0);
        const rows = result.rows
            .filter(row => row.timestamp !== null)
            .map(({ total: _total, ...row }) => row);

        return { total, rows };
    }

    /**
     * Returns the database time (microsecond precision, UTC text) bounded by an
     * upper limit. Used to freeze the upper bound of a history traversal so that
     * events arriving later cannot shift the result between pages.
     *
     * @param {string} end - RFC 3339 timestamp
     * @returns {Promise<string>} min(end, now()) as 'YYYY-MM-DDTHH:MM:SS.ffffffZ'
     */
    async getHistoryAsOf(end) {
        const result = await this.db.query(
            `SELECT to_char(LEAST($1::timestamptz, now()) AT TIME ZONE 'UTC',
                            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS as_of`,
            [end],
        );
        return result.rows[0].as_of;
    }

    /**
     * Keyset-paginated history of stored events for one or more datapoint ids.
     *
     * Interval is half-open: [start, asOf). Rows are ordered by (ts, ga) ascending,
     * which is the primary key of knx_events and therefore unique. Timestamps used
     * for the keyset are returned as microsecond text (`ts_key`) because a
     * JavaScript Date would truncate them to milliseconds.
     *
     * @param {object}   options
     * @param {string[]} options.datapointIds - Datapoint ids to include
     * @param {string}   options.start        - Inclusive lower bound (RFC 3339)
     * @param {string}   options.asOf         - Exclusive upper bound (RFC 3339)
     * @param {{ts: string, ga: string}|null} [options.after] - Last key of the previous page
     * @param {number}   options.limit        - Maximum number of rows
     * @returns {Promise<Array>} Raw rows
     */
    async getHistoryPage({ datapointIds, start, asOf, after = null, limit }) {
        const params = [datapointIds, start, asOf, limit];
        let keysetClause = '';
        if (after) {
            params.push(after.ts, after.ga);
            keysetClause = 'AND (ts, ga) > ($5::timestamptz, $6::text)';
        }

        const query = `
            SELECT
                ts,
                to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts_key,
                ga,
                datapoint_id,
                dpt,
                value_bool,
                value_float,
                value_int,
                value_text,
                COALESCE(payload ? 'importMeta', false) AS imported
            FROM knx_events
            WHERE datapoint_id = ANY($1::text[])
              AND ts >= $2::timestamptz
              AND ts <  $3::timestamptz
              ${keysetClause}
            ORDER BY ts ASC, ga ASC
            LIMIT $4
        `;

        const result = await this.db.query(query, params);
        return result.rows;
    }

    /**
     * Delete events within a time range (or count them in dry-run mode).
     * Intentionally NOT filtered by group address or datapoint: this operation
     * is intended for bulk cleanup (e.g., re-importing a day replaces all
     * bus traffic logged for that day).
     *
     * @param {Date} startTime - Start of time range (inclusive)
     * @param {Date} endTime - End of time range (exclusive)
     * @param {boolean} [dryRun=false] - If true, count matching events instead of deleting
     * @returns {Promise<number>} - Number of deleted rows (or count in dry-run mode)
     */
    async deleteEventsByTimeRange(startTime, endTime, dryRun = false) {
        if (dryRun) {
            const result = await this.db.query(
                'SELECT COUNT(*) AS count FROM knx_events WHERE ts >= $1 AND ts < $2',
                [startTime, endTime],
            );
            return parseInt(result.rows[0]?.count || '0', 10);
        }

        const result = await this.db.query(
            'DELETE FROM knx_events WHERE ts >= $1 AND ts < $2',
            [startTime, endTime],
        );
        return result.rowCount || 0;
    }

    /**
     * Get aggregated statistics (using TimescaleDB functions)
     */
    async getAggregatedData(datapointId, options = {}) {
        const {
            startTime = new Date(Date.now() - 24 * 60 * 60 * 1000),
            endTime = new Date(),
            interval = '1 hour',
        } = options;

        const query = `
      SELECT 
        time_bucket($1, ts) AS bucket,
        COUNT(*) as count,
        AVG(value_float) as avg_value,
        MIN(value_float) as min_value,
        MAX(value_float) as max_value
      FROM knx_events
      WHERE datapoint_id = $2 AND ts BETWEEN $3 AND $4
      GROUP BY bucket
      ORDER BY bucket DESC
    `;

        const result = await this.db.query(query, [interval, datapointId, startTime, endTime]);
        return result.rows;
    }
}
