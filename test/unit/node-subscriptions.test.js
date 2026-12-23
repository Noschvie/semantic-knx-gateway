// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git
//
// currentSubscriptions of GET /node (#136)

import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.OAUTH_DISABLED = 'true';
const { RestAPI } = await import('../../src/api/rest-api.js');

/** Requests /node from the complete RestAPI, so the wiring of the store is covered. */
async function currentSubscriptions({ query, wsClients = 0 }) {
    const stateEngine = { messagingWebSocket: { getActiveSubscriptionCount: () => wsClients } };
    const api = new RestAPI(stateEngine, { query }, {}, null);
    const server = api.app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v2/node`);
        assert.equal(res.status, 200);
        return (await res.json()).data.attributes.currentSubscriptions;
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

test('currentSubscriptions adds callback subscriptions and WebSocket clients', async() => {
    const queries = [];
    const count = await currentSubscriptions({
        query: async(sql) => { queries.push(sql); return { rows: [{ count: 3 }] }; },
        wsClients: 2,
    });
    assert.equal(count, 5);
    assert.equal(queries.length, 1);
    assert.match(queries[0], /type = 'callback'/);
    assert.match(queries[0], /expires_at > NOW\(\)/);
});

test('a database error does not break GET /node', async() => {
    const count = await currentSubscriptions({
        query: async() => { throw new Error('database offline'); },
        wsClients: 2,
    });
    assert.equal(count, 2);
});
