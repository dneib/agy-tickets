import { esc } from '../ui-helpers/ui-helpers.js';
export function createCommandPalette({ dialogEl, inputEl, listEl, getItems }) {
    let cmdIndex = 0;
    let cmdResults = [];
    function render() {
        cmdResults = getItems(inputEl.value);
        if (cmdIndex >= cmdResults.length) cmdIndex = 0;
        listEl.innerHTML = cmdResults.length
            ? cmdResults
                  .map(
                      (item, idx) =>
                          '<button type="button" class="cmd-item' +
                          (idx === cmdIndex ? ' active' : '') +
                          '" data-cmd-idx="' +
                          idx +
                          '">' +
                          '<span>' +
                          esc(item.label) +
                          '</span>' +
                          '<span class="updated-label">' +
                          esc(item.hint) +
                          '</span>' +
                          '</button>',
                  )
                  .join('')
            : '<div class="empty">No matching commands or tickets</div>';
        for (const btn of listEl.querySelectorAll('[data-cmd-idx]')) {
            btn.addEventListener('click', () => {
                const idx = Number(btn.getAttribute('data-cmd-idx'));
                dialogEl.close();
                cmdResults[idx]?.run();
            });
        }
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
    inputEl.addEventListener('input', () => {
        cmdIndex = 0;
        render();
    });
    inputEl.addEventListener('keydown', (e) => {
        if (!cmdResults.length) return;
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            cmdIndex = (cmdIndex + 1) % cmdResults.length;
            render();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            cmdIndex = (cmdIndex - 1 + cmdResults.length) % cmdResults.length;
            render();
        } else if (e.key === 'Enter') {
            e.preventDefault();
            const chosen = cmdResults[cmdIndex];
            dialogEl.close();
            chosen?.run();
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
