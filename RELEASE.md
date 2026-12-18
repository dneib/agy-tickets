# Release Guide

Checklist for publishing `agy-tickets` to npm and GitHub Releases via OIDC Trusted Publishing.

## 1. Make the GitHub Repository Public

1. Open **Settings -> General -> Danger Zone** in `dneib/agy-tickets` on GitHub.
2. Change repository visibility from **Private** to **Public**.
   - Required on GitHub Free for GitHub Environment required reviewers and branch/tag rulesets.
   - Required by `npm publish --provenance --access public`.

## 2. Verify GitHub Environment & Rulesets

1. Confirm the `npm-release` GitHub Environment exists under **Settings -> Environments**:
   - **Required reviewers:** `dneib`
   - **Deployment branches and tags:** Selected branches and tags -> tag pattern `v*`
2. Confirm repository rulesets under **Settings -> Rules -> Rulesets**:
   - `main` branch protection (require PR / CI checks before merging).
   - `v*` tag protection (restrict tag creation/deletion to maintainer).

## 3. Initial `0.1.0` Publish & Trusted Publisher Setup

npm Trusted Publishing can only be attached to an existing package on npmjs.com, so `0.1.0` requires a one-time bootstrap publish:

1. Create a short-lived granular access token on npmjs.com with **Read and write** permission for `agy-tickets` (and 2FA/publish enabled).
2. From a clean, up-to-date `main` checkout:
   ```bash
   npm ci
   npm run typecheck && npm run lint && npm run build && npm run test:all
   npm publish --access public
   ```
3. On npmjs.com, open `agy-tickets` -> **Settings -> Trusted Publisher -> GitHub Actions** and configure:
   - **Organization / User:** `dneib`
   - **Repository:** `agy-tickets`
   - **Workflow filename:** `release.yml`
   - **Environment name:** `npm-release`
4. Revoke the temporary granular access token on npmjs.com immediately.
5. Tag and push `v0.1.0` (`git tag v0.1.0 && git push origin v0.1.0`) if you also want the GitHub Release created by `release.yml` (or create the `v0.1.0` GitHub Release manually so `npm publish` is not re-run for `0.1.0`).

## 4. Standard Release Flow (`> 0.1.0`)

For all subsequent releases:

1. Update `CHANGELOG.md` (move `Unreleased` entries under the new version heading) and commit on `main`.
2. Bump the version and create the git tag:
   ```bash
   npm version patch   # or minor / major
   git push origin main --follow-tags
   ```
3. GitHub Actions runs `.github/workflows/release.yml`:
   - `verify` checks that `v<version>` matches `package.json` and runs `typecheck`, `lint`, `build`, and `test`.
   - `publish` pauses at the `npm-release` environment gate.
4. Approve the `npm-release` deployment in the GitHub Actions UI; the job publishes to npm with `--provenance --access public` and creates the GitHub Release with generated notes.
