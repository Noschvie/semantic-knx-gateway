// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import fs from 'fs';
import { createLogger } from '../utils/logger.js';
import { GraphBuilder } from './graph-builder.js';
import { ResourceStore } from './resource-store.js';
import { SemanticMapper } from './semantic-mapper.js';

export class SemanticEngine {
    constructor(db, stateEngine) {
        this.logger = createLogger('SemanticEngine');
        this.db = db;
        this.stateEngine = stateEngine;

        this.graphBuilder = new GraphBuilder();
        this.resourceStore = new ResourceStore(db);
        this.semanticMapper = new SemanticMapper(this.resourceStore, stateEngine);

        this.graph = null;
        this.deviceToGaMap = new Map(); // internalDeviceId → Set<gaAddress>
    }

    /**
     * Initialize semantic engine with a TTL file
     */
    async initialize(ttlFilePath) {
        if (!ttlFilePath) {
            this.logger.info('No TTL file provided, skipping semantic layer initialization');
            return;
        }
        try {
            const stat = await fs.promises.stat(ttlFilePath);
            if (!stat.isFile()) {
                this.logger.info(`TTL path is not a file: ${ttlFilePath}`);
                return;
            }
        } catch (error) {
            this.logger.warn(`TTL file not accessible: ${error.message}`);
            return;
        }

        try {
            this.logger.info('Initializing semantic engine...');

            // Build graph from TTL
            const graph = await this.graphBuilder.buildFromTTL(ttlFilePath);

            // Store graph in database and map it to the state engine. A skipped graph
            // must not touch the mappings either (IMPORT_PRUNE_ENABLED would delete them).
            const stored = await this.resourceStore.storeGraph(graph);
            if (stored) {
                this.graph = graph;
                await this.semanticMapper.mapDatapointsToStateEngine(graph);
            }

            // Build lookup map once
            const groupAddresses = stored
                ? graph.groupAddresses
                : await this.resourceStore.getResourcesByType('groupAddress');
            this.deviceToGaMap = this._buildDeviceToGaMap(groupAddresses);
            this.logger.info(`Built device→GA map for ${this.deviceToGaMap.size} devices`);

            // Backfill datapoint_mappings.device_id from the 'linkedToDevice'
            // relationships so filter[deviceId] can resolve datapoints per device.
            await this.stateEngine.backfillDeviceIds();

            // Reload the StateEngine's in-memory cache after the TTL import
            await this.stateEngine.loadDatapointMappings();

            this.logger.info('✅ Semantic engine initialized');
        } catch (error) {
            this.logger.error('Failed to initialize semantic engine:', error);
            throw error;
        }
    }

    /**
     * Get semantic information for a datapoint
     */
    async getDatapointInfo(datapointId) {
        const datapoint = await this.resourceStore.getResource(datapointId);

        if (!datapoint) {
            return null;
        }

        const semanticPath = await this.semanticMapper.getSemanticPath(datapointId);
        const mqttTopic = await this.semanticMapper.generateMQTTTopic(datapointId);

        return {
            ...datapoint,
            semanticPath,
            mqttTopic,
        };
    }

    /**
     * Get location hierarchy
     */
    async getLocationHierarchy() {
        return await this.resourceStore.getLocationHierarchy();
    }

    /**
     * Get a single location by ID or name
     */
    async getLocation(idOrName) {
        // Try by ID first
        let location = await this.resourceStore.getResource(idOrName);

        // Fallback: search by name (case-insensitive)
        if (!location) {
            const all = await this.resourceStore.getResourcesByType('location');
            location = all.find(
                (l) => l.name?.toLowerCase() === idOrName.toLowerCase(),
            ) ?? null;
        }

        return location;
    }

    /**
     * Get all devices
     */
    async getAllDevices() {
        return await this.resourceStore.getResourcesByType('device');
    }

    /**
     * Get the devices a location contains (building, floor or room)
     */
    async getLocationDevices(locationId) {
        return await this.resourceStore.getRelatedResources(locationId, 'containsDevice', 'device');
    }

    /**
     * Get the location an application function is assigned to, or null
     */
    async getFunctionLocation(functionId) {
        return await this.resourceStore.getRelatedSubject(functionId, 'containsFunction', 'location');
    }

    /**
     * Get the functions assigned to a location (building, floor or room)
     */
    async getLocationFunctions(locationId) {
        const assigned = await this.resourceStore.getRelatedResources(
            locationId, 'containsFunction', 'applicationFunction',
        );
        const ids = new Set(assigned.map(fn => fn.id));
        return (await this.getAllApplicationFunctions()).filter(fn => ids.has(fn.id));
    }

    /**
     * Get a device by its internal id, or null
     */
    async getDevice(deviceId) {
        const device = await this.resourceStore.getResource(deviceId);
        return device?.type === 'device' ? device : null;
    }

    /**
     * Get the location that contains a device, or null
     */
    async getDeviceLocation(deviceId) {
        return await this.resourceStore.getRelatedSubject(deviceId, 'containsDevice', 'location');
    }

    /**
     * Get the ids of all datapoints (group addresses) connected to a device,
     * including those with another primary device
     */
    async getDeviceDatapointIds(deviceId) {
        return await this.resourceStore.getRelatedSubjectIds(deviceId, 'linkedToDevice');
    }

    /**
     * Get the functions that use a datapoint (group address)
     */
    async getDatapointFunctions(datapointId) {
        return (await this.getAllApplicationFunctions())
            .filter(fn => fn.groupAddressUris?.includes(datapointId));
    }

    /**
     * Get a device with all its datapoints
     */
    async getDeviceDetails(deviceId) {
        return await this.resourceStore.getDeviceWithDatapoints(deviceId);
    }

    /**
     * Get all functions
     */
    async getAllApplicationFunctions() {
        return await this.resourceStore.getApplicationFunctions();
    }

    /**
     * Search across all resources
     */
    async search(query) {
        return await this.resourceStore.searchResources(query);
    }

    /**
     * Enrich a telegram with semantic context
     */
    async enrichTelegram(telegram) {
        return await this.semanticMapper.enrichTelegram(telegram);
    }

    /**
     * Returns all GA addresses linked to a specific device.
     * @param {string} internalDeviceId - The internal device ID (uri)
     * @returns {Set<string>} Set of GA addresses (e.g. "1/1/83")
     */
    getGasByDevice(internalDeviceId) {
        return this.deviceToGaMap.get(internalDeviceId) ?? new Set();
    }

    /**
     * Builds an inverted map: internalDeviceId -> Set<gaAddress>
     * from the graph's group address list.
     * @param {Array} groupAddresses
     * @returns {Map<string, Set<string>>}
     */
    _buildDeviceToGaMap(groupAddresses) {
        if (!Array.isArray(groupAddresses)) {
            this.logger.warn('Invalid groupAddresses: expected array');
            return new Map();
        }

        const map = new Map();
        for (const ga of groupAddresses) {
            if (!ga?.address) continue;
            for (const cd of ga.connectedDevices ?? []) {
                const devId = cd.deviceId ?? cd.uri;
                if (!devId) continue;
                if (!map.has(devId)) map.set(devId, new Set());
                map.get(devId).add(ga.address);
            }
        }
        return map;
    }
}
