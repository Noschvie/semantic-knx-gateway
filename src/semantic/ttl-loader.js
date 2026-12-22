// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import fs from 'fs';
import fsAsync from 'fs/promises';
import rdf from 'rdf-ext';
import Parser from '@rdfjs/parser-n3';
import { createLogger } from '../utils/logger.js';

const KNX = rdf.namespace('http://schema.knx.org/2020/ontology/knx#');
const RDFS = rdf.namespace('http://www.w3.org/2000/01/rdf-schema#');
const RDF = rdf.namespace('http://www.w3.org/1999/02/22-rdf-syntax-ns#');
const DC = rdf.namespace('http://purl.org/dc/terms/');
const CORE = rdf.namespace('http://schema.knx.org/2023/en50090-6-2/core#');
const LOC = rdf.namespace('http://schema.knx.org/2023/en50090-6-2/loc#');

export class TTLLoader {
    constructor() {
        this.logger = createLogger('TTLLoader');
    }

    // Address Conversion

    /**
     * Normalizes physical address from various formats (hex, dot-notation, invalid)
     * Handles mixed formats commonly found in ETS exports:
     * - Hex format: "116A" → "1.1.26"
     * - Already converted: "1.1.26" → "1.1.26" (pass-through)
     * - Invalid formats like "1.1.-" → null (skip device)
     *
     * @param {string} addr - Address in any format
     * @returns {string|null} Normalized address (X.X.XXX) or null if invalid
     */
    #normalizePhysAddress(addr) {
        if (!addr) return null;

        addr = String(addr).trim();

        // Check if already in dot notation (X.X.XXX)
        if (/^\d+\.\d+\.\d+$/.test(addr)) {
            const parts = addr.split('.').map(Number);
            // Validate ranges: area (0-15), line (0-15), device (0-255)
            if (parts[0] <= 15 && parts[1] <= 15 && parts[2] <= 255) {
                return addr;
            }
            return null;
        }

        // Skip invalid patterns like "1.1.-"
        if (addr.includes('-')) {
            return null;
        }

        // Try hex format (4 hex digits, e.g. "116A")
        if (/^[0-9A-Fa-f]{4}$/.test(addr)) {
            const n = parseInt(addr, 16);
            if (isNaN(n)) return null;
            return `${(n >> 12) & 0x0f}.${(n >> 8) & 0x0f}.${n & 0xff}`;
        }

        // Try hex with 0x prefix
        if (/^0x[0-9A-Fa-f]{4}$/i.test(addr)) {
            const n = parseInt(addr, 16);
            if (isNaN(n)) return null;
            return `${(n >> 12) & 0x0f}.${(n >> 8) & 0x0f}.${n & 0xff}`;
        }

