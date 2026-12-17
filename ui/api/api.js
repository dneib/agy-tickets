const specCache = new Map();

async function postJson(path, payload) {
    return fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
}

async function readErrorMessage(res) {
    const raw = await res.text();
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.error === 'string') return parsed.error;
    } catch {
        // Fall back to plain text response
    }
    return raw;
}

export async function moveTicketApi(id, to) {
    const res = await postJson('/api/move', { id, to });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function spawnAgentApi(id, modelOverride) {
    const res = await postJson('/api/spawn', modelOverride ? { id, model: modelOverride } : { id });
    const raw = await res.text();
    let data = null;
    try {
        data = raw ? JSON.parse(raw) : null;
    } catch {
        // Fall back to plain text response
    }
    if (data && data.spawn) {
        return { ok: res.ok, data };
    }
    if (!res.ok) {
        const error =
            data && typeof data.error === 'string' ? data.error : raw || `HTTP ${res.status}`;
        return { ok: false, error };
    }
    return { ok: true, data: data ?? {} };
}

export async function spawnWaveApi() {
    const res = await postJson('/api/spawn-wave', {});
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function spawnStackedApi(payload = {}) {
    const res = await postJson('/api/spawn-stacked', payload);
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}
export async function mergeTicketApi(id) {
    const res = await postJson('/api/merge', { id });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function saveTicketEditsApi(id, patch) {
    const res = await postJson('/api/update', { id, ...patch });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function loadReviewApi(id) {
    const res = await fetch('/api/review?id=' + encodeURIComponent(id));
    if (!res.ok) return null;
    return await res.json();
}

export async function triggerManualHandoffApi(id) {
    const res = await postJson('/api/handoff', {
        id,
        force: true,
        summary: 'Marked ready manually from dashboard',
    });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function updateConfigApi(patch) {
    const res = await postJson('/api/config', patch);
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function pruneDoneApi() {
    const res = await fetch('/api/prune', { method: 'POST' });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function createBacklogApi(title) {
    const res = await postJson('/api/create', { title });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function loadSpecTextApi(specPath) {
    if (specCache.has(specPath)) return specCache.get(specPath);
    const res = await fetch('/api/spec?path=' + encodeURIComponent(specPath));
    const text = res.ok ? await res.text() : 'Spec preview unavailable.';
    specCache.set(specPath, text);
    return text;
}

export async function sendFollowupApi(id, message) {
    const res = await postJson('/api/followup', { id, message });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true, data: await res.json() };
}

export async function fetchMetricsApi() {
    const res = await fetch('/api/metrics');
    return res.ok ? await res.json() : null;
}

export function connectEvents({ onOpen, onLogs, onLog, onSnapshot, onError }) {
    const source = new EventSource('/events');
    source.onopen = onOpen;
    source.addEventListener('logs', (event) => onLogs(JSON.parse(event.data)));
    source.addEventListener('log', (event) => onLog(JSON.parse(event.data)));
    source.onmessage = (event) => onSnapshot(JSON.parse(event.data));
    source.onerror = onError;
    return source;
}
