// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git
//
// Input validation of POST and PATCH /subscriptions (#132)

import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';

process.env.OAUTH_DISABLED = 'true';
const { subscriptionsRouter } = await import('../../src/api/routes/subscriptions.js');

async function request(method, attributes) {
    const calls = [];
    const store = {
        create: async(sub) => { calls.push(sub); return 'sub-1'; },
        update: async(_id, patch) => { calls.push(patch); return true; },
    };
    const app = express();
    app.use(express.json({ type: ['application/json', 'application/vnd.api+json'] }));
    app.use('/subscriptions', subscriptionsRouter(store, { getAllStates: async() => [] }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
        const path = method === 'PATCH' ? '/subscriptions/sub-1' : '/subscriptions';
        const data = { type: 'subscription', attributes };
        if (method === 'POST') {
            data.relationships = { subscriptionDatapoints: { data: [{ id: 'dp-1', type: 'datapoint' }] } };
        }
        const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
            method,
            headers: { 'Content-Type': 'application/vnd.api+json' },
            body: JSON.stringify({ data }),
        });
        return { status: res.status, json: await res.json(), calls };
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

const url = 'http://receiver.local/callback';

test('POST rejects subscriptionType websocket and points to /messaging/ws', async() => {
    const res = await request('POST', { subscriptionType: 'websocket' });
    assert.equal(res.status, 422);
    assert.match(res.json.errors[0].detail, /\/messaging\/ws/);
    assert.equal(res.calls.length, 0);
});

test('POST rejects an unknown subscriptionType', async() => {
    const res = await request('POST', { subscriptionType: 'mqtt', url });
    assert.equal(res.status, 422);
    assert.equal(res.calls.length, 0);
});

const invalid = ['3600', '172800 seconds', '', 0, -1, true, [], [60], {}, { days: 1 },
    { minutes: 'x' }, { hours: 1, days: 1 }, { minutes: 0 }];

const valid = [
    [3600, 3600],
    [{ seconds: 90 }, 90],
    [{ minutes: 5 }, 300],
    [{ hours: 1 }, 3600],
    [{ hours: 1, minutes: 30 }, 5400],
    [null, null],
];

for (const method of ['POST', 'PATCH']) {
    for (const lifetime of invalid) {
        test(`${method} rejects lifetime ${JSON.stringify(lifetime)}`, async() => {
            const res = await request(method, { url, lifetime });
            assert.equal(res.status, 422);
            assert.match(res.json.errors[0].detail, /lifetime/);
            assert.equal(res.calls.length, 0);
        });
    }

    for (const [lifetime, seconds] of valid) {
        test(`${method} accepts lifetime ${JSON.stringify(lifetime)}`, async() => {
            const res = await request(method, { url, lifetime });
            assert.equal(res.status, method === 'POST' ? 201 : 200);
            assert.equal(res.calls[0].lifetime, seconds);
        });
    }
}

test('POST without lifetime creates a subscription that does not expire', async() => {
    const res = await request('POST', { url });
    assert.equal(res.status, 201);
    assert.equal(res.calls[0].lifetime, null);
});
