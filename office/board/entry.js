/**
 * Office add-on entry: the PINS & LISTS board (pins with notes, county lists),
 * shared through the mapboard service (gev proxies it at /_board).
 *
 * This file stays small. It adds the panel shell to gev's left rail (or, on
 * a phone, a launcher and a bottom sheet) and loads the board itself once
 * the app has settled, so a first visit stays quiet. The county map (5 MB)
 * loads only when someone opens the County lists tab.
 */
import './board.css';
import { watch } from 'vue';
import { usePanelChromeStore } from '../../src/ui/stores/panelChrome.js';
import { usePinnedStore } from '../../src/ui/stores/pinned.js';
import { registerPinsLayer } from './pinsLayer.js';

// Stories is off in the office (vite.office.config.js); its SAVE TO STORIES
// button in AUTHORING would lead nowhere, so board.css hides it.
if (typeof __OFFICE_STORIES__ !== 'undefined' && !__OFFICE_STORIES__)
  document.documentElement.classList.add('office-stories-off');

const PANEL_ID = 'office-board';
const RAIL_ICON = 'location_on';
const SETTLE_MS = 4000;
/** Whether the shared pins show (main.js reads the same key). */
const PINS_KEY = 'office-board:pins-visible';
const LAYER_TRIES = 15;
const LAYER_RETRY_MS = 2000;
/** gev pins that are a spot on the map (not a camera, a station or a flight). */
const SHARED_PIN_KINDS = new Set(['view', 'place']);

function waitFor(test, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const value = test();
      if (value) return resolve(value);
      if (Date.now() - started > timeoutMs) return resolve(null);
      setTimeout(tick, 250);
    };
    tick();
  });
}

const ICON_PIN =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 4.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z"/></svg>';
const ICON_CLOSE =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.4 5.3 12 10.9l5.6-5.6 1.1 1.1-5.6 5.6 5.6 5.6-1.1 1.1-5.6-5.6-5.6 5.6-1.1-1.1 5.6-5.6-5.6-5.6Z"/></svg>';

// The Pinia that gev's panel rail publishes to. Not simply the active one:
// in a built app another Pinia can be active when this runs, and its copy of
// the store never changes.
function railPinia() {
  for (const el of document.querySelectorAll('[data-v-app]')) {
    const pinia = el.__vue_app__?.config?.globalProperties?.$pinia;
    if (pinia?._s?.has?.('gev-panel-chrome')) return pinia;
  }
  return null;
}

function buildShell() {
  const panel = document.createElement('div');
  panel.id = PANEL_ID;
  panel.dataset.panelId = PANEL_ID;
  panel.className = 'panel-collapsible collapsed office-board';
  panel.innerHTML = `
    <div data-panel-surface class="ob-surface">
      <header data-panel-header class="ob-header">
        <button type="button" class="ob-grab" aria-label="Make the sheet taller" hidden></button>
        <span class="ob-header-icon">${ICON_PIN}</span>
        <h2 class="panel-title panel-surface-title">PINS &amp; LISTS</h2>
        <button type="button" class="ob-close" aria-label="Close Pins and lists">${ICON_CLOSE}</button>
      </header>
      <div data-panel-body data-rail-scroller class="ob-body">
        <div class="ob-mount"><p class="ob-boot">Loading the board…</p></div>
      </div>
    </div>`;
  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.className = 'ob-launcher';
  launcher.setAttribute('aria-label', 'Pins, notes and county lists');
  launcher.title = 'Pins, notes and county lists';
  launcher.innerHTML = ICON_PIN;
  launcher.hidden = true;
  return {
    panel,
    launcher,
    mount: panel.querySelector('.ob-mount'),
    body: panel.querySelector('.ob-body'),
    close: panel.querySelector('.ob-close'),
    grab: panel.querySelector('.ob-grab'),
  };
}

