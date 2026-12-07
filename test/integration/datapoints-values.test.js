// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { datapointsRouter } from '../../src/api/routes/datapoints.js';
import { tokenStore } from '../../src/api/routes/oauth-router.js';
import { StateStore } from '../../src/storage/state-store.js';

test('GET /api/v2/datapoints/values returns stored values and timestamps', async (t) => {
    const timestamp = '2025-01-01T00:00:00.000Z';
    const rows = [
        { datapoint_id: 'sample-zero', ga: '1/1/1', dpt: '5.001', value: 0 },
        { datapoint_id: 'sample-off', ga: '1/1/2', dpt: '1.001', value: false },
        { datapoint_id: 'sample-temperature', ga: '1/1/3', dpt: '9.001', value: 21.5 },
    ].map(row => ({ ...row, updated_at: new Date(timestamp) }));
    const store = new StateStore({
        async query(sql) {
            assert.match(sql, /FROM current_state/);
            return { rows };
        },
    });
    const app = express();
    app.use('/api/v2/datapoints', datapointsRouter({
        getAllStates: () => store.getAllStates(),
    }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    }));
    await once(server, 'listening');

    const { token } = tokenStore.createAccessToken('read', 'datapoints-test');
    const response = await fetch(
        `http://127.0.0.1:${server.address().port}/api/v2/datapoints/values`,
        { headers: { Authorization: `Bearer ${token}` } },
    );
    assert.equal(response.status, 200);
    const { data, meta } = await response.json();
    assert.equal(meta.collection.total, 3);

    assert.deepEqual(data.map(resource => ({
        id: resource.meta.datapointId,
        value: resource.attributes.value,
        timestamp: resource.attributes.timestamp,
        hasCurrentState: resource.meta.hasCurrentState,
    })), [
        { id: 'sample-zero', value: '0', timestamp, hasCurrentState: true },
        { id: 'sample-off', value: 'false', timestamp, hasCurrentState: true },
        { id: 'sample-temperature', value: '21.5', timestamp, hasCurrentState: true },
    ]);
});
