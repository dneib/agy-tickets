const STORAGE_KEY = 'ticketsShortcuts';

export const SHORTCUT_DEFS = [
    {
        id: 'palette',
        scope: 'global',
        group: 'Navigate & Read',
        label: 'Open command palette',
        defaultCombo: 'Mod+k',
        allowInInput: true,
        allowInDrawer: true,
    },
    {
        id: 'filter',
        scope: 'global',
        group: 'Navigate & Read',
        label: 'Focus issue filter',
        defaultCombo: '/',
    },
    {
        id: 'nextTicket',
        scope: 'global',
        group: 'Navigate & Read',
        label: 'Next ticket',
        defaultCombo: 'j',
        allowInDrawer: true,
    },
    {
        id: 'prevTicket',
        scope: 'global',
        group: 'Navigate & Read',
        label: 'Previous ticket',
        defaultCombo: 'k',
        allowInDrawer: true,
    },
    {
        id: 'toggleLogs',
        scope: 'global',
        group: 'Navigate & Read',
        label: 'Toggle live logs',
        defaultCombo: 'l',
    },
    {
        id: 'help',
        scope: 'global',
        group: 'Navigate & Read',
        label: 'Keyboard shortcuts',
        defaultCombo: '?',
        allowInDrawer: true,
    },
    {
        id: 'drawerFollowup',
        scope: 'drawer',
        group: 'Drawer',
        label: 'Focus agent follow-up',
        defaultCombo: 'f',
    },
    {
        id: 'drawerEdit',
        scope: 'drawer',
        group: 'Drawer',
        label: 'Edit ticket',
        defaultCombo: 'e',
    },
];

const DEFS_BY_ID = new Map(SHORTCUT_DEFS.map((d) => [d.id, d]));

export function isEditableTarget(target) {
    return (
        typeof Element !== 'undefined' &&
        target instanceof Element &&
        Boolean(
            target.closest(
                'input, textarea, select, [contenteditable=""], [contenteditable="true"]',
            ),
        )
    );
}

/**
 * Returns true when an AltGr / Option-compose keypress produced a printable
 * non-alphanumeric symbol (e.g. `[` or `]` via AltGr+8/9 on German QWERTZ).
 */
export function isAltGraphSymbol(e) {
    if (typeof e.key !== 'string' || e.key.length !== 1) return false;
    if (/[a-z0-9]/i.test(e.key)) return false;
    const altGraph =
        typeof e.getModifierState === 'function' && Boolean(e.getModifierState('AltGraph'));
    return altGraph || (Boolean(e.altKey) && !e.metaKey);
}

export function normalizeKeyCombo(combo) {
    if (typeof combo !== 'string') return '';
    const trimmed = combo.trim();
    if (!trimmed) return '';
    const parts = trimmed
        .split('+')
        .map((p) => p.trim())
        .filter(Boolean);
    if (!parts.length) return '';
    const key = parts.pop();
    const mods = new Set(parts.map((m) => m.toLowerCase()));
    const ordered = [];
    if (mods.has('mod') || mods.has('ctrl') || mods.has('meta') || mods.has('control')) {
        ordered.push('Mod');
    }
    if (mods.has('alt')) ordered.push('Alt');
    if (mods.has('shift')) ordered.push('Shift');
    const isLetter = key.length === 1 && /[a-z]/i.test(key);
    const normKey = isLetter ? key.toLowerCase() : key;
    ordered.push(normKey);
    return ordered.join('+');
}

export function comboFromKeyboardEvent(e) {
    if (e.isComposing) return null;
    if (['Control', 'Meta', 'Alt', 'AltGraph', 'Shift', 'Dead'].includes(e.key)) return null;
    if (isAltGraphSymbol(e)) {
        return normalizeKeyCombo(e.key);
    }
    const mods = [];
    if (e.metaKey || e.ctrlKey) mods.push('Mod');
    if (e.altKey) mods.push('Alt');
    const isLetter = e.key.length === 1 && /[a-z]/i.test(e.key);
    if (e.shiftKey && (isLetter || e.key.length > 1)) {
        mods.push('Shift');
    }
    const key = isLetter ? e.key.toLowerCase() : e.key;
    return normalizeKeyCombo([...mods, key].join('+'));
}

