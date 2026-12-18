import assert from 'node:assert/strict';
import test from 'node:test';

type ShortcutsModule = {
  comboFromKeyboardEvent: (e: Record<string, unknown>) => string | null;
  eventMatchesCombo: (e: Record<string, unknown>, combo: string) => boolean;
  createShortcutManager: (opts?: {
    storage?: {
      getItem: (k: string) => string | null;
      setItem: (k: string, v: string) => void;
      removeItem: (k: string) => void;
    };
  }) => {
    getBinding: (id: string) => string;
    setBinding: (id: string, combo: string) => void;
    resetDefaults: () => void;
    matchEvent: (e: Record<string, unknown>, opts?: { drawerOpen?: boolean }) => string | null;
  };
};

const modulePath = '../ui/keyboard/shortcuts.js';
const { comboFromKeyboardEvent, createShortcutManager, eventMatchesCombo } = (await import(
  modulePath
)) as ShortcutsModule;

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => map.set(k, v),
    removeItem: (k: string) => map.delete(k),
  };
}

function keyEvt(overrides: Record<string, unknown>) {
  return {
    key: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    target: null,
    getModifierState: () => false,
    ...overrides,
  };
}

void test('eventMatchesCombo handles AltGr symbols, QWERTZ shifted punctuation, and IME composition', () => {
  // German QWERTZ AltGr+8 -> '[' (sets altKey + ctrlKey or AltGraph)
  assert.equal(
    eventMatchesCombo(
      keyEvt({
        key: '[',
        altKey: true,
        ctrlKey: true,
        getModifierState: (m: string) => m === 'AltGraph',
      }),
      '[',
    ),
    true,
  );
  assert.equal(eventMatchesCombo(keyEvt({ key: ']', altKey: true }), ']'), true);
  assert.equal(
    comboFromKeyboardEvent(
      keyEvt({ key: '[', altKey: true, getModifierState: (m: string) => m === 'AltGraph' }),
    ),
    '[',
  );

  // German QWERTZ Shift+7 -> '/' and Shift+ß -> '?'
  assert.equal(eventMatchesCombo(keyEvt({ key: '/', shiftKey: true }), '/'), true);
  assert.equal(eventMatchesCombo(keyEvt({ key: '?', shiftKey: true }), '?'), true);

  // Mod+k matches Ctrl+k and Meta+k
  assert.equal(eventMatchesCombo(keyEvt({ key: 'k', ctrlKey: true }), 'Mod+k'), true);
  assert.equal(eventMatchesCombo(keyEvt({ key: 'K', metaKey: true }), 'Mod+k'), true);
  assert.equal(eventMatchesCombo(keyEvt({ key: 'k' }), 'Mod+k'), false);

  // IME composing events are ignored
  assert.equal(eventMatchesCombo(keyEvt({ key: 'j', isComposing: true }), 'j'), false);
});

void test('createShortcutManager resolves scope overlaps, auto-unbinds conflicts, and persists overrides', () => {
  const storage = makeStorage();
  const mgr = createShortcutManager({ storage });

  // j/k and ? work in both workspace and drawer; f only works in drawer
  assert.equal(mgr.matchEvent(keyEvt({ key: 'j' }), { drawerOpen: false }), 'nextTicket');
  assert.equal(mgr.matchEvent(keyEvt({ key: 'j' }), { drawerOpen: true }), 'nextTicket');
  assert.equal(mgr.matchEvent(keyEvt({ key: '?', shiftKey: true }), { drawerOpen: true }), 'help');
  assert.equal(mgr.matchEvent(keyEvt({ key: 'f' }), { drawerOpen: false }), null);
  assert.equal(mgr.matchEvent(keyEvt({ key: 'f' }), { drawerOpen: true }), 'drawerFollowup');

  // Rebinding toggleLogs to 'j' unbinds nextTicket so it is never shadowed
  mgr.setBinding('toggleLogs', 'j');
  assert.equal(mgr.getBinding('toggleLogs'), 'j');
  assert.equal(mgr.getBinding('nextTicket'), '');
  assert.equal(mgr.matchEvent(keyEvt({ key: 'j' }), { drawerOpen: false }), 'toggleLogs');

  // Reloading from storage preserves overrides; resetDefaults restores defaults
  const reloaded = createShortcutManager({ storage });
  assert.equal(reloaded.getBinding('toggleLogs'), 'j');
  assert.equal(reloaded.getBinding('nextTicket'), '');
  reloaded.resetDefaults();
  assert.equal(reloaded.getBinding('toggleLogs'), 'l');
  assert.equal(reloaded.getBinding('nextTicket'), 'j');
});
