// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Devices and functions of a location (#119, #122): ids, relationships, routes, re-import

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.OAUTH_CLIENTS = JSON.stringify({
    'test-client': { secret: 'test-secret', allowedGrantTypes: ['client_credentials'], allowedScopes: ['read'] },
});
const { GraphBuilder } = await import('../../src/semantic/graph-builder.js');
const { ResourceStore } = await import('../../src/semantic/resource-store.js');
const { RestAPI } = await import('../../src/api/rest-api.js');

const PREFIXES = `
@prefix prj:  <http://example.org/project#> .
@prefix core: <http://schema.knx.org/2023/en50090-6-2/core#> .
@prefix loc:  <http://schema.knx.org/2023/en50090-6-2/loc#> .
@prefix knx:  <http://schema.knx.org/2020/ontology/knx#> .
@prefix dct:  <http://purl.org/dc/terms/> .
`;

// Two rooms "Bad" on one floor, two rooms "Treppe" on different floors, one device
// directly on a floor, one on the building, and functions with and without a space.
const TTL = `${PREFIXES}
prj:P-1  loc:hasBuilding prj:BP-1 .
prj:BP-1 dct:title "Haus"; loc:hasFloor prj:BP-2, prj:BP-3; loc:containsEquipment prj:DI-5 .
prj:BP-2 dct:title "EG"; loc:hasRoom prj:BP-4, prj:BP-5, prj:BP-6; loc:containsEquipment prj:DI-4 .
prj:BP-3 dct:title "OG"; loc:hasRoom prj:BP-7 .
prj:BP-4 dct:title "Bad"; loc:containsEquipment prj:DI-1 .
prj:BP-5 dct:title "Bad"; loc:containsEquipment prj:DI-2 .
prj:BP-6 dct:title "Treppe"; loc:containsEquipment prj:DI-3; loc:hasApplicationFunction prj:F-1, prj:F-3 .
prj:BP-7 dct:title "Treppe"; loc:hasApplicationFunction prj:F-2 .

prj:DI-1 a core:Device; dct:title "Aktor Bad 1" .
prj:DI-2 a core:Device; dct:title "Aktor Bad 2" .
prj:DI-3 a core:Device; dct:title "Aktor Treppe EG" .
prj:DI-4 a core:Device; dct:title "Aktor Etage" .
prj:DI-5 a core:Device; dct:title "Aktor Haus" .

prj:GA-1 knx:groupAddress 2561; dct:title "Bad 1"; core:groups prj:DI-1 .
prj:GA-2 knx:groupAddress 2562; dct:title "Bad 2"; core:groups prj:DI-2 .

prj:F-1 a core:ApplicationFunction; dct:title "Licht Treppe EG"; knx:hasFunctionPoint prj:GA-1 .
prj:F-2 a core:ApplicationFunction; dct:title "Licht Treppe OG"; knx:hasFunctionPoint prj:GA-2 .
prj:F-3 a core:ApplicationFunction; dct:title "Ohne Funktionspunkt" .
prj:F-4 a core:ApplicationFunction; dct:title "Ohne Raum"; knx:hasFunctionPoint prj:GA-2 .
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

const related = (graph, subject, predicate) => graph.relationships
    .filter(r => r.subject === subject && r.predicate === predicate)
    .map(r => r.object)
    .sort();

test('rooms get the ETS identifier as id, so equal names stay separate', async() => {
    const graph = await buildGraph(TTL);
    const rooms = graph.locations.filter(l => l.subtype === 'room');

    assert.deepEqual(rooms.map(r => r.id).sort(), ['BP-4', 'BP-5', 'BP-6', 'BP-7']);
    assert.deepEqual(related(graph, 'BP-4', 'containsDevice'), ['DI-1']);
    assert.deepEqual(related(graph, 'BP-5', 'containsDevice'), ['DI-2']);
    assert.equal(graph.locations.find(l => l.id === 'BP-4').deviceCount, 1);
    assert.equal(graph.locations.find(l => l.id === 'BP-6').parentId, 'BP-2');
    assert.equal(graph.locations.find(l => l.id === 'BP-7').parentId, 'BP-3');
});

test('group addresses are counted per room, not per room name', async() => {
    const graph = await buildGraph(TTL);
    const gaCount = id => graph.locations.find(l => l.id === id).gaCount;

    assert.equal(gaCount('BP-4'), 1);
    assert.equal(gaCount('BP-5'), 1);
    assert.equal(gaCount('BP-6'), 0);
});

test('devices assigned to a floor or building belong to that location', async() => {
    const graph = await buildGraph(TTL);

    assert.deepEqual(related(graph, 'BP-2', 'containsDevice'), ['DI-4']);
    assert.deepEqual(related(graph, 'BP-1', 'containsDevice'), ['DI-5']);
});

test('functions are assigned to their space; functions without function points are left out', async() => {
    const graph = await buildGraph(TTL);

    assert.deepEqual(related(graph, 'BP-6', 'containsFunction'), ['F-1']);
    assert.deepEqual(related(graph, 'BP-7', 'containsFunction'), ['F-2']);
    assert.ok(!graph.relationships.some(r => r.predicate === 'containsFunction' && r.object === 'F-3'));
    assert.ok(!graph.relationships.some(r => r.predicate === 'containsFunction' && r.object === 'F-4'));
});

test('without ETS identifiers the ids fall back to the names', () => {
    const builder = new GraphBuilder();
    const topology = {
        buildings: [{ name: 'Haus', floors: [{ name: 'EG', rooms: [{ name: 'Küche', devices: [], groupAddresses: [] }] }] }],
    };

    assert.deepEqual(builder.buildLocations(topology).map(l => l.id), ['haus', 'haus_eg', 'haus_eg_kueche']);
});

// ── Routes ────────────────────────────────────────────────────────────────────

function engineFor(graph) {
    const byId = new Map([...graph.locations, ...graph.devices, ...graph.functions].map(r => [r.id, r]));
    const targets = (subject, predicate) => graph.relationships
        .filter(r => r.subject === subject && r.predicate === predicate)
        .map(r => byId.get(r.object));
    return {
        resourceStore: { getResourcesByType: async type => [...byId.values()].filter(r => r.type === type) },
        getAllApplicationFunctions: async() => graph.functions,
        getLocationDevices: async id => targets(id, 'containsDevice'),
        getFunctionLocation: async id => {
            const rel = graph.relationships.find(r => r.predicate === 'containsFunction' && r.object === id);
            return rel ? byId.get(rel.subject) : null;
        },
    };
}

async function withApi(semanticEngine, fn) {
    const db = { query: async() => ({ rows: [{ '?column?': 1 }] }) };
    const api = new RestAPI({}, db, semanticEngine, { isConnected: true, connectionChangedAt: new Date() });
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
        return await fn(async p => {
            const res = await fetch(base + p, {
                headers: { Accept: 'application/vnd.api+json', Authorization: `Bearer ${access_token}` },
            });
            return { status: res.status, json: await res.json() };
        });
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

test('GET /locations/{id}/devices returns the devices of exactly that room', async() => {
    const graph = await buildGraph(TTL);

    await withApi(engineFor(graph), async get => {
        const titles = async id => {
            const res = await get(`/api/v2/locations/${id}/devices`);
            assert.equal(res.status, 200);
            return res.json.data.map(d => d.attributes.title);
        };

        assert.deepEqual(await titles('BP-4'), ['Aktor Bad 1']);
        assert.deepEqual(await titles('BP-5'), ['Aktor Bad 2']);
        assert.deepEqual(await titles('BP-2'), ['Aktor Etage']);
        assert.deepEqual(await titles('BP-7'), []);
    });
});

test('GET /functions/{id}/location returns the assigned location or null', async() => {
    const graph = await buildGraph(TTL);

    await withApi(engineFor(graph), async get => {
        const assigned = await get('/api/v2/functions/F-1/location');
        assert.equal(assigned.status, 200);
        assert.equal(assigned.json.data.attributes.title, 'Treppe');
        assert.equal(assigned.json.data.meta.internalId, 'BP-6');

        const unassigned = await get('/api/v2/functions/F-4/location');
        assert.equal(unassigned.status, 200);
        assert.equal(unassigned.json.data, null);
    });
});

// ── Re-import ─────────────────────────────────────────────────────────────────

// In-memory stand-in for the three statements storeGraph issues
function fakeDb() {
    const resources = new Map();
    const relationships = new Map();
    const txn = {
        query: async(sql, params = []) => {
            const text = sql.replace(/\s+/g, ' ').trim();
            if (text.startsWith('DELETE FROM semantic_relationships')) {
                relationships.clear();
            } else if (text.startsWith('DELETE FROM semantic_resources')) {
                for (const [id, row] of resources) {
                    if (row.type === 'location' && !params[0].includes(id)) resources.delete(id);
                }
            } else if (text.startsWith('INSERT INTO semantic_resources')) {
                resources.set(params[0], { type: params[1], resource: JSON.parse(params[2]) });
            } else if (text.startsWith('INSERT INTO semantic_relationships')) {
                relationships.set(params.join('|'), params);
            } else {
                throw new Error(`unexpected statement: ${text}`);
            }
        },
        commit: async() => {},
        rollback: async() => {},
    };
    return {
        db: { beginTransaction: async() => txn },
        locationIds: () => [...resources].filter(([, r]) => r.type === 'location').map(([id]) => id).sort(),
        targets: (subject, predicate) => [...relationships.values()]
            .filter(([s, p]) => s === subject && p === predicate).map(([, , o]) => o).sort(),
    };
}

test('re-import replaces the relationships and drops locations that are gone', async() => {
    const fake = fakeDb();
    const store = new ResourceStore(fake.db);

    await store.storeGraph(await buildGraph(TTL));
    assert.deepEqual(fake.targets('BP-4', 'containsDevice'), ['DI-1']);
    assert.deepEqual(fake.locationIds(), ['BP-1', 'BP-2', 'BP-3', 'BP-4', 'BP-5', 'BP-6', 'BP-7']);

    // ETS export after the change: DI-1 moved from BP-4 to BP-5, room BP-7 is deleted
    const changed = TTL
        .replace('prj:BP-4 dct:title "Bad"; loc:containsEquipment prj:DI-1 .', 'prj:BP-4 dct:title "Bad" .')
        .replace('loc:containsEquipment prj:DI-2 .', 'loc:containsEquipment prj:DI-1, prj:DI-2 .')
        .replace('loc:hasFloor prj:BP-2, prj:BP-3;', 'loc:hasFloor prj:BP-2;')
        .replace('prj:BP-3 dct:title "OG"; loc:hasRoom prj:BP-7 .', '')
        .replace('prj:BP-7 dct:title "Treppe"; loc:hasApplicationFunction prj:F-2 .', '');
    await store.storeGraph(await buildGraph(changed));

    assert.deepEqual(fake.targets('BP-4', 'containsDevice'), []);
    assert.deepEqual(fake.targets('BP-5', 'containsDevice'), ['DI-1', 'DI-2']);
    assert.deepEqual(fake.targets('BP-7', 'containsFunction'), []);
    assert.deepEqual(fake.locationIds(), ['BP-1', 'BP-2', 'BP-4', 'BP-5', 'BP-6']);
});

test('rooms without an ETS identifier (blank nodes) keep their devices and fall back to name ids', async() => {
    const graph = await buildGraph(`${PREFIXES}
prj:P-1  loc:hasBuilding prj:BP-1 .
prj:BP-1 dct:title "Haus"; loc:hasFloor prj:BP-2 .
prj:BP-2 dct:title "EG"; loc:hasRoom [ dct:title "Flur"; loc:containsEquipment prj:DI-1; loc:hasApplicationFunction prj:F-1 ] .
prj:DI-1 a core:Device; dct:title "Aktor" .
prj:GA-1 knx:groupAddress 2561; core:groups prj:DI-1 .
prj:F-1 a core:ApplicationFunction; dct:title "Licht"; knx:hasFunctionPoint prj:GA-1 .
`);

    const room = graph.locations.find(l => l.subtype === 'room');
    assert.equal(room.id, 'BP-2_flur');
    assert.equal(room.deviceCount, 1);
    assert.equal(room.gaCount, 1);
    assert.deepEqual(related(graph, 'BP-2_flur', 'containsDevice'), ['DI-1']);
    assert.deepEqual(related(graph, 'BP-2_flur', 'containsFunction'), ['F-1']);
});