        return null;
    }

    /**
     * Converts a decimal address to a group address in format XX/X/XXX
     * @param {string|number} dec - Decimal address
     * @returns {string} Group address
     */
    #toGroupAddress(dec) {
        const n = parseInt(dec);
        return `${(n >> 11) & 0x1f}/${(n >> 8) & 0x07}/${n & 0xff}`;
    }

    /**
     * Sorts physical addresses in ascending order
     * @param {string} a - First address
     * @param {string} b - Second address
     * @returns {number} Sort value
     */
    #sortPhys(a, b) {
        // Devices without an address go last (areas and lines go up to 15)
        const pa = (a || '99.99.999').split('.').map(Number);
        const pb = (b || '99.99.999').split('.').map(Number);
        return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
    }

    // Helper Functions

    /**
     * Extracts a label from the dataset for a node
     * @param {Object} dataset - RDF Dataset
     * @param {Object} node - RDF Node
     * @returns {string} Label
     */
    #getLabel(dataset, node) {
        return (
            [...dataset.match(node, DC.title)][0]?.object?.value ||
            [...dataset.match(node, RDFS.label)][0]?.object?.value ||
            [...dataset.match(node, KNX.label)][0]?.object?.value ||
            node.value.split('#').pop()
        );
    }

    /**
     * Extracts device information from the dataset
     * @param {Object} dataset - RDF Dataset
     * @param {Object} device - Device Node
     * @returns {Object} Device Info Object
     */
    #getDeviceInfo(dataset, device) {
        const hexAddr = [...dataset.match(device, KNX.individualAddress)][0]?.object?.value;
        const productUri = [...dataset.match(device, CORE.hasProduct)][0]?.object?.value;

        let manufacturer = '';
        let orderNumber = '';
        let mediaType = '';

        if (productUri) {
            const prod = rdf.namedNode(productUri);
            manufacturer = [...dataset.match(prod, CORE.manufacturer)][0]?.object?.value ?? '';
            orderNumber = [...dataset.match(prod, CORE.orderNumber)][0]?.object?.value ?? '';
            mediaType = [...dataset.match(prod, CORE.mediaType)][0]?.object?.value ?? '';
        }

        return {
            uri: device.value.split('#').pop(),
            label: [...dataset.match(device, DC.title)][0]?.object?.value ?? this.#getLabel(dataset, device),
            description: [...dataset.match(device, DC.description)][0]?.object?.value ?? '',
            physAddr: hexAddr ? this.#normalizePhysAddress(hexAddr) : null,
            serial: [...dataset.match(device, CORE.serialNumber)][0]?.object?.value ?? '',
            state: [...dataset.match(device, CORE.state)][0]?.object?.value ?? '',
            lastDownloaded: [...dataset.match(device, CORE.lastDownloaded)][0]?.object?.value ?? '',
            lastModified: [...dataset.match(device, CORE.lastModified)][0]?.object?.value
                ?? [...dataset.match(device, DC.modified)][0]?.object?.value ?? '',
            manufacturer,
            orderNumber,
            mediaType,
        };
    }

    /**
     * Extracts device ID from URI
     * @param {string} uri - URI String
     * @returns {string|null} Device ID or null
     */
    #extractDeviceId(uri) {
        const m = uri.match(/DI-\d+/);
        return m ? m[0] : null;
    }

    /**
     * Identity of a space (building, floor or room): the ETS identifier from the
     * node URI (e.g. "BP-6"), which is unique within the project - unlike the name.
     * @param {Object} dataset - RDF Dataset
     * @param {Object} node - Space node
     * @returns {{id: (string|null), uri: (string|null), name: string}}
     */
    #spaceIdentity(dataset, node) {
        const isNamed = node.termType === 'NamedNode';
        return {
            id: isNamed ? node.value.split('#').pop() : null,
            uri: isNamed ? node.value : null,
            name: this.#getLabel(dataset, node),
        };
    }

    /**
     * Ids of the application functions assigned to a space (loc:hasApplicationFunction).
     * @param {Object} dataset - RDF Dataset
     * @param {Object} node - Space node
     * @returns {string[]} Function ids
     */
    #spaceFunctions(dataset, node) {
        return [...dataset.match(node, LOC.hasApplicationFunction)].map((q) => q.object.value.split('#').pop());
    }

    /**
     * Collects the devices a space contains (loc:containsEquipment) and records the
     * location context of each device in the deviceMap.
     * @param {Object} dataset - RDF Dataset
     * @param {Object} space - Space node
     * @param {Map} deviceMap - Device map, updated with the context
     * @param {Object} context - Location context (room, roomKey, floor, building)
     * @returns {Array} Devices sorted by physical address
     */
    #collectDevices(dataset, space, deviceMap, context) {
        const devices = [];

        for (const eQuad of dataset.match(space, LOC.containsEquipment)) {
            const deviceUri = eQuad.object.value.split('#').pop();
            if (!deviceMap.has(deviceUri)) continue;

            const info = deviceMap.get(deviceUri);
            devices.push(info);
            deviceMap.set(info.uri, { ...info, ...context });
            this.logger.debug(`  Device in "${context.room ?? context.floor ?? context.building}": "${info.label}" (${info.uri})`);
        }

        return devices.sort((a, b) => this.#sortPhys(a.physAddr, b.physAddr));
    }

    /**
     * Rooms/spaces directly below a floor or building (hasRoom, hasSpace), deduplicated.
     * The RDF terms are kept as they are: blank nodes must not be turned into named nodes.
     * @param {Object} dataset - RDF Dataset
     * @param {Object} parent - Floor or building node
     * @returns {Object[]} Room nodes
     */
    #childSpaces(dataset, parent) {
        const rooms = new Map();
        for (const predicate of [LOC.hasRoom, LOC.hasSpace]) {
            for (const q of dataset.match(parent, predicate)) {
                rooms.set(q.object.value, q.object);
            }
        }
        return [...rooms.values()];
    }

    /**
     * Builds the entries of the rooms/spaces below a floor, building or room, recursively.
     * Every space is read once (seen), so a space listed under two parents or a
     * cycle in a malformed export cannot duplicate or loop.
     * @param {Object} dataset - RDF Dataset
     * @param {Object} parent - Floor, building or room node
     * @param {Map} deviceMap - Device map, updated with the location context
     * @param {string} floorName - Name of the floor the spaces belong to
     * @param {string} buildingName - Name of the building
     * @param {Set<string>} seen - Values of the nodes read already
     * @returns {Object[]} Room entries sorted by name
     */
    #buildRoomEntries(dataset, parent, deviceMap, floorName, buildingName, seen) {
        const entries = [];

        for (const room of this.#childSpaces(dataset, parent)) {
            if (seen.has(room.value)) continue;
            seen.add(room.value);

            const roomEntry = {
                ...this.#spaceIdentity(dataset, room),
                // Distinguishes rooms without an ETS identifier (blank nodes) when counting group addresses
                key: room.value,
                devices: [],
                functions: this.#spaceFunctions(dataset, room),
                groupAddresses: [],
                rooms: [],
            };

            roomEntry.devices = this.#collectDevices(dataset, room, deviceMap, {
                room: roomEntry.name,
                roomKey: roomEntry.key,
                floor: floorName,
                building: buildingName,
            });
            roomEntry.rooms = this.#buildRoomEntries(dataset, room, deviceMap, floorName, buildingName, seen);

            entries.push(roomEntry);
        }

        return entries.sort((a, b) => a.name.localeCompare(b.name));
    }

    // Load Dataset

    /**
     * Loads a TTL file as a rdf-ext dataset.
     * More stable than for-await streaming - resolves cleanly via Promise.
     * @param {string} filePath - Path to TTL file
     * @returns {Promise<Object>} RDF Dataset
     */
    async #loadDataset(filePath) {
        await fsAsync.access(filePath);
        const stats = await fsAsync.stat(filePath);
        this.logger.info(`Loading TTL: ${filePath} (${(stats.size / 1024 / 1024).toFixed(1)} MB)`);

        const stream = fs.createReadStream(filePath);
        const parser = new Parser();
        const dataset = await rdf.dataset().import(parser.import(stream));

        this.logger.info(`✅ ${dataset.size} triples loaded`);
        return dataset;
    }

    // Public API

    /**
     * Returns a structured group-address list (backward compatibility).
     * @param {string} filePath - Path to TTL file
     * @returns {Promise<Array>} Array of group addresses
     */
    async loadTTL(filePath) {
        const dataset = await this.#loadDataset(filePath);
        const { groupAddresses } = await this.parse(dataset);
        this.logger.info(`✅ ${groupAddresses.length} group addresses resolved`);
        return groupAddresses;
    }

    /**
     * Returns complete topology and group addresses.
     * @param {string} filePath - Path to TTL file
     * @returns {Promise<Object>} Object with topology, groupAddresses, deviceMap
     */
    async loadTTLFull(filePath) {
        const dataset = await this.#loadDataset(filePath);
        return this.parse(dataset);
    }

    /**
     * Returns the raw RDF dataset (for external SPARQL-like queries).
     * @param {string} filePath - Path to TTL file
     * @returns {Promise<Object>} RDF Dataset
     */
    async loadTTLAsDataset(filePath) {
        return this.#loadDataset(filePath);
    }

    // ── Parsing ──────────────────────────────────────────────────────────────

    /**
     * Parses the RDF dataset and extracts topology and group addresses
     * @param {Object} dataset - RDF Dataset
     * @returns {Promise<Object>} Object with topology, groupAddresses, deviceMap
     */
    async parse(dataset) {
        const deviceMap = new Map(); // uri-Fragment → deviceInfo + room/floor context

        // ─── PHASE 1: Collect all Devices (regardless of hierarchy) ─────────────────
        this.logger.debug('Phase 1: Collecting all devices...');
        const allDevicesQuads = [...dataset.match(null, RDF.type, CORE.Device)];

        for (const dQuad of allDevicesQuads) {
            const device = dQuad.subject;
            const info = this.#getDeviceInfo(dataset, device);
            deviceMap.set(info.uri, info);
            this.logger.debug(`Collected device: "${info.label}" (${info.uri}) → physAddr: ${info.physAddr}, manufacturer: ${info.manufacturer}`);
        }

        this.logger.info(`Found ${deviceMap.size} total devices in TTL`);

        // ─── PHASE 2: Build Topology (Building → Floors → Rooms) ──────────────────
        this.logger.debug('Phase 2: Building topology...');

        // Topology
        const siteNode = [...dataset.match(null, LOC.hasBuilding)][0]?.subject;
        const siteLabel = siteNode ? this.#getLabel(dataset, siteNode) : 'Site';
        const topology = { site: siteLabel, buildings: [] };

        let buildingCount = 0, floorCount = 0, roomCount = 0;

        for (const bQuad of dataset.match(siteNode, LOC.hasBuilding)) {
            buildingCount++;
            const building = bQuad.object;
            const buildingEntry = {
                ...this.#spaceIdentity(dataset, building),
                devices: [],
                functions: this.#spaceFunctions(dataset, building),
                floors: [],
                rooms: [],
            };

            // Devices assigned directly to the building. Floors and rooms below
            // are processed afterwards, so a more specific assignment wins.
            buildingEntry.devices = this.#collectDevices(dataset, building, deviceMap, {
                building: buildingEntry.name,
            });

            // Try to get floors first
            const floorQuads = [...dataset.match(building, LOC.hasFloor)];

            // Floors and the building itself are never read as rooms, whatever
            // hasRoom/hasSpace lists below them
            const seen = new Set([building.value, ...floorQuads.map((q) => q.object.value)]);
            const spacesBefore = seen.size;

            if (floorQuads.length > 0) {
                // Structure: Building → hasFloor → Floor → hasRoom → (nested spaces)
                for (const fQuad of floorQuads) {
                    floorCount++;
                    const floor = fQuad.object;
                    const floorEntry = {
                        ...this.#spaceIdentity(dataset, floor),
                        devices: [],
                        functions: this.#spaceFunctions(dataset, floor),
                        rooms: [],
                    };

                    floorEntry.devices = this.#collectDevices(dataset, floor, deviceMap, {
                        floor: floorEntry.name,
                        building: buildingEntry.name,
                    });

                    floorEntry.rooms = this.#buildRoomEntries(
                        dataset, floor, deviceMap, floorEntry.name, buildingEntry.name, seen,
                    );
                    this.logger.debug(`Floor "${floorEntry.name}": found ${floorEntry.rooms.length} rooms`);

                    buildingEntry.floors.push(floorEntry);
                }

                // Rooms directly below a building that also has floors
                buildingEntry.rooms = this.#buildRoomEntries(
                    dataset, building, deviceMap, undefined, buildingEntry.name, seen,
                );
            } else {
                // Fallback: Structure without floors (Building → hasRoom/hasSpace directly)
                const rooms = this.#buildRoomEntries(dataset, building, deviceMap, 'Ground', buildingEntry.name, seen);

                this.logger.debug(`Building "${buildingEntry.name}": found ${rooms.length} rooms (no floor hierarchy)`);

                if (rooms.length > 0) {
                    // Create a default floor for rooms without floor hierarchy
                    floorCount++;
                    buildingEntry.floors.push({ name: 'Ground', devices: [], functions: [], rooms });
                }
            }

            roomCount += seen.size - spacesBefore;
            topology.buildings.push(buildingEntry);
        }

        this.logger.info(`TTL Parse Summary: ${buildingCount} buildings, ${floorCount} floors, ${roomCount} rooms, ${deviceMap.size} devices found`);

        const groupAddresses = [];

        for (const gaQuad of dataset.match(null, KNX.groupAddress)) {
            const gaNode = gaQuad.subject;

            const title = [...dataset.match(gaNode, DC.title)][0]?.object?.value ?? '';
            const dpt = [...dataset.match(gaNode, KNX.datapointType)][0]?.object?.value?.split('#').pop() ?? '';
            const readable = [...dataset.match(gaNode, CORE.readable)][0]?.object?.value ?? '';
            const writable = [...dataset.match(gaNode, CORE.writable)][0]?.object?.value ?? '';

            const connectedDevices = [];
            for (const gQuad of dataset.match(gaNode, CORE.groups)) {
                const devId = this.#extractDeviceId(gQuad.object.value);
                if (devId && deviceMap.has(devId)) {
                    const d = deviceMap.get(devId);
                    connectedDevices.push({
                        deviceId: devId,
                        label: d.label,
                        physAddr: d.physAddr,
                        room: d.room,
                        roomKey: d.roomKey,
                        floor: d.floor,
                    });
                }
            }
            // The first device is the primary one (datapoint_mappings.device_id), so the
            // order must not depend on the order of the export.
            connectedDevices.sort((a, b) => this.#sortPhys(a.physAddr, b.physAddr)
                || a.deviceId.localeCompare(b.deviceId, 'en', { numeric: true }));

            groupAddresses.push({
                uri: gaNode.value.split('#').pop(),
                address: this.#toGroupAddress(gaQuad.object.value),
                decimal: gaQuad.object.value,
                title,
                dpt,
                readable,
                writable,
                connectedDevices,
            });
        }

        groupAddresses.sort((a, b) => parseInt(a.decimal) - parseInt(b.decimal));

        // Function lookup
        const gaMap = new Map();
        for (const ga of groupAddresses) {
            gaMap.set(ga.uri, ga);
        }

        // ETS Functions / KNX Application Functions
        const applicationFunctions = [];

        for (const quad of dataset.match(null, RDF.type, CORE.ApplicationFunction)) {
            const fnNode = quad.subject;

            const fpQuads = [...dataset.match(fnNode, KNX.hasFunctionPoint)];

            // Skip nodes without function points – these are ontology-level
            // class definitions, not actual ETS functions configured by the user.
            if (fpQuads.length === 0) continue;

            const title =
                [...dataset.match(fnNode, DC.title)][0]?.object?.value
                ?? this.#getLabel(dataset, fnNode);

            const functionPoints = [];
            const groupAddressesForFunction = [];

            for (const fpQuad of fpQuads) {
                const fpId = fpQuad.object.value.split('#').pop();

                functionPoints.push(fpId);

                const ga = gaMap.get(fpId);
                if (ga) {
                    groupAddressesForFunction.push(ga);
                }
            }

            applicationFunctions.push({
                uri: fnNode.value.split('#').pop(),
                title,
                functionPoints,
                groupAddresses: groupAddressesForFunction,
            });
        }

        // Assign GAs to rooms (keyed per room - room names are not unique)
        const roomGAMap = new Map();
        for (const ga of groupAddresses) {
            for (const d of ga.connectedDevices) {
                if (!d.roomKey) continue;
                if (!roomGAMap.has(d.roomKey)) {
                    roomGAMap.set(d.roomKey, []);
                }
                if (!roomGAMap.get(d.roomKey).find((x) => x.address === ga.address)) {
                    roomGAMap.get(d.roomKey).push(ga);
                }
            }
        }

        const assignGroupAddresses = (rooms) => {
            for (const r of rooms) {
                r.groupAddresses = roomGAMap.get(r.key) ?? [];
                assignGroupAddresses(r.rooms);
            }
        };

        for (const b of topology.buildings) {
            assignGroupAddresses(b.rooms);
            for (const f of b.floors) {
                assignGroupAddresses(f.rooms);
            }
        }

        return {
            topology,
            groupAddresses,
            applicationFunctions,
            deviceMap,
        };
    }
}
