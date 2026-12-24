// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractSection, releaseNotes, unwrapLines } from '../../scripts/extract-release-notes.js';

const REPO = 'Noschvie/semantic-knx-gateway';
const changelog = `# Changelog

Unreleased
----------

2026-12-18.2
-------------------

### Fixed

- Second
  line

2026-12-18.1
-------------------

2026-12-18
-------------------

- Oldest
`;

test('only the section of the version is returned', () => {
    assert.equal(extractSection(changelog, 'v2026.12.18.2'), '### Fixed\n\n- Second\n  line');
    assert.equal(extractSection(changelog, 'v2026.12.18'), '- Oldest');
    assert.equal(extractSection(changelog.replaceAll('\n', '\r\n'), 'v2026.12.18'), '- Oldest');
});

test('an unknown version has no section', () => {
    assert.equal(extractSection(changelog, 'v2026.12.1'), null);
    assert.equal(releaseNotes(changelog, 'v2026.12.1', REPO), null);
});

test('the notes contain the section and a link to the changelog of the tag', () => {
    assert.equal(releaseNotes(changelog, 'v2026.12.18.2', REPO), '### Fixed\n\n- Second line\n\n---\n\n'
        + `All versions: [CHANGELOG.md](https://github.com/${REPO}/blob/v2026.12.18.2/CHANGELOG.md)\n`);
});

test('an empty section leads to a link only', () => {
    assert.equal(releaseNotes(changelog, 'v2026.12.18.1', REPO),
        `See [CHANGELOG.md](https://github.com/${REPO}/blob/v2026.12.18.1/CHANGELOG.md) for details.\n`);
});

test('wrapped lines are joined, the structure is kept', () => {
    const input = [
        '### Added', 'text', '', '- **A** — first', '  second', '  - nested', '    third', '- B', '',
        '| a | b |', '| --- | --- |', '| 1 | 2 |', '', '```bash', 'one', '  two', '```', 'after',
    ].join('\n');
    assert.equal(unwrapLines(input), [
        '### Added', 'text', '', '- **A** — first second', '  - nested third', '- B', '',
        '| a | b |', '| --- | --- |', '| 1 | 2 |', '', '```bash', 'one', '  two', '```', 'after',
    ].join('\n'));
});

test('notes stay below the limit of GitHub', () => {
    const long = changelog.replace('- Oldest', '- entry\n'.repeat(20_000));
    const notes = releaseNotes(long, 'v2026.12.18', REPO);
    assert.ok(notes.length < 125_000);
    assert.match(notes, /- entry\n\n_Shortened/);
});