async function boot() {
  const gev = await waitFor(
    () =>
      window.__godsEyeView?.viewer &&
      document.getElementById('left-panel-stack') &&
      window.__godsEyeView,
    180_000,
  );
  if (!gev) return;
  const stack = document.getElementById('left-panel-stack');
  const shell = buildShell();
  const { panel, launcher } = shell;
  const pinia = await waitFor(railPinia, 30_000);
  const chrome = usePanelChromeStore(pinia ?? undefined);
  const isMobile = () => document.body.classList.contains('mobile-shell');
  const railItem = () => document.querySelector(`[data-rail-item="${PANEL_ID}"]`);

  let board = null;
  let loading = null;
  const loadBoard = () =>
    (loading ??= import('./main.js')
      .then(({ createBoard }) => {
        board = createBoard({ gev, shell: api, pinia });
        board.setMobile(isMobile());
        board.setOpen(isOpen());
        watch(() => board.pins.value.length, () => pinsLayer?.invalidate(), { immediate: true });
        return board;
      })
      .catch((error) => {
        loading = null;
        shell.mount.innerHTML = '';
        const p = document.createElement('p');
        p.className = 'ob-boot ob-boot--error';
        p.textContent = `The board could not load: ${error.message}`;
        shell.mount.append(p);
        console.error('office board failed to load', error);
      }));

  const isOpen = () => !panel.classList.contains('collapsed');
  function present(open) {
    panel.classList.toggle('collapsed', !open);
    launcher.setAttribute('aria-expanded', String(open));
    launcher.classList.toggle('is-open', open);
    if (!open) setPeek(false);
    sheetState();
    if (open) loadBoard();
    board?.setOpen(open);
  }

  // Phone sheet: tall for reading and typing, short ("peek") while picking
  // on the map. gev's search dock hides under an open sheet, as it does under
  // gev's own sheets, and the map credits ride above it.
  const isPeek = () => panel.classList.contains('ob-sheet--peek');
  function setPeek(on) {
    panel.classList.toggle('ob-sheet--peek', on);
    shell.grab.setAttribute('aria-label', on ? 'Make the sheet taller' : 'Make the sheet shorter');
    sheetState();
  }
  function sheetState() {
    const sheet = isMobile() && isOpen();
    document.body.classList.toggle('office-board-sheet', sheet);
    shell.grab.hidden = !isMobile();
    measureCover();
  }
  function measureCover() {
    const cover = isMobile() && isOpen() ? Math.max(0, innerHeight - panel.getBoundingClientRect().top) : 0;
    document.body.style.setProperty('--ob-sheet-cover', `${Math.round(cover)}px`);
    return cover;
  }
  new ResizeObserver(() => measureCover()).observe(panel);
  shell.grab.addEventListener('click', () => setPeek(!isPeek()));

  // Desktop: PanelChrome owns disclosure (one open panel per side); the
  // rail asks it, and this mirrors what it presents.
  watch(
    () => chrome.panels[PANEL_ID]?.collapsed,
    (collapsed) => {
      if (collapsed === undefined || isMobile()) return;
      present(!collapsed);
    },
  );

  const api = {
    mount: shell.mount,
    /** A pin was just saved: make sure the shared pins are on. */
    showPins() {
      // Saving a pin is a person's choice to see pins: remembered.
      if (pinsLayer) pinsLayer.setEnabled(true, 'user');
      else board?.setPinsVisible(true);
    },
    setPeek(on) {
      if (isMobile()) setPeek(on);
    },
    /** Share of the screen height the open sheet covers (0 on a desktop). */
    coverFraction() {
      return innerHeight ? measureCover() / innerHeight : 0;
    },
    open() {
      if (isOpen()) return;
      if (isMobile()) present(true);
      else railItem()?.click();
    },
    close() {
      if (!isOpen()) return;
      if (isMobile()) present(false);
      else railItem()?.click();
    },
    focusEditor() {
      requestAnimationFrame(() =>
        panel.querySelector('.ob-editor-title')?.focus({ preventScroll: false }),
      );
    },
    scrollToPin(id) {
      requestAnimationFrame(() =>
        panel
          .querySelector(`[data-pin="${CSS.escape(id ?? '')}"]`)
          ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }),
      );
    },
  };

  shell.close.addEventListener('click', () => api.close());
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && !board?.state.dropping) {
      api.close();
      railItem()?.focus();
    }
  });
  launcher.addEventListener('click', () => {
    if (isOpen()) return api.close();
    // One sheet at a time on a phone: close gev's own sheet first.
    document.querySelector('#mobile-tab-bar [aria-pressed="true"], #mobile-tab-bar [aria-selected="true"]')?.click();
    present(true);
  });

  // Where the panel lives: the left rail on a desktop, a sheet on a phone.
  function place() {
    const mobile = isMobile();
    panel.classList.toggle('ob-sheet', mobile);
    launcher.hidden = !mobile;
    sheetState();
    if (mobile && panel.parentElement !== document.body) {
      present(false);
      document.body.append(panel);
    } else if (!mobile && panel.parentElement !== stack) {
      stack.append(panel);
      // Back on a desktop the rail decides again.
      present(chrome.panels[PANEL_ID]?.collapsed === false);
    }
    board?.setMobile(mobile);
  }
  document.body.append(launcher);
  place();
  new MutationObserver(() => {
    place();
    // A gev sheet opening on a phone closes this one.
    if (isMobile() && document.body.hasAttribute('data-mobile-sheet') && isOpen()) present(false);
  }).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-mobile-sheet'] });

  // The rail shows a generic glyph for panels it has no entry for.
  const fixIcon = () => {
    const icon = railItem()?.querySelector('.ui-icon');
    if (icon && icon.textContent !== RAIL_ICON) icon.textContent = RAIL_ICON;
  };
  const rail = document.querySelector('.gev-panel-rail--left');
  if (rail) new MutationObserver(fixIcon).observe(rail, { childList: true, subtree: true, characterData: true });
  fixIcon();

  // "Office pins" in LAYERS switches the shared pins on and off. gev takes
  // runtime layers only once its own are sealed, so it is asked a few times.
  let pinsLayer = null;
  const pinsOn = () => {
    try {
      return JSON.parse(localStorage.getItem(PINS_KEY) ?? 'true') !== false;
    } catch {
      return true;
    }
  };
  const joinLayers = (tries = 0) => {
    pinsLayer = registerPinsLayer(gev.dataManager, {
      startOn: pinsOn(),
      count: () => board?.pins.value.length ?? 0,
      setOn(on) {
        board?.setPinsVisible(on);
      },
      remember(on) {
        try {
          localStorage.setItem(PINS_KEY, JSON.stringify(on));
        } catch {
          // Private mode: the switch still works for this visit.
        }
      },
    });
    if (!pinsLayer && tries < LAYER_TRIES) setTimeout(() => joinLayers(tries + 1), LAYER_RETRY_MS);
  };
  joinLayers();

  // gev's own pin button keeps a view or a place in this tab only, and it
  // is gone on reload. Here it also saves a shared pin, so everyone in the
  // office sees it (one way: unpinning in gev leaves the shared pin).
  // `toggle` calls `pin` inside the store, so both are watched.
  if (pinia) {
    usePinnedStore(pinia).$onAction(({ name, args, store, after }) => {
      if (name !== 'pin' && name !== 'toggle') return;
      const entry = args[0];
      const at = entry?.identity;
      if (!SHARED_PIN_KINDS.has(entry?.kind) || !Number.isFinite(at?.lat) || !Number.isFinite(at?.lon)) return;
      const was = store.isPinned(entry.key);
      after(() => {
        if (was || !store.isPinned(entry.key)) return;
        // A view with no place near it is called "This view" (in any
        // language); the board names it by its coordinates instead.
        const title = entry.kind === 'view' && !entry.viewPlace ? '' : entry.title || at.label;
        loadBoard().then((b) => b?.shareFromGev({ title, lon: at.lon, lat: at.lat }));
      });
    });
  }

  // Shared pins appear once the app has settled, without opening anything.
  const settle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 1));
  setTimeout(() => settle(() => loadBoard(), { timeout: 5000 }), SETTLE_MS);
}

boot();
