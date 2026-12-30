# Team README

This short team README contains repository-level conventions and commands
that every contributor should follow to avoid unnecessary diffs and ensure a
consistent developer experience across platforms.

Checklist
- [ ] Read the sections below on line endings and Git configuration
- [ ] Run the recommended commands once after cloning
- [ ] Use the **Create Release** workflow (section 7) when publishing a release

1) Line endings (.gitattributes)
--------------------------------
- This repository includes a `.gitattributes` file that enforces LF
  (\n) line endings for source files and documentation and CRLF for
  Windows-specific scripts (PowerShell / .bat) where appropriate.
- Why: consistent EOLs avoid noisy diffs and CI/linter warnings (e.g.
  "no newline at end of file").

2) Recommended local Git settings
---------------------------------
Set your local Git so it does not automatically convert line endings. We
use `.gitattributes` to control normalization per-file.

PowerShell (Windows):
```powershell
# run in repository root (one-time)
git config core.autocrlf false
```

macOS / Linux:
```bash
# run in repository root (one-time)
git config core.autocrlf false
```

3) Normalize repository files (one-time, after .gitattributes changes)
-------------------------------------------------------------------
If `.gitattributes` was added or changed, run these commands in the repo
root to apply normalization and commit the result:

PowerShell / Bash:
```bash
# stage .gitattributes
git add .gitattributes

# renormalize all files according to .gitattributes
git add --renormalize .

# inspect and commit
git status --porcelain
git commit -m "Add .gitattributes and normalize line endings"
```

4) Editor/IDE suggestions
-------------------------
- Configure your editor to use LF for new files (unless you edit a
  Windows script that requires CRLF).
- Enable "trim trailing whitespace" and "insert final newline" if
  available.

5) General project notes
------------------------
- The project uses modern JavaScript modules. Logging is implemented in
  `src/utils/logger.js` and exposes `createLogger(module)` which returns a
  child logger annotated with a `module` field.
- Follow the existing JSDoc block comment style when adding public functions.

6) If you run into problems
---------------------------
- If you see unexpected diffs after pulling, run `git status` and
  `git diff` to inspect. If necessary, re-run the renormalized steps above.
- Ask on the team's chat or open an issue in this repository with the
  exact `git status` / `git diff` output.

7) Branches and release workflow
--------------------------------
`main` is the only long-lived branch. Work happens on short-lived branches from
`main`; a pull request goes to `main` and is merged when the tests pass, so
`main` can be released at any time. A release contains everything merged since
the last one. An urgent fix without the rest needs a short-lived branch from the
release tag.

Releases use date-based versions `vYYYY.MM.DD`. A further release on the same
day gets a sequence number: `vYYYY.MM.DD.1`, `.2`, …

1. Make sure everything for the release is merged into `main`, CI is
   green, and the changes are listed under `Unreleased` in `CHANGELOG.md`.
2. Run **Actions → Create Release → Run workflow** with the version, e.g.
   `v2026.12.07`. Leave "Use workflow from" on `main` (the default
   branch); the workflow always releases `main`, the selection only decides
   which version of the workflow file runs.

The workflow stops right away if the version format is invalid or the tag
already exists.

The workflow then

1. inserts the release date (with sequence number, if any) as a heading below
   `Unreleased` in `CHANGELOG.md`, so the collected entries become the release
   section and an empty `Unreleased` stays on top, and commits this on
   `main`,
2. creates the annotated tag and pushes it together with `main`,
3. creates the GitHub release with the release section of the changelog as notes
   (`scripts/extract-release-notes.js`),
4. starts the **Docker Build & Push** workflow for the tag and `main`.

Step 4 is needed because pushes made with the workflow's `GITHUB_TOKEN` do not
trigger other workflows. Without it, no images are built for releases. If a
build has to be repeated, run **Actions → Docker Build & Push → Run workflow**
and pick the tag or branch.

Resulting images (`ghcr.io/noschvie/semantic-knx-gateway`):

| Tag | Built from |
| --- | --- |
| `2026.12.07`, `2026.12.07.1`, … | release tag (`v` prefix removed) |
| `latest` | newest release tag |
| `edge` | current state of `main` |
| branch name | other branches, if the build is started manually |
| `sha-<commit>` | every build |

Quick verification after release:
```bash
git fetch origin --tags
git --no-pager log --oneline --decorate -n 5 origin/main
git ls-remote --tags origin vYYYY.MM.DD
docker pull ghcr.io/noschvie/semantic-knx-gateway:YYYY.MM.DD
```

Manual fallback (only if the workflow cannot be used): run the steps of
`.github/workflows/create-release.yml` locally — `node
scripts/update-changelog-for-release.js vYYYY.MM.DD`, commit on
`main`, create the annotated tag, push both and create the GitHub release.
Pushes with your own credentials trigger the Docker builds automatically.

8) Release template (copy/paste)
--------------------------------
Release checklist (execute in order):
- [ ] All changes for the release merged into `main`, CI green
- [ ] Entries listed under `Unreleased` in `CHANGELOG.md`
- [ ] **Create Release** run with `vYYYY.MM.DD` (or `vYYYY.MM.DD.N`)
- [ ] Workflow run green, GitHub release created
- [ ] Docker builds for the tag and `main` green
- [ ] Image `ghcr.io/noschvie/semantic-knx-gateway:YYYY.MM.DD` pullable

IntelliJ IDEA (Windows) — recommended project settings
------------------------------------------------------
If you use IntelliJ / WebStorm on Windows, follow these exact steps to avoid
accidentally saving files with CRLF and to keep behaviour consistent with the
repository `.gitattributes` (which enforces LF for source files):

1. Project line separator
   - File → Settings → Editor → Code Style → Line separator
   - Set to: "Unix and OS X (\n)" or choose "Use project default" if the
     project already uses LF.

2. Ensure final newline and trim trailing spaces
   - File → Settings → Editor → General
   - Enable: "Ensure line feed at file end on Save"
   - Set: "Strip trailing spaces on Save" → "All"

3. Per-file quick check and conversion
   - The bottom-right status bar shows the current file's line endings (CRLF/LF).
   - Click it to change per-file if needed.

4. Helpful Git setting
   - In the terminal (project root):
     ```powershell
     git config core.autocrlf false
     ```

Note: the repository `.gitattributes` will ensure files are stored with LF in
git; IntelliJ configured as above will keep your working copy consistent and
avoid accidental CRLF commits.

Thank you — small, consistent steps keep the repository healthy for every
contributor.
