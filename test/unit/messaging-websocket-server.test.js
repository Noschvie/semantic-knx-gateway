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

const bearer = (scope, ttl) => ({
    Authorization: `Bearer ${tokenStore.createAccessToken(scope, 'test-client', ttl).token}`,
});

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
async function connect(t, port, { scope = 'read write', ttl } = {}) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/messaging/ws`, PROTOCOL, { headers: bearer(scope, ttl) });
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

test('upgrade succeeds with any of the scopes read, write and manage', async(t) => {
    const { port } = await startApi(t);
    for (const scope of ['read', 'write', 'manage', 'read write manage']) {
        assert.equal(await upgradeStatus(port, { headers: bearer(scope) }), 101, scope);
    }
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

test('upgrade without any of the scopes read, write and manage returns 403', async(t) => {
    const { port } = await startApi(t);
    for (const scope of ['', 'delete:database', 'acme:read']) {
        assert.equal(await upgradeStatus(port, { headers: bearer(scope) }), 403, scope);
    }
});

// ── Scopes per action (#138) ─────────────────────────────────────────────────

for (const { scope, allowed } of [
    { scope: 'read', allowed: ['subscribe', 'read'] },
    { scope: 'manage', allowed: ['subscribe', 'read'] },
    { scope: 'write', allowed: ['write'] },
    { scope: 'read write', allowed: ['subscribe', 'read', 'write'] },
]) {
    test(`scope "${scope}" allows ${allowed.join(', ')}`, async(t) => {
        const { port, bus, writes } = await startApi(t);
        const { ws, ask } = await connect(t, port, { scope });
        const requests = {
            subscribe: { items: [{ id: LIGHT, type: 'datapoint' }] },
            read: { id: LIGHT },
            write: { id: LIGHT, value: '1' },
        };
        for (const [action, fields] of Object.entries(requests)) {
            const res = await ask({ action, ...fields });
            if (allowed.includes(action)) assert.notEqual(res.type, 'error', action);
            else assertError(res, '403');
        }
        assert.equal(bus.listenerCount('datapoint:GA-1'), allowed.includes('subscribe') ? 1 : 0);
        assert.equal(writes.length, allowed.includes('write') ? 1 : 0);
        assert.equal(ws.readyState, WebSocket.OPEN);
    });
}

test('a rejected write names the missing scope', async(t) => {
    const { port } = await startApi(t);
    const { ask } = await connect(t, port, { scope: 'read' });
    assert.deepEqual(await ask({ action: 'write', id: LIGHT, value: '1' }), {
        type: 'error',
        errors: [{ status: '403', detail: 'Required scope missing: write' }],
    });
});

test('a read-only client receives updates', async(t) => {
    const { port, bus } = await startApi(t);
    const { ask, next } = await connect(t, port, { scope: 'read' });
    await ask({ action: 'subscribe', items: [{ id: LIGHT, type: 'datapoint' }] });
    bus.emit('datapoint:GA-1', { datapointId: 'GA-1', ga: '1/1/1', dpt: '1.001', value: false, timestamp: TIMESTAMP });
    assert.equal((await next()).type, 'update');
});

test('OAUTH_DISABLED allows every action', async(t) => {
    process.env.OAUTH_DISABLED = 'true';
    t.after(() => { delete process.env.OAUTH_DISABLED; });
    const { port, writes } = await startApi(t);
    const { ask } = await connect(t, port);
    assert.equal((await ask({ action: 'read', id: LIGHT })).type, 'readResult');
    assert.equal((await ask({ action: 'write', id: LIGHT, value: '1' })).type, 'writeResult');
    assert.equal(writes.length, 1);
});

// ── Token expiry (#138) ──────────────────────────────────────────────────────

test('the connection is closed with 4401 when the token expires', async(t) => {
    const { api, port, writes } = await startApi(t);
    const { ws } = await connect(t, port, { ttl: 1 });
    const [serverSocket] = api.wsClients;
    const removed = new Promise(resolve => serverSocket.once('close', resolve));

    // A message that is already on its way when the server closes must have no effect
    const closeServerSocket = serverSocket.close.bind(serverSocket);
    serverSocket.close = (...args) => {
        closeServerSocket(...args);
        serverSocket.emit('message', Buffer.from(JSON.stringify({ action: 'write', id: LIGHT, value: '1' })));
    };

    const [code, reason] = await new Promise(resolve => ws.once('close', (...args) => resolve(args)));
    assert.equal(code, 4401);
    assert.equal(reason.toString(), 'Access token expired');
    await removed;
    assert.deepEqual(writes, []);
    assert.equal(api.getActiveSubscriptionCount(), 0);
});

test('a token lifetime beyond the setTimeout limit does not close the connection', async(t) => {
    const { port } = await startApi(t);
    const { ws, ask } = await connect(t, port, { ttl: 60 * 24 * 3600 });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(ws.readyState, WebSocket.OPEN);
    assert.equal((await ask({ action: 'read', id: LIGHT })).type, 'readResult');
});

// ── Messages ─────────────────────────────────────────────────────────────────

test('welcome message names the protocol and the client', async(t) => {
    const { port } = await startApi(t);
    const { welcome } = await connect(t, port);
    assert.deepEqual(welcome, {
        type: 'welcome',
        data: { protocol: PROTOCOL, path: '/messaging/ws', clientId: 'test-client', scope: 'read write' },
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
