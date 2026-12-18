import { esc } from '../ui-helpers/ui-helpers.js';
import { comboFromKeyboardEvent, formatCombo } from './shortcuts.js';

export function createShortcutsDialog({ dialogEl, groupsEl, resetBtn, closeBtn, manager }) {
    let recordingId = null;

    function render() {
        const grouped = new Map();
        for (const def of manager.defs) {
            if (!grouped.has(def.group)) grouped.set(def.group, []);
            grouped.get(def.group).push(def);
        }

        groupsEl.innerHTML = [...grouped.entries()]
            .map(
                ([groupName, defs]) =>
                    `<section><h3 class="shortcuts-group-title">${esc(groupName)}</h3>` +
                    `<div class="shortcuts-list">${defs
                        .map((def) => {
                            const isRecording = recordingId === def.id;
                            const label = isRecording
                                ? 'Press key...'
                                : formatCombo(manager.getBinding(def.id));
                            return (
                                `<div class="shortcut-row">` +
                                `<span class="shortcut-label">${esc(def.label)}</span>` +
                                `<button type="button" class="btn shortcut-key-btn${isRecording ? ' recording' : ''}" ` +
                                `data-shortcut-edit="${esc(def.id)}" aria-label="Change shortcut for ${esc(def.label)}">${esc(label)}</button>` +
                                `</div>`
                            );
                        })
                        .join('')}</div></section>`,
            )
            .join('');
    }

    function open() {
        recordingId = null;
        render();
        dialogEl.showModal();
    }

    function close() {
        recordingId = null;
        if (dialogEl.open) dialogEl.close();
    }

    groupsEl.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('[data-shortcut-edit]') : null;
        if (!btn) return;
        const id = btn.getAttribute('data-shortcut-edit');
        recordingId = recordingId === id ? null : id;
        render();
        if (recordingId) {
            groupsEl.querySelector(`[data-shortcut-edit="${CSS.escape(recordingId)}"]`)?.focus();
        }
    });

    dialogEl.addEventListener('keydown', (e) => {
        if (!recordingId) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
            const prevId = recordingId;
            recordingId = null;
            render();
            groupsEl.querySelector(`[data-shortcut-edit="${CSS.escape(prevId)}"]`)?.focus();
            return;
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
            const prevId = recordingId;
            manager.setBinding(prevId, '');
            recordingId = null;
            render();
            groupsEl.querySelector(`[data-shortcut-edit="${CSS.escape(prevId)}"]`)?.focus();
            return;
        }
        const combo = comboFromKeyboardEvent(e);
        if (!combo) return;
        const prevId = recordingId;
        manager.setBinding(prevId, combo);
        recordingId = null;
        render();
        groupsEl.querySelector(`[data-shortcut-edit="${CSS.escape(prevId)}"]`)?.focus();
    });

    dialogEl.addEventListener('cancel', (e) => {
        if (recordingId) {
            e.preventDefault();
            recordingId = null;
            render();
        }
    });

    dialogEl.addEventListener('click', (e) => {
        if (e.target === dialogEl) close();
    });

    resetBtn.addEventListener('click', () => {
        recordingId = null;
        manager.resetDefaults();
        render();
    });

    closeBtn.addEventListener('click', close);

    return {
        open,
        close,
        isOpen: () => dialogEl.open,
    };
}
