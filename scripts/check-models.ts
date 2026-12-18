#!/usr/bin/env node
/**
 * Checks model IDs in ui/app/app.html against Google's public Antigravity docs
 * (https://antigravity.google/docs/models.md and /api/releases.json) without requiring
 * Antigravity env vars. Pass `--live` inside an Antigravity agent shell to also validate
 * exact IDs against ConversationService.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TIER_ALIASES = new Set(['flash_lite', 'flash', 'pro']);
const MODELS_DOC_URL = 'https://antigravity.google/docs/models.md';
const RELEASES_URL = 'https://antigravity.google/api/releases.json';

const htmlPath = resolve(import.meta.dirname, '..', 'ui', 'app', 'app.html');
const html = readFileSync(htmlPath, 'utf8');
const models = [...html.matchAll(/<option value="([^"]+)">/g)].map((m) => m[1]!).filter(Boolean);

function baseModelId(id: string): string {
  return id.replace(/-(low|medium|high|xhigh)$/, '');
}

function toDisplayPattern(baseId: string): RegExp {
  const parts = baseId.split('-').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(parts.join('[\\s.-]+'), 'i');
}

async function checkPublicDocs(): Promise<void> {
  const [modelsRes, releasesRes] = await Promise.all([fetch(MODELS_DOC_URL), fetch(RELEASES_URL)]);
  if (!modelsRes.ok) throw new Error(`Failed to fetch ${MODELS_DOC_URL}: HTTP ${modelsRes.status}`);
  if (!releasesRes.ok)
    throw new Error(`Failed to fetch ${RELEASES_URL}: HTTP ${releasesRes.status}`);

  const modelsMd = await modelsRes.text();
  const releasesRaw = (await releasesRes.json()) as {
    releases?: Array<{
      product?: string;
      isModelLaunch?: boolean;
      version?: string;
      description?: string;
      date?: string;
    }>;
  };
  const releases = Array.isArray(releasesRaw.releases) ? releasesRaw.releases : [];
  const launchedModels = releases.filter((r) => r.isModelLaunch || r.product === 'models');

  const checkedBases = new Set<string>();
  let unlisted = 0;

  for (const id of models) {
    if (TIER_ALIASES.has(id)) {
      console.log(`ALIAS    ${id}`);
      continue;
    }
    const base = baseModelId(id);
    checkedBases.add(base);
    const pattern = toDisplayPattern(base);
    const inModelsDoc = pattern.test(modelsMd);
    const inReleases = launchedModels.some(
      (r) => r.version === base || pattern.test(r.description ?? ''),
    );
    if (inModelsDoc || inReleases) {
      console.log(`OK       ${id}`);
    } else {
      unlisted++;
      console.log(`UNLISTED ${id} (not yet in antigravity.google/docs/models.md or releases.json)`);
    }
  }

  const recentDocModels = launchedModels.slice(0, 6);
  const missingFromUi = recentDocModels.filter(
    (r) => r.version && !checkedBases.has(r.version) && r.version.startsWith('gemini-4'),
  );
  if (missingFromUi.length > 0) {
    console.log('\nNewer Gemini 4 launches in releases.json not in ui/app/app.html:');
    for (const m of missingFromUi) {
      console.log(`  - ${m.version} (${m.description ?? ''}, ${m.date ?? ''})`);
    }
  }

  console.log(
    `\nChecked ${models.length} UI options against public antigravity.google docs (${unlisted} unlisted).`,
  );
}

async function checkLive(): Promise<void> {
  const lsAddress = process.env['ANTIGRAVITY_LS_ADDRESS'] ?? '';
  const csrfToken = process.env['ANTIGRAVITY_CSRF_TOKEN'] ?? '';
  if (!lsAddress || !csrfToken) {
    console.error('--live requires ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN.');
    process.exit(1);
  }
  const call = async (method: string, body: Record<string, unknown>) => {
    const res = await fetch(`http://${lsAddress}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken,
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  };

  let failed = 0;
  for (const model of models) {
    const res = await call('CreateConversation', { title: 'agy-tickets model check', model });
    if (res.status === 200) {
      const data = JSON.parse(res.text) as { conversation?: { id?: string } };
      if (data.conversation?.id) {
        await call('DeleteConversation', { conversationId: data.conversation.id });
      }
      console.log(`OK   ${model}`);
    } else {
      failed++;
      console.log(`FAIL ${model} (HTTP ${res.status}): ${res.text.slice(0, 140)}`);
    }
  }
  console.log(`\nLive check: ${models.length - failed}/${models.length} accepted.`);
  if (failed > 0) process.exitCode = 1;
}

if (process.argv.includes('--live')) {
  await checkLive();
} else {
  await checkPublicDocs();
}