export function eventMatchesCombo(e, combo) {
    if (!combo || e.isComposing) return false;
    const normalized = normalizeKeyCombo(combo);
    if (!normalized) return false;
    const parts = normalized.split('+');
    const targetKey = parts.pop();
    const wantMod = parts.includes('Mod');
    const wantAlt = parts.includes('Alt');
    const wantShift = parts.includes('Shift');

    // AltGr symbols (e.g. `[`, `]` on EU keyboards) set altKey/ctrlKey on Linux/Windows
    // even though the user typed a bare symbol character.
    const altGrSymbol = isAltGraphSymbol(e);
    const hasMod = altGrSymbol ? Boolean(e.metaKey) : Boolean(e.metaKey || e.ctrlKey);
    const hasAlt = altGrSymbol ? false : Boolean(e.altKey);

    if (hasMod !== wantMod) return false;
    if (hasAlt !== wantAlt) return false;

    const isLetter = targetKey.length === 1 && /[a-z]/i.test(targetKey);
    if (wantShift && !e.shiftKey) return false;
    if (!wantShift && isLetter && e.shiftKey && !wantMod && !wantAlt) {
        return false;
    }

    if (isLetter) {
        return typeof e.key === 'string' && e.key.toLowerCase() === targetKey.toLowerCase();
    }
    return e.key === targetKey;
}

export function formatCombo(combo) {
    if (!combo) return 'Unbound';
    const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
    return combo
        .split('+')
        .map((part) => {
            if (part === 'Mod') return isMac ? '⌘' : 'Ctrl+';
            if (part === 'Alt') return isMac ? '⌥' : 'Alt+';
            if (part === 'Shift') return isMac ? '⇧' : 'Shift+';
            if (part === ' ') return 'Space';
            return part.length === 1 ? part.toUpperCase() : part;
        })
        .join('')
        .replace(/\+$/, '');
}

export function toAriaKeyShortcut(combo) {
    if (!combo) return '';
    return combo.replace(/^Mod\+/, 'Control+').replace(/^\+$/, 'Plus');
}

export function createShortcutManager({ storage = globalThis.localStorage, onChange } = {}) {
    let overrides = {};
    try {
        const raw = storage?.getItem(STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') overrides = parsed;
        }
    } catch {
        // Ignore malformed localStorage payload
    }

    function save() {
        try {
            if (Object.keys(overrides).length === 0) storage?.removeItem(STORAGE_KEY);
            else storage?.setItem(STORAGE_KEY, JSON.stringify(overrides));
        } catch {
            // Ignore quota errors
        }
        onChange?.();
    }

    function getBinding(id) {
        if (id in overrides) return overrides[id];
        return DEFS_BY_ID.get(id)?.defaultCombo ?? '';
    }

    function setBinding(id, combo) {
        const def = DEFS_BY_ID.get(id);
        if (!def) return;
        const normalized = combo ? normalizeKeyCombo(combo) : '';
        // Unbind conflicting actions in overlapping scopes so new bindings are never shadowed.
        if (normalized) {
            for (const other of SHORTCUT_DEFS) {
                if (other.id === id) continue;
                const overlaps =
                    other.scope === def.scope ||
                    (def.scope === 'drawer' && other.allowInDrawer) ||
                    (other.scope === 'drawer' && def.allowInDrawer);
                if (overlaps && getBinding(other.id) === normalized) {
                    overrides[other.id] = '';
                }
            }
        }
        if (normalized === def.defaultCombo) delete overrides[id];
        else overrides[id] = normalized;
        save();
    }

    function resetDefaults() {
        overrides = {};
        save();
    }

    function matchEvent(e, { drawerOpen = false } = {}) {
        const editable = isEditableTarget(e.target);
        for (const def of SHORTCUT_DEFS) {
            if (drawerOpen) {
                if (def.scope !== 'drawer' && !def.allowInDrawer) continue;
            } else if (def.scope !== 'global') {
                continue;
            }
            if (editable && !def.allowInInput) continue;
            const binding = getBinding(def.id);
            if (binding && eventMatchesCombo(e, binding)) return def.id;
        }
        return null;
    }

    function syncAriaKeyShortcuts(root = document) {
        for (const el of root.querySelectorAll('[data-shortcut-id]')) {
            const id = el.getAttribute('data-shortcut-id');
            if (!id) continue;
            const binding = getBinding(id);
            if (binding) el.setAttribute('aria-keyshortcuts', toAriaKeyShortcut(binding));
            else el.removeAttribute('aria-keyshortcuts');
            const hint = el.querySelector('.kbd-hint[data-shortcut-hint]');
            if (hint) hint.textContent = formatCombo(binding);
        }
    }

    return {
        defs: SHORTCUT_DEFS,
        getBinding,
        setBinding,
        resetDefaults,
        matchEvent,
        syncAriaKeyShortcuts,
    };
}
