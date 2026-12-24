#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Noschvie
// KNX Runtime Engine – https://github.com/Noschvie/semantic-knx-gateway.git

/**
 * Print the section of a released version in CHANGELOG.md as GitHub release notes.
 *
 * Usage: node scripts/extract-release-notes.js <version> <owner/repo>
 * Example: node scripts/extract-release-notes.js v2026.12.24 Noschvie/semantic-knx-gateway
 *
 * Run it after update-changelog-for-release.js, which creates the section.
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// GitHub rejects release notes above 125,000 characters
const MAX_LENGTH = 120_000;

/** Returns the text below the heading of the version, or null if there is no such section. */
export function extractSection(changelog, version) {
  // v2026.12.18.2 -> 2026-12-18.2, as written by update-changelog-for-release.js
  const name = version.replace(/^v?(\d{4})\.(\d{2})\.(\d{2})/, '$1-$2-$3');
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const isHeading = (i) => /^\S/.test(lines[i]) && /^-{3,}[ \t]*$/.test(lines[i + 1] ?? '') && !(lines[i - 1] ?? '').trim();

  const start = lines.findIndex((line, i) => isHeading(i) && line.trim() === name);
  if (start < 0) return null;
  let end = start + 2;
  while (end < lines.length && !isHeading(end)) end += 1;
  return lines.slice(start + 2, end).join('\n').trim();
}

/** Joins wrapped lines, because GitHub shows every line break in release notes. */
export function unwrapLines(markdown) {
  const result = [];
  let inCode = false;
  for (const line of markdown.split('\n')) {
    const isFence = /^\s*(```|~~~)/.test(line);
    const previous = result.at(-1) ?? '';
    const continues = !inCode && !isFence
      && line.trim() !== '' && previous.trim() !== ''
      && !/^\s*([-*+]\s|\d+[.)]\s|#{1,6}\s|>|\|)/.test(line)
      && !/^\s*(#{1,6}\s|\||```|~~~)/.test(previous)
      && !/( {2}|\\)$/.test(previous);
    if (continues) result[result.length - 1] = `${previous} ${line.trim()}`;
    else result.push(line);
    if (isFence) inCode = !inCode;
  }
  return result.join('\n');
}

/** Returns the release notes, or null if the changelog has no section for the version. */
export function releaseNotes(changelog, version, repository) {
  const section = extractSection(changelog, version);
  if (section === null) return null;

  const link = `https://github.com/${repository}/blob/${version}/CHANGELOG.md`;
  if (section === '') return `See [CHANGELOG.md](${link}) for details.\n`;

  let notes = unwrapLines(section);
  if (notes.length > MAX_LENGTH) {
    notes = `${notes.slice(0, notes.lastIndexOf('\n', MAX_LENGTH))}\n\n_Shortened, the complete list is in the changelog._`;
  }
  return `${notes}\n\n---\n\nAll versions: [CHANGELOG.md](${link})\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version, repository] = process.argv.slice(2);
  if (!version || !repository) {
    console.error('❌ Error: Arguments required: <version> <owner/repo>');
    process.exit(1);
  }
  const changelog = fs.readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf-8');
  const notes = releaseNotes(changelog, version, repository);
  if (notes === null) {
    console.error(`❌ Error: CHANGELOG.md has no section for ${version}`);
    process.exit(1);
  }
  process.stdout.write(notes);
}
