# Release Guide

Publishing `agy-tickets` to npm and GitHub Releases uses GitHub Actions OIDC Trusted Publishing (`.github/workflows/release.yml`) with a manual approval gate on the `npm-release` environment.

## Release Flow

1. Ensure `main` is clean, up to date, and CI is green.
2. Update [CHANGELOG.md](CHANGELOG.md) (move `Unreleased` entries under the new version heading) and commit on `main`.
3. Bump the version and push the commit and tag:
   ```bash
   npm version patch   # or minor / major
   git push origin main --follow-tags
   ```
4. Open **GitHub Actions → Release**:
   - The `verify` job checks that `v<version>` matches `package.json` and runs `typecheck`, `lint`, `build`, and `test`.
   - The `publish` job pauses at the `npm-release` environment gate.
5. Click **Review deployments → Approve and deploy** on `npm-release`.
   - Publishes `agy-tickets@<version>` to npm with `--provenance --access public`.
   - Creates the matching GitHub Release with auto-generated notes.

## Trusted Publisher Reference

- **Registry:** `https://registry.npmjs.org` (`agy-tickets`)
- **Repository:** `dneib/agy-tickets`
- **Workflow:** `release.yml`
- **Environment:** `npm-release` (restricted to `v*` tags, required reviewer approval)
