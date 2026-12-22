// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Relationship routes and links (#120, #121): missing routes, primary device, specified names

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.OAUTH_CLIENTS = JSON.stringify({
    'test-client': { secret: 'test-secret', allowedGrantTypes: ['client_credentials'], allowedScopes: ['read'] },
});
const { GraphBuilder } = await import('../../src/semantic/graph-builder.js');
const { SemanticEngine } = await import('../../src/semantic/semantic-engine.js');
const { RestAPI } = await import('../../src/api/rest-api.js');
const { stableUuid } = await import('../../src/api/routes/helpers/knx-iot-uuid.js');

// GA-1 is connected to four devices; the export lists them in no useful order.
// DI-9 has no individual address, DI-3 is in area 10, DI-4 has no location.
const TTL = `
@prefix prj:  <http://example.org/project#> .
@prefix core: <http://schema.knx.org/2023/en50090-6-2/core#> .
@prefix loc:  <http://schema.knx.org/2023/en50090-6-2/loc#> .
@prefix knx:  <http://schema.knx.org/2020/ontology/knx#> .
@prefix dct:  <http://purl.org/dc/terms/> .

prj:P-1  loc:hasBuilding prj:BP-1 .
prj:BP-1 dct:title "Haus"; loc:hasFloor prj:BP-2 .
prj:BP-2 dct:title "EG"; loc:hasRoom prj:BP-3; loc:containsEquipment prj:DI-2 .
prj:BP-3 dct:title "Bad"; loc:containsEquipment prj:DI-1, prj:DI-3, prj:DI-9; loc:hasApplicationFunction prj:F-1 .

prj:DI-9 a core:Device; dct:title "Ohne Adresse" .
prj:DI-3 a core:Device; dct:title "Bereich 10"; knx:individualAddress "10.1.1" .
prj:DI-1 a core:Device; dct:title "Taster"; knx:individualAddress "1.1.10" .
prj:DI-2 a core:Device; dct:title "Aktor"; knx:individualAddress "1.1.9" .
prj:DI-4 a core:Device; dct:title "Ohne Raum"; knx:individualAddress "1.1.20" .

prj:GA-1 knx:groupAddress 2561; dct:title "Licht"; core:groups prj:DI-9, prj:DI-3, prj:DI-1, prj:DI-2 .
prj:GA-2 knx:groupAddress 2562; dct:title "Status"; core:groups prj:DI-1 .
prj:GA-3 knx:groupAddress 2563; dct:title "Ohne Gerät" .

prj:F-1 a core:ApplicationFunction; dct:title "Licht Bad"; knx:hasFunctionPoint prj:GA-1 .
prj:F-2 a core:ApplicationFunction; dct:title "Zentral"; knx:hasFunctionPoint prj:GA-1, prj:GA-2 .
`;

async function buildGraph(ttl) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttl-'));
    try {
        const file = path.join(dir, 'export.ttl');
        fs.writeFileSync(file, ttl);
        return await new GraphBuilder().buildFromTTL(file);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// Real engine and mapper on an in-memory resource store
async function createEngine(graph) {
    const mappings = [];
    const stateEngine = {
        registerDatapoint: async(ga, mapping) => mappings.push({ ...mapping, ga }),
        getDatapointMappings: async() => mappings,
        getAllStates: async() => [],
    };
    const engine = new SemanticEngine({}, stateEngine);
    engine.stateEngine = stateEngine;

    const all = new Map(
        [...graph.locations, ...graph.devices, ...graph.functions, ...graph.groupAddresses].map(r => [r.id, r]),
    );
    const rels = (match) => graph.relationships.filter(r => Object.entries(match).every(([k, v]) => r[k] === v));
    Object.assign(engine.resourceStore, {
        getResource: async id => all.get(id) ?? null,
        getResourcesByType: async type => [...all.values()].filter(r => r.type === type),
        getRelatedResources: async(subject, predicate, type) =>
            rels({ subject, predicate }).map(r => all.get(r.object)).filter(r => r?.type === type),
        getRelatedSubject: async(object, predicate, type) =>
            rels({ object, predicate }).map(r => all.get(r.subject)).find(r => r?.type === type) ?? null,
        getRelatedSubjectIds: async(object, predicate) => rels({ object, predicate }).map(r => r.subject),
        getApplicationFunctions: async() => graph.functions.map(fn => ({
            ...fn, groupAddressUris: rels({ subject: fn.id, predicate: 'hasGroupAddress' }).map(r => r.object),
        })),
    });
    for (const ga of graph.groupAddresses) await engine.semanticMapper.mapGroupAddress(ga);
    return engine;
}

async function withApi(fn) {
    const engine = await createEngine(await buildGraph(TTL));
    const db = { query: async() => ({ rows: [] }) };
    const api = new RestAPI(engine.stateEngine, db, engine, { isConnected: true, connectionChangedAt: new Date() });
    const server = api.app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const tokenRes = await fetch(`${base}/oauth/access`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                grant_type: 'client_credentials', client_id: 'test-client', client_secret: 'test-secret', scope: 'read',
            }).toString(),
        });
        const { access_token } = await tokenRes.json();
        await fn(async p => {
            const res = await fetch(`${base}/api/v2${p}`, {
                headers: { Accept: 'application/vnd.api+json', Authorization: `Bearer ${access_token}` },
            });
            return { status: res.status, json: await res.json() };
        });
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

