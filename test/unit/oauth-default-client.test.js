// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git
//
// Built-in OAuth client (#141) and startup warnings about insecure settings (#141, #143)

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import express from 'express';

const { oauthRouter, warnAboutInsecureOAuth } = await import('../../src/api/routes/oauth-router.js');

const DEFAULT_ID = 'knx-default-client';
const DEFAULT_SECRET = 'change-me-in-production';
const clients = (entries) => JSON.stringify(Object.fromEntries(Object.entries(entries).map(([id, secret]) => [id, {
    secret, allowedGrantTypes: ['client_credentials'], allowedScopes: ['read'],
}])));

let server;

before(async() => {
    server = express().use('/oauth', oauthRouter()).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
});

after(async() => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
    delete process.env.OAUTH_CLIENTS;
    delete process.env.OAUTH_CLIENT_SECRET;
    delete process.env.OAUTH_DISABLED;
});

async function tokenStatus(id, secret) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/oauth/access`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` },
        body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'read' }),
    });
    return res.status;
}

function warnings() {
    const entries = [];
    const add = (level) => (entry) => entries.push({ level, ...(typeof entry === 'string' ? { msg: entry } : entry) });
    warnAboutInsecureOAuth({ warn: add('warn'), error: add('error') });
    return entries;
}

for (const value of [undefined, '', '{}']) {
    test(`the built-in client is active with OAUTH_CLIENTS=${value}`, async() => {
        if (value !== undefined) process.env.OAUTH_CLIENTS = value;
        process.env.OAUTH_CLIENT_SECRET = 'own-secret';
        assert.equal(await tokenStatus(DEFAULT_ID, 'own-secret'), 200);
        assert.equal(await tokenStatus(DEFAULT_ID, DEFAULT_SECRET), 401);
    });
}

test('the built-in client is disabled when OAUTH_CLIENTS defines a client', async() => {
    process.env.OAUTH_CLIENTS = clients({ dashboard: 'abc' });
    assert.equal(await tokenStatus('dashboard', 'abc'), 200);
    assert.equal(await tokenStatus(DEFAULT_ID, DEFAULT_SECRET), 401);
});

test('knx-default-client can be defined in OAUTH_CLIENTS', async() => {
    process.env.OAUTH_CLIENTS = clients({ dashboard: 'abc', [DEFAULT_ID]: 'xyz' });
    assert.equal(await tokenStatus(DEFAULT_ID, 'xyz'), 200);
});

test('names of object properties are not clients', async() => {
    assert.equal(await tokenStatus('constructor', 'x'), 401);
});

test('a missing, empty or default secret of the built-in client is reported', () => {
    for (const secret of [undefined, '', DEFAULT_SECRET]) {
        if (secret === undefined) delete process.env.OAUTH_CLIENT_SECRET;
        else process.env.OAUTH_CLIENT_SECRET = secret;
        assert.deepEqual(warnings().map(w => [w.level, w.clientId]), [['warn', DEFAULT_ID]]);
    }
});

test('own secrets cause no warning', () => {
    process.env.OAUTH_CLIENT_SECRET = 'own-secret';
    assert.deepEqual(warnings(), []);
});

test('only insecure clients in OAUTH_CLIENTS are reported, without their secrets', () => {
    process.env.OAUTH_CLIENTS = clients({ good: 'own-secret', bad: DEFAULT_SECRET, empty: '' });
    const result = warnings();
    assert.deepEqual(result.map(w => w.clientId), ['bad', 'empty']);
    assert.doesNotMatch(JSON.stringify(result), /own-secret/);
});

test('invalid JSON is reported without quoting the value and does not throw', () => {
    process.env.OAUTH_CLIENTS = 'top-secret-value';
    const result = warnings();
    assert.equal(result[0].level, 'error');
    assert.doesNotMatch(JSON.stringify(result), /top-secret/);
});

test('OAUTH_DISABLED=true causes one warning, independent of the client secrets', () => {
    process.env.OAUTH_DISABLED = 'true';
    const result = warnings();
    assert.equal(result.length, 1);
    assert.equal(result[0].level, 'warn');
    assert.match(result[0].msg, /OAUTH_DISABLED=true/);
});

test('OAUTH_DISABLED=false causes no warning', () => {
    process.env.OAUTH_DISABLED = 'false';
    process.env.OAUTH_CLIENT_SECRET = 'own-secret';
    assert.deepEqual(warnings(), []);
});

test('env.example enables the token validation', async() => {
    const example = await readFile(new URL('../../env.example', import.meta.url), 'utf8');
    assert.match(example, /^OAUTH_DISABLED=false\r?$/m);
});
