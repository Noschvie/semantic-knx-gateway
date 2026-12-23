// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git
//
// WebSocket API at /messaging/ws (#133)

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { test } from 'node:test';
import WebSocket from 'ws';

delete process.env.OAUTH_DISABLED;
const { MessagingWebSocketServer } = await import('../../src/api/routes/messaging-websocket-server.js');
const { tokenStore } = await import('../../src/api/routes/oauth-router.js');
const { stableUuid } = await import('../../src/api/routes/helpers/knx-iot-uuid.js');

const TIMESTAMP = '2026-05-29T10:00:00.000Z';
const LIGHT = stableUuid('GA-1');
const SENSOR = stableUuid('GA-2');
const PROTOCOL = 'gw.knx.org';

const bearer = (scope) => ({ Authorization: `Bearer ${tokenStore.createAccessToken(scope, 'test-client').token}` });

/** Starts the WebSocket API with an in-memory state engine; stopped after the test. */
async function startApi(t, { tunnelManager } = {}) {
    const states = [
        { datapointId: 'GA-1', ga: '1/1/1', dpt: '1.001', value: true, timestamp: TIMESTAMP },
        { datapointId: 'GA-2', ga: '3/6/1', dpt: '9.001', value: 21.5, timestamp: TIMESTAMP, writable: false },
    ];
    const bus = new EventEmitter();
    const writes = [];
    const updates = [];
    const api = new MessagingWebSocketServer({
        getAllStates: async() => states,
        getCurrentState: async(id) => states.find(state => state.datapointId === id) ?? null,
        updateState: async(id, state) => { updates.push({ id, ...state }); },
        subscribe: (event, listener) => bus.on(event, listener),
        unsubscribe: (event, listener) => bus.off(event, listener),
    }, tunnelManager === undefined
        ? { write: async(...args) => { writes.push(args); } }
        : tunnelManager);

    const server = http.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    api.start(server);
    t.after(async() => {
        await api.stop();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });
    return { api, bus, writes, updates, port: server.address().port };
}

/** Sends a raw upgrade request and returns the HTTP status of the answer. */
function upgradeStatus(port, { path = '/messaging/ws', headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1',
            port,
            path,
            headers: {
                Connection: 'Upgrade',
                Upgrade: 'websocket',
                'Sec-WebSocket-Version': '13',
                'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
                'Sec-WebSocket-Protocol': PROTOCOL,
                ...headers,
            },
        });
        req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
        req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
        req.on('error', reject);
        req.end();
    });
}

