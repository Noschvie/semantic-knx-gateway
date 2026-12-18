// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

// Loaded with `node --import` before every test file (also in the child processes
// that `node --test` starts). Sets the test environment in a platform-independent
// way, so the npm scripts need no POSIX inline variable assignment.

// The pino-pretty worker transport can keep a test process alive after its tests
// finished, so tests log as plain JSON.
process.env.PRETTY_LOGS_ENABLED ??= 'false';
