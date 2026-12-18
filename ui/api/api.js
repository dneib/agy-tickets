const specCache = new Map();

async function requestJson(path, options) {
    try {
        const res = await fetch(path, options);
        const raw = await res.text();
        let data = null;
        try {
            data = raw ? JSON.parse(raw) : null;
        } catch {
            // Fall back to plain text response
        }
        if (!res.ok) {
            const error =
                data && typeof data.error === 'string' ? data.error : raw || `HTTP ${res.status}`;
            return { ok: false, error, data };
        }
        return { ok: true, data: data ?? {} };
    } catch (err) {
        return {
            ok: false,
            error: err instanceof Error ? err.message : 'Network request failed',
            data: null,
        };
    }
}

function postApi(path, payload) {
    return requestJson(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
}

export function moveTicketApi(id, to) {
    return postApi('/api/move', { id, to });
}

export async function spawnAgentApi(id, modelOverride) {
    const result = await postApi(
        '/api/spawn',
        modelOverride ? { id, model: modelOverride } : { id },
    );
    if (result.data && result.data.spawn) {
        return { ok: result.ok, data: result.data };
    }
    return result;
}

export function spawnWaveApi() {
    return postApi('/api/spawn-wave', {});
}

export function mergeTicketApi(id) {
    return postApi('/api/merge', { id });
}

export function saveTicketEditsApi(id, patch) {
    return postApi('/api/update', { id, ...patch });
}

export async function loadReviewApi(id) {
    const res = await requestJson(`/api/review?id=${encodeURIComponent(id)}`);
    return res.ok ? res.data : null;
}

export function triggerManualHandoffApi(id) {
    return postApi('/api/handoff', {
        id,
        force: true,
        summary: 'Marked ready manually from dashboard',
    });
}

export function updateConfigApi(patch) {
    return postApi('/api/config', patch);
}

export function pruneDoneApi() {
    return requestJson('/api/prune', { method: 'POST' });
}

export function createBacklogApi(title) {
    return postApi('/api/create', { title });
}

export async function loadSpecTextApi(specPath) {
    if (specCache.has(specPath)) return specCache.get(specPath);
    try {
        const res = await fetch(`/api/spec?path=${encodeURIComponent(specPath)}`);
        const text = res.ok ? await res.text() : 'Spec preview unavailable.';
        specCache.set(specPath, text);
        return text;
    } catch {
        return 'Spec preview unavailable.';
    }
}

export function sendFollowupApi(id, message) {
    return postApi('/api/followup', { id, message });
}

export async function fetchMetricsApi() {
    const res = await requestJson('/api/metrics');
    return res.ok ? res.data : null;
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
