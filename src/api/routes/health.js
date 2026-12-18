// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import { Router } from 'express';
import { createLogger } from '../../utils/logger.js';
import { VERSION } from '../../utils/version.js';
import { bearer } from '../middleware/oauth-bearer.js';

const logger = createLogger('routes.health');

const DB_CHECK_TIMEOUT_MS = 3000;

// ── Vendor-Extension: Health Endpoint ─────────────────────────────────────────────
// NOT defined in the KNX IoT spec. Registered as GET /api/v2/health.
// Unlike the lean GET /health (Docker health check) it runs the individual checks
// and always answers with HTTP 200, even when a check fails, so clients can show
// which part is broken. `detail` is a fixed text and never contains raw error
// messages, hosts or credentials.

// Database checks still waiting for an answer, per database client. A query that
// outlives the deadline cannot be cancelled from here, so while one is pending no
// new one is started: repeated polls during an outage cannot pile up hanging
// queries in the connection pool.
const pendingDbChecks = new WeakMap();

async function checkDatabase(db, timeoutMs) {
    if (pendingDbChecks.has(db)) {
        return { name: 'database', status: 'error', detail: 'unresponsive' };
    }

    const query = Promise.resolve().then(() => db.query('SELECT 1'));
    pendingDbChecks.set(db, query);
    query.then(
        () => pendingDbChecks.delete(db),
        () => pendingDbChecks.delete(db),
    );

    let timer;
    try {
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
        });
        await Promise.race([query, timeout]);
        return { name: 'database', status: 'ok', detail: 'connected' };
    } catch (err) {
        logger.warn({ msg: 'Health check: database unreachable', error: err?.message });
        return { name: 'database', status: 'error', detail: 'unreachable' };
    } finally {
        clearTimeout(timer);
    }
}

function checkKnx(tunnelManager) {
    if (!tunnelManager) {
        return { name: 'knx', status: 'error', detail: 'tunnel manager not available' };
    }
    if (tunnelManager.disabled) {
        return { name: 'knx', status: 'warn', detail: 'disabled (KNX_DISABLED=true)' };
    }
    if (tunnelManager.isConnected) {
        return {
            name: 'knx',
            status: 'ok',
            detail: tunnelManager.readOnly ? 'tunnel connected (read-only)' : 'tunnel connected',
        };
    }
    const since = tunnelManager.connectionChangedAt;
    return {
        name: 'knx',
        status: 'error',
        detail: since ? `tunnel disconnected since ${since.toISOString()}` : 'tunnel not connected',
    };
}

function checkSemantic(semanticEngine) {
    return semanticEngine
        ? { name: 'semantic', status: 'ok', detail: 'loaded' }
        : { name: 'semantic', status: 'warn', detail: 'not loaded' };
}

function overallStatus(checks) {
    if (checks.find(c => c.name === 'database')?.status === 'error') return 'down';
    return checks.every(c => c.status === 'ok') ? 'healthy' : 'degraded';
}

export async function buildHealthReport({ db, tunnelManager, semanticEngine, timeoutMs = DB_CHECK_TIMEOUT_MS }) {
    const checks = [
        await checkDatabase(db, timeoutMs),
        checkKnx(tunnelManager),
        checkSemantic(semanticEngine),
    ];

    return {
        status: overallStatus(checks),
        timestamp: new Date().toISOString(),
        version: VERSION,
        checks,
    };
}

export function healthRouter({ db, tunnelManager, semanticEngine }) {
    const router = Router();

    // GET /api/v2/health - Individual health checks
    router.get('/', bearer('read'), async(req, res) => {
        try {
            res.json(await buildHealthReport({ db, tunnelManager, semanticEngine }));
        } catch (err) {
            logger.error({ msg: 'Failed to build health report', error: err?.message });
            res.status(500).json({
                errors: [{ status: '500', title: 'Internal Server Error', detail: 'Health report could not be created.' }],
            });
        }
    });

    return router;
}