const titles = res => res.json.data.map(d => d.attributes.title).sort();

test('connected devices are sorted by individual address, devices without address last', async() => {
    const graph = await buildGraph(TTL);
    const ga = graph.groupAddresses.find(g => g.id === 'GA-1');

    assert.deepEqual(ga.connectedDevices.map(d => d.deviceId), ['DI-2', 'DI-1', 'DI-3', 'DI-9']);
});

test('GET /datapoints/{id}/device returns the primary device or null', async() => {
    await withApi(async get => {
        const primary = await get(`/datapoints/${stableUuid('GA-1')}/device`);
        assert.equal(primary.status, 200);
        assert.equal(primary.json.data.type, 'device');
        assert.equal(primary.json.data.attributes.individualAddress, '1.1.9');

        // the same device as the vendor filter uses
        const filtered = await get(`/datapoints?filter[deviceId]=${primary.json.data.id}`);
        assert.deepEqual(titles(filtered), ['Licht']);

        const none = await get(`/datapoints/${stableUuid('GA-3')}/device`);
        assert.equal(none.status, 200);
        assert.equal(none.json.data, null);
    });
});

test('GET /devices/{id}/datapoints returns every connected datapoint', async() => {
    await withApi(async get => {
        const id = stableUuid('DI-1');
        const all = await get(`/devices/${id}/datapoints`);
        assert.equal(all.status, 200);
        assert.deepEqual(titles(all), ['Licht', 'Status']);
        assert.deepEqual(all.json.meta.collection, { number: 0, size: 100, total: 2 });

        // GA-1 has another primary device
        assert.deepEqual(titles(await get(`/datapoints?filter[deviceId]=${id}`)), ['Status']);

        const page = await get(`/devices/${id}/datapoints?page[number]=1&page[size]=1`);
        assert.equal(page.json.data.length, 1);
        assert.deepEqual(page.json.meta.collection, { number: 1, size: 1, total: 2 });
        assert.deepEqual(titles(await get(`/devices/${id}/datapoints?filter[title]=Licht`)), ['Licht']);
        assert.deepEqual(titles(await get(`/devices/${stableUuid('DI-4')}/datapoints`)), []);
    });
});

test('GET /devices/{id}/location returns the location or null', async() => {
    await withApi(async get => {
        const title = async id => (await get(`/devices/${stableUuid(id)}/location`)).json.data?.attributes.title ?? null;

        assert.equal(await title('DI-1'), 'Bad');
        assert.equal(await title('DI-2'), 'EG');

        const none = await get(`/devices/${stableUuid('DI-4')}/location`);
        assert.equal(none.status, 200);
        assert.equal(none.json.data, null);
    });
});

test('functions of a datapoint and of a location', async() => {
    await withApi(async get => {
        assert.deepEqual(titles(await get(`/datapoints/${stableUuid('GA-1')}/functions`)), ['Licht Bad', 'Zentral']);
        assert.deepEqual(titles(await get(`/datapoints/${stableUuid('GA-2')}/functions`)), ['Zentral']);
        assert.deepEqual(titles(await get(`/datapoints/${stableUuid('GA-3')}/functions`)), []);

        const room = await get(`/locations/${stableUuid('BP-3')}/functions`);
        assert.deepEqual(titles(room), ['Licht Bad']);
        assert.equal(room.json.data[0].meta.groupAddressCount, 1);
        assert.equal(room.json.meta.collection.total, 1);
        assert.deepEqual(titles(await get(`/locations/${stableUuid('BP-2')}/functions`)), []);
    });
});

test('unknown ids answer 404', async() => {
    await withApi(async get => {
        for (const p of [
            '/devices/x/location', '/devices/x/datapoints',
            '/datapoints/x/device', '/datapoints/x/functions', '/locations/x/functions',
        ]) {
            const res = await get(p);
            assert.equal(res.status, 404, p);
            assert.match(res.json.errors[0].detail, / x not found$/, p);
        }
    });
});

test('relationships carry the specified names and every link leads to a route', async() => {
    const expected = {
        devices: ['deviceDatapoints', 'deviceLocation'],
        datapoints: ['datapointDevice', 'datapointFunctions'],
        locations: ['childLocations', 'locationDevices', 'locationFunctions', 'parentLocation'],
        functions: ['functionDatapoints', 'functionLocation'],
    };
    await withApi(async get => {
        for (const [collection, names] of Object.entries(expected)) {
            const { json } = await get(`/${collection}`);
            assert.ok(json.data.length > 0, collection);
            for (const { id, relationships } of json.data) {
                assert.deepEqual(Object.keys(relationships).sort(), names);
                for (const { links } of Object.values(relationships)) {
                    assert.ok(links.related.startsWith(`/${collection}/${id}/`), links.related);
                    assert.equal((await get(links.related)).status, 200, links.related);
                }
            }
        }
    });
});
