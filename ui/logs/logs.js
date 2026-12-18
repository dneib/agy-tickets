import { fetchMetricsApi } from '../api/api.js';

export function createLogPanel({
    panelEl,
    entriesEl,
    countEl,
    toggleBtn,
    clearBtn,
    closeBtn,
    metricsEl,
}) {
    const logLines = [];
    let logsOpen = localStorage.getItem('ticketsLogsOpen') === 'true';

    function setOpen(next) {
        logsOpen = next;
        localStorage.setItem('ticketsLogsOpen', String(next));
        panelEl.hidden = !next;
        toggleBtn.setAttribute('aria-pressed', String(next));
        if (next) entriesEl.scrollTop = entriesEl.scrollHeight;
    }

    function append(entry) {
        logLines.push(entry.line);
        if (logLines.length > 200) logLines.shift();
        countEl.textContent = String(logLines.length);
        const row = document.createElement('div');
        row.className = 'log-line';
        row.textContent = entry.line;
        entriesEl.appendChild(row);
        if (entriesEl.children.length > 200 && entriesEl.firstChild) {
            entriesEl.removeChild(entriesEl.firstChild);
        }
        entriesEl.scrollTop = entriesEl.scrollHeight;
    }

    function replaceAll(entries) {
        logLines.length = 0;
        entriesEl.innerHTML = '';
        for (const entry of entries) append(entry);
    }

    function clear() {
        logLines.length = 0;
        entriesEl.innerHTML = '';
        countEl.textContent = '0';
    }

    async function refreshMetrics() {
        try {
            const m = await fetchMetricsApi();
            if (!m) return;
            const avgSec = m.avgCycleMs
                ? `${Math.round(m.avgCycleMs / 1000)}s avg`
                : 'no cycles yet';
            metricsEl.textContent = `${m.totalCompleted} completed · ${avgSec}`;
        } catch {
            // Ignore metrics fetch error
        }
    }

    toggleBtn.addEventListener('click', () => setOpen(!logsOpen));
    closeBtn.addEventListener('click', () => setOpen(false));
    clearBtn.addEventListener('click', clear);
    setOpen(logsOpen);

    return {
        append,
        replaceAll,
        setOpen,
        isOpen: () => logsOpen,
        refreshMetrics,
    };
}
