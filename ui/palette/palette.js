import { esc } from '../ui-helpers/ui-helpers.js';

export function createCommandPalette({ dialogEl, inputEl, listEl, getItems }) {
    let cmdIndex = 0;
    let cmdResults = [];

    function syncActiveOption() {
        const options = listEl.querySelectorAll('[data-cmd-idx]');
        let activeId = '';
        for (const opt of options) {
            const isActive = Number(opt.getAttribute('data-cmd-idx')) === cmdIndex;
            opt.classList.toggle('active', isActive);
            opt.setAttribute('aria-selected', String(isActive));
            if (isActive) {
                activeId = opt.id;
                opt.scrollIntoView({ block: 'nearest' });
            }
        }
        if (activeId) inputEl.setAttribute('aria-activedescendant', activeId);
        else inputEl.removeAttribute('aria-activedescendant');
    }

    function render() {
        cmdResults = getItems(inputEl.value);
        if (cmdIndex >= cmdResults.length) cmdIndex = 0;
        listEl.innerHTML = cmdResults.length
            ? cmdResults
                  .map(
                      (item, idx) =>
                          `<button type="button" id="cmd-opt-${idx}" role="option" aria-selected="${idx === cmdIndex}" class="cmd-item${idx === cmdIndex ? ' active' : ''}" data-cmd-idx="${idx}">` +
                          `<span>${esc(item.label)}</span>` +
                          `<span class="updated-label">${esc(item.hint)}</span>` +
                          `</button>`,
                  )
                  .join('')
            : '<div class="empty">No matching commands or tickets</div>';
        syncActiveOption();
    }

    function runItem(idx) {
        const chosen = cmdResults[idx];
        dialogEl.close();
        chosen?.run();
    }

    function open() {
        inputEl.value = '';
        cmdIndex = 0;
        render();
        dialogEl.showModal();
        inputEl.focus();
    }

    function close() {
        dialogEl.close();
    }

    listEl.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('[data-cmd-idx]') : null;
        if (!btn) return;
        runItem(Number(btn.getAttribute('data-cmd-idx')));
    });

    inputEl.addEventListener('input', () => {
        cmdIndex = 0;
        render();
    });

    inputEl.addEventListener('keydown', (e) => {
        if (!cmdResults.length) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            cmdIndex = (cmdIndex + 1) % cmdResults.length;
            syncActiveOption();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            cmdIndex = (cmdIndex - 1 + cmdResults.length) % cmdResults.length;
            syncActiveOption();
        } else if (e.key === 'Enter') {
            e.preventDefault();
            runItem(cmdIndex);
        }
    });

    dialogEl.addEventListener('click', (e) => {
        if (e.target === dialogEl) dialogEl.close();
    });

    return {
        open,
        close,
        isOpen: () => dialogEl.open,
    };
}
