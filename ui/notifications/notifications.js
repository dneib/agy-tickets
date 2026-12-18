export function createNotifier({ notifyBtn, showToast }) {
    let alertsEnabled = localStorage.getItem('ticketsAlerts') === 'true';

    function updateButton() {
        const active =
            alertsEnabled &&
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted';
        notifyBtn.setAttribute('aria-pressed', String(active));
        notifyBtn.textContent = `Alerts: ${active ? 'On' : 'Off'}`;
    }

    function maybeNotify(entry) {
        if (
            !alertsEnabled ||
            typeof Notification === 'undefined' ||
            Notification.permission !== 'granted'
        ) {
            return;
        }
        if (entry.event === 'agent.handoff' && entry.fields['reason'] === 'stale') {
            new Notification(`Stale Agent Alert: ${entry.fields['ticket'] || ''}`, {
                body: 'Agent idle past stale threshold without handoff',
            });
        } else if (entry.event === 'agent.handoff') {
            new Notification(`Ticket Handoff: ${entry.fields['ticket'] || ''}`, {
                body:
                    `Reason: ${entry.fields['reason'] || 'handoff'}` +
                    (entry.fields['commit'] ? ` (${entry.fields['commit']})` : ''),
            });
        } else if (entry.event === 'ticket.claim') {
            new Notification(`Ticket Claimed: ${entry.fields['ticket'] || ''}`, {
                body: 'Moved to In Progress while Auto-spawn is Off',
            });
        }
    }

    notifyBtn.addEventListener('click', async () => {
        if (typeof Notification === 'undefined') {
            showToast('Browser notifications not supported here', true);
            return;
        }
        if (!alertsEnabled && Notification.permission !== 'granted') {
            const perm = await Notification.requestPermission();
            if (perm !== 'granted') {
                showToast('Notification permission denied', true);
                return;
            }
        }
        alertsEnabled = !alertsEnabled;
        localStorage.setItem('ticketsAlerts', String(alertsEnabled));
        updateButton();
    });

    updateButton();

    return { maybeNotify };
}
