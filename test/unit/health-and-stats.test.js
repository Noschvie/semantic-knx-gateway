// SPDX-License-Identifier: AGPL-3.0-or-later
//
// GET /api/v2/health and the /api/v2/stats error handling (#98)

import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';

process.env.OAUTH_DISABLED = 'true';
const { healthRouter, buildHealthReport } = await import('../../src/api/routes/health.js');
const { statisticsRouter } = await import('../../src/api/routes/statistics.js');
const { stableUuid } = await import('../../src/api/routes/helpers/knx-iot-uuid.js');
const { VERSION } = await import('../../src/utils/version.js');

const okDb = { query: async() => ({ rows: [{ '?column?': 1 }] }) };
const failingDb = { query: async() => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432 password=s3cret'); } };
const connectedTunnel = { isConnected: true, disabled: false, readOnly: false, connectionChangedAt: new Date() };
const lostTunnel = {
    isConnected: false, disabled: false, readOnly: false,
    connectionChangedAt: new Date('2026-12-18T07:12:04Z'),
};

async function withServer(router, fn) {
    const app = express();
    app.use('/', router);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        return await fn(`http://127.0.0.1:${server.address().port}`);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

const check = (report, name) => report.checks.find(c => c.name === name);

test('health is healthy when database, KNX and semantic layer are fine', async() => {
    const report = await buildHealthReport({ db: okDb, tunnelManager: connectedTunnel, semanticEngine: {} });
    assert.equal(report.status, 'healthy');
    assert.equal(report.version, VERSION);
    assert.notEqual(report.version, '0.1.0');
    assert.deepEqual(report.checks.map(c => [c.name, c.status]), [['database', 'ok'], ['knx', 'ok'], ['semantic', 'ok']]);
});

test('health is degraded when the KNX tunnel is lost', async() => {
    const report = await buildHealthReport({ db: okDb, tunnelManager: lostTunnel, semanticEngine: {} });
    assert.equal(report.status, 'degraded');
    assert.deepEqual(check(report, 'knx'), {
        name: 'knx', status: 'error', detail: 'tunnel disconnected since 2026-12-18T07:12:04.000Z',
    });
    assert.equal(check(report, 'database').status, 'ok');
});

test('health is degraded without semantic layer or with a disabled tunnel', async() => {
    const noSemantic = await buildHealthReport({ db: okDb, tunnelManager: connectedTunnel, semanticEngine: null });
    assert.equal(noSemantic.status, 'degraded');
    assert.equal(check(noSemantic, 'semantic').status, 'warn');

    const disabled = await buildHealthReport({
        db: okDb, tunnelManager: { ...connectedTunnel, disabled: true, isConnected: false }, semanticEngine: {},
    });
    assert.equal(disabled.status, 'degraded');
    assert.equal(check(disabled, 'knx').status, 'warn');
});

test('health is down with database error but still reports all checks and no secrets', async() => {
    const report = await buildHealthReport({ db: failingDb, tunnelManager: connectedTunnel, semanticEngine: {} });
    assert.equal(report.status, 'down');
    assert.equal(report.checks.length, 3);
    assert.deepEqual(check(report, 'database'), { name: 'database', status: 'error', detail: 'unreachable' });
    assert.doesNotMatch(JSON.stringify(report), /s3cret|ECONNREFUSED|10\.0\.0\.5/);
});

test('health check does not hang on an unresponsive database', async() => {
    const hangingDb = { query: () => new Promise(() => {}) };
    const report = await buildHealthReport({
        db: hangingDb, tunnelManager: connectedTunnel, semanticEngine: {}, timeoutMs: 20,
    });
    assert.equal(report.status, 'down');
});

test('health check does not pile up queries while the database hangs', async() => {
    let calls = 0;
    let answer;
    const slowDb = { query: () => { calls++; return new Promise(resolve => { answer = resolve; }); } };
    const args = { db: slowDb, tunnelManager: connectedTunnel, semanticEngine: {}, timeoutMs: 20 };

    const first = await buildHealthReport(args);
    assert.deepEqual(check(first, 'database'), { name: 'database', status: 'error', detail: 'unreachable' });

    // The first query is still pending: no second query, reported as unresponsive.
    const second = await buildHealthReport(args);
    assert.equal(calls, 1);
    assert.deepEqual(check(second, 'database'), { name: 'database', status: 'error', detail: 'unresponsive' });

    // Once the database answers again, the next poll checks again.
    answer({ rows: [] });
    await new Promise(resolve => setImmediate(resolve));
    slowDb.query = async() => { calls++; return { rows: [] }; };
    const third = await buildHealthReport(args);
    assert.equal(calls, 2);
    assert.equal(check(third, 'database').status, 'ok');
});

test('GET / answers 200 with the report even when the database is down', async() => {
    const router = healthRouter({ db: failingDb, tunnelManager: lostTunnel, semanticEngine: null });
    await withServer(router, async(base) => {
        const res = await fetch(`${base}/`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.status, 'down');
        assert.equal(check(body, 'knx').status, 'error');
    });
});

for (const path of ['/', '/events', '/states', '/top-active']) {
    test(`stats ${path} answers 500 with errors[] and no internals when the database fails`, async() => {
        await withServer(statisticsRouter(null, failingDb), async(base) => {
            const res = await fetch(`${base}${path}`);
            assert.equal(res.status, 500);
            const body = await res.json();
            assert.equal(body.errors.length, 1);
            assert.equal(body.errors[0].status, '500');
            assert.equal(body.errors[0].title, 'Internal Server Error');
            assert.doesNotMatch(JSON.stringify(body), /s3cret|ECONNREFUSED|10\.0\.0\.5/);
        });
    });
}

test('stats /events answers 200 with an empty result when there are no events', async() => {
    const emptyDb = { query: async() => ({ rows: [] }) };
    await withServer(statisticsRouter(null, emptyDb), async(base) => {
        const res = await fetch(`${base}/events`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.deepEqual(body.hourly, []);
        assert.equal(body.summary.total_events, 0);
    });
});

test('stats /top-active adds the public resource id next to the existing fields', async() => {
    const lastEvent = new Date('2026-12-18T07:00:00Z');
    const db = {
        query: async() => ({
            rows: [
                { datapoint_id: 'dp-1', mapped: true, ga: '1/1/1', event_count: '7', last_event: lastEvent,
                    current_value: '21.5', datapoint_name: 'Temp', dpt: '9.001' },
                { datapoint_id: null, mapped: false, ga: '9/9/9', event_count: '2', last_event: lastEvent,
                    current_value: null, datapoint_name: null, dpt: null },
                { datapoint_id: 'ga-8-8-8', mapped: false, ga: '8/8/8', event_count: '1', last_event: lastEvent,
                    current_value: null, datapoint_name: null, dpt: null },
            ],
        }),
    };
    await withServer(statisticsRouter(null, db), async(base) => {
        const body = await (await fetch(`${base}/top-active`)).json();
        const [first, second, third] = body.datapoints;
        assert.equal(first.id, stableUuid('dp-1'));
        assert.equal(first.datapointId, 'dp-1');
        assert.equal(first.ga, '1/1/1');
        assert.equal(first.eventCount, 7);
        assert.equal(first.datapointName, 'Temp');
        assert.equal(first.lastEventISO, lastEvent.toISOString());
        assert.equal(second.id, null);
        // A synthetic runtime id is not a datapoint of the REST API: no public id.
        assert.equal(third.datapointId, 'ga-8-8-8');
        assert.equal(third.id, null);
    });
});
