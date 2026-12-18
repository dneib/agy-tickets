# Release Guide

Checklist for publishing `agy-tickets` to npm and GitHub Releases via OIDC Trusted Publishing.

## 1. Make the GitHub Repository Public

1. Open **Settings -> General -> Danger Zone** in `dneib/agy-tickets` on GitHub.
2. Change repository visibility from **Private** to **Public**.
   - Required on GitHub Free for GitHub Environment required reviewers and branch/tag rulesets.
   - Required by `npm publish --provenance --access public`.

## 2. Enable GitHub Environment Protection & Rulesets

The bare `npm-release` environment already exists, but GitHub Free requires the repository to be **Public** before enabling required reviewers, tag deployment policies, and rulesets. Immediately after flipping the repo to Public, run:

```bash
# 1. Require dneib approval + restrict npm-release environment to v* tags
USER_ID=$(gh api /user --jq .id)
gh api --method PUT /repos/dneib/agy-tickets/environments/npm-release --input - <<EOF
{
  "reviewers": [{ "type": "User", "id": ${USER_ID} }],
  "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true }
}
EOF
gh api --method POST /repos/dneib/agy-tickets/environments/npm-release/deployment-branch-policies \
  -f name="v*" -f type="tag"

# 2. Protect v* tags (admin bypass only)
gh api --method POST /repos/dneib/agy-tickets/rulesets --input - <<'EOF'
{
  "name": "Protect release tags (v*)",
  "target": "tag",
  "enforcement": "active",
  "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }],
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "rules": [{ "type": "creation" }, { "type": "update" }, { "type": "deletion" }]
}
EOF

# 3. Protect main branch from force-push & deletion (admin bypass)
gh api --method POST /repos/dneib/agy-tickets/rulesets --input - <<'EOF'
{
  "name": "Protect main branch",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }],
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "rules": [{ "type": "deletion" }, { "type": "non_fast_forward" }]
}
EOF
```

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