/** Opens a client with a message queue, so no message is missed between two reads. */
async function connect(t, port) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/messaging/ws`, PROTOCOL, { headers: bearer('manage') });
    t.after(() => ws.terminate());
    const queue = [];
    const waiting = [];
    ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        const resolve = waiting.shift();
        if (resolve) resolve(msg);
        else queue.push(msg);
    });
    await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
    });
    const next = () => (queue.length > 0
        ? Promise.resolve(queue.shift())
        : new Promise(resolve => waiting.push(resolve)));
    const ask = (msg) => {
        ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
        return next();
    };
    const welcome = await next();
    return { ws, next, ask, welcome };
}

function assertError(msg, status) {
    assert.equal(msg.type, 'error');
    assert.equal(msg.errors[0].status, status);
}

// ── Upgrade ──────────────────────────────────────────────────────────────────

test('upgrade succeeds with a manage token and the gw.knx.org subprotocol', async(t) => {
    const { port } = await startApi(t);
    assert.equal(await upgradeStatus(port, { headers: bearer('read manage') }), 101);
});

test('upgrade on another path returns 404', async(t) => {
    const { port } = await startApi(t);
    assert.equal(await upgradeStatus(port, { path: '/api/v2/messaging/ws', headers: bearer('manage') }), 404);
});

test('upgrade with invalid WebSocket headers returns 400', async(t) => {
    const { port } = await startApi(t);
    for (const headers of [
        { Upgrade: 'h2c' },
        { 'Sec-WebSocket-Version': '8' },
        { 'Sec-WebSocket-Key': '' },
        { 'Sec-WebSocket-Protocol': 'other' },
    ]) {
        const status = await upgradeStatus(port, { headers: { ...bearer('manage'), ...headers } });
        assert.equal(status, 400, JSON.stringify(headers));
    }
});

test('upgrade without a valid token returns 401', async(t) => {
    const { port } = await startApi(t);
    assert.equal(await upgradeStatus(port), 401);
    assert.equal(await upgradeStatus(port, { headers: { Authorization: 'Bearer unknown' } }), 401);
});

test('upgrade without the manage scope returns 403', async(t) => {
    const { port } = await startApi(t);
    assert.equal(await upgradeStatus(port, { headers: bearer('read write') }), 403);
});

// ── Messages ─────────────────────────────────────────────────────────────────

test('welcome message names the protocol and the client', async(t) => {
    const { port } = await startApi(t);
    const { welcome } = await connect(t, port);
    assert.deepEqual(welcome, {
        type: 'welcome',
        data: { protocol: PROTOCOL, path: '/messaging/ws', clientId: 'test-client', scope: 'manage' },
    });
});

test('subscribe skips unknown and already subscribed datapoints', async(t) => {
    const { port, bus } = await startApi(t);
    const { ask } = await connect(t, port);
    const items = [{ id: LIGHT, type: 'datapoint' }, { id: 'unknown', type: 'datapoint' }];

    assert.deepEqual(await ask({ action: 'subscribe', items }), {
        type: 'subscribed',
        data: [{ id: LIGHT, type: 'datapoint' }],
    });
    assert.deepEqual(await ask({ action: 'subscribe', items }), { type: 'subscribed', data: [] });
    assert.equal(bus.listenerCount('datapoint:GA-1'), 1);
});

test('subscribe without items returns 422', async(t) => {
    const { port } = await startApi(t);
    const { ask } = await connect(t, port);
    assertError(await ask({ action: 'subscribe' }), '422');
});

test('update is sent for subscribed datapoints only', async(t) => {
    const { port, bus } = await startApi(t);
    const { ask, next } = await connect(t, port);
    await ask({ action: 'subscribe', items: [{ id: LIGHT, type: 'datapoint' }] });

    bus.emit('datapoint:GA-2', { datapointId: 'GA-2', ga: '3/6/1', dpt: '9.001', value: 22, timestamp: TIMESTAMP });
    bus.emit('datapoint:GA-1', { datapointId: 'GA-1', ga: '1/1/1', dpt: '1.001', value: false, timestamp: TIMESTAMP });

    assert.deepEqual(await next(), {
        type: 'update',
        data: [{
            id: LIGHT,
            type: 'datapoint',
            attributes: { value: 'false', valueType: 'string', timestamp: TIMESTAMP },
            meta: { datapointId: 'GA-1', ga: '1/1/1', dpt: '1.001' },
        }],
    });
});

test('read returns the current state', async(t) => {
    const { port } = await startApi(t);
    const { ask } = await connect(t, port);
    assert.deepEqual(await ask({ action: 'read', id: SENSOR }), {
        type: 'readResult',
        data: {
            id: SENSOR,
            type: 'datapoint',
            attributes: { value: '21.5', valueType: 'string', timestamp: TIMESTAMP },
            meta: { datapointId: 'GA-2', ga: '3/6/1', dpt: '9.001' },
        },
    });
    assertError(await ask({ action: 'read' }), '422');
    assertError(await ask({ action: 'read', id: 'unknown' }), '404');
});

test('write sends the native value to the bus and updates the state', async(t) => {
    const { port, writes, updates } = await startApi(t);
    const { ask } = await connect(t, port);
    const res = await ask({ action: 'write', id: LIGHT, value: '0' });

    assert.equal(res.type, 'writeResult');
    assert.equal(res.data.id, LIGHT);
    assert.equal(res.data.attributes.value, '0');
    assert.deepEqual(writes, [['1/1/1', false, '1.001']]);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].id, 'GA-1');
    assert.equal(updates[0].value, false);
    assert.equal(updates[0].source, 'websocket');
});

test('write rejects invalid requests without sending to the bus', async(t) => {
    const { port, writes } = await startApi(t);
    const { ask } = await connect(t, port);
    assertError(await ask({ action: 'write', id: LIGHT }), '422');
    assertError(await ask({ action: 'write', id: 'unknown', value: '1' }), '404');
    assertError(await ask({ action: 'write', id: SENSOR, value: '20' }), '403');
    assert.deepEqual(writes, []);
});

test('write returns 503 without KNX runtime and 502 if the bus write fails', async(t) => {
    const offline = await startApi(t, { tunnelManager: null });
    assertError(await (await connect(t, offline.port)).ask({ action: 'write', id: LIGHT, value: '1' }), '503');

    const failing = await startApi(t, { tunnelManager: { write: async() => { throw new Error('no tunnel'); } } });
    assertError(await (await connect(t, failing.port)).ask({ action: 'write', id: LIGHT, value: '1' }), '502');
    assert.deepEqual(failing.updates, []);
});

test('invalid JSON and unknown actions return 400', async(t) => {
    const { port } = await startApi(t);
    const { ask } = await connect(t, port);
    assertError(await ask('{not json'), '400');
    assertError(await ask({ action: 'unsubscribe' }), '400');
});

// ── Disconnect ───────────────────────────────────────────────────────────────

test('disconnect removes the listeners and the client', async(t) => {
    const { api, bus, port } = await startApi(t);
    const { ws, ask } = await connect(t, port);
    await ask({
        action: 'subscribe',
        items: [{ id: LIGHT, type: 'datapoint' }, { id: SENSOR, type: 'datapoint' }],
    });
    assert.equal(api.getActiveSubscriptionCount(), 1);

    const [serverSocket] = api.wsClients;
    const closed = new Promise(resolve => serverSocket.once('close', resolve));
    ws.close();
    await closed;

    assert.equal(api.getActiveSubscriptionCount(), 0);
    assert.equal(bus.listenerCount('datapoint:GA-1'), 0);
    assert.equal(bus.listenerCount('datapoint:GA-2'), 0);
});
