// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Device attributes of the API (#123): specified names, namespaced vendor attributes, no empty members

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const { GraphBuilder } = await import('../../src/semantic/graph-builder.js');
const { toDeviceResource } = await import('../../src/api/routes/helpers/knx-iot-transform.js');

const TTL = `
@prefix prj:  <http://example.org/project#> .
@prefix core: <http://schema.knx.org/2023/en50090-6-2/core#> .
@prefix loc:  <http://schema.knx.org/2023/en50090-6-2/loc#> .
@prefix knx:  <http://schema.knx.org/2020/ontology/knx#> .
@prefix dct:  <http://purl.org/dc/terms/> .
@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .

prj:P-1  loc:hasBuilding prj:BP-1 .
prj:BP-1 dct:title "Haus"; loc:containsEquipment prj:DI-1, prj:DI-2 .

prj:DI-1 a core:Device; dct:title "Aktor"; dct:description "Schaltaktor";
    knx:individualAddress "1.1.5"; core:serialNumber "AB12"; core:state "Loaded";
    core:lastDownloaded "2026-12-01T10:00:00Z"; core:lastModified "2026-11-30T09:00:00Z";
    core:hasProduct prj:PR-1 .
prj:PR-1 core:manufacturer "ACME"; core:orderNumber "ACT-4"; core:mediaType "TP" .
prj:DI-2 a core:Device; dct:title "Leer" .
`;

async function buildDevices(ttl) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttl-'));
    try {
        const file = path.join(dir, 'export.ttl');
        fs.writeFileSync(file, ttl);
        return (await new GraphBuilder().buildFromTTL(file)).devices;
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('a device returns the specified attributes and namespaced vendor attributes', async() => {
    const devices = await buildDevices(TTL);
    const { attributes } = toDeviceResource(devices.find(d => d.id === 'DI-1'));

    assert.deepEqual(attributes, {
        title: 'Aktor',
        description: 'Schaltaktor',
        manufacturer: 'ACME',
        orderNumber: 'ACT-4',
        serialNumber: 'AB12',
        individualAddress: '1.1.5',
        physAddr: '1.1.5',
        lastModified: '2026-11-30T09:00:00Z',
        lastDownloaded: '2026-12-01T10:00:00Z',
        'core:mediaType': 'TP',
        'core:state': 'Loaded',
    });
});

test('members without information are omitted', async() => {
    const devices = await buildDevices(TTL);
    const { attributes } = toDeviceResource(devices.find(d => d.id === 'DI-2'));

    assert.deepEqual(attributes, { title: 'Leer' });
});
