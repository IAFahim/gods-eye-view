/**
 * The Regions board: shared county lists and pins with notes, for the office.
 * Data lives in the mapboard service; this module keeps a live copy, draws it
 * with mapLayer.js, and drives the panel (BoardPanel.vue).
 */
import { computed, createApp, markRaw, reactive, watch } from 'vue';
import BoardPanel from './BoardPanel.vue';
import { createBoardApi } from './api.js';
import { copyText, download, fileName, listCsv, listJson, listText } from './exporting.js';
import { createMapLayer } from './mapLayer.js';
import { rendererOf } from '../../src/render/rendererOf.js';
import { useEntityCardStore } from '../../src/ui/stores/entityCard.js';
import { placeIdentity } from '../../src/ui/placeCard.js';
import { ANNOTATION_COLOR_CSS } from '../../src/annotations/annotationPalette.js';
import { attachCardNote } from './cardNote.js';
import { joinNote, splitNote } from './markdown.js';
import { ago } from './time.js';

/** Pin colours: gev's own Draw colours (Optical Ice first, as Draw does). */
export const PIN_PALETTE = Object.freeze(Object.values(ANNOTATION_COLOR_CSS));
/** List colours: county fills need more of them, all distinct. */
export const PALETTE = [
  '#00d4ff',
  '#ff9f43',
  '#2ee59d',
  '#ff6b81',
  '#a78bfa',
  '#ffd32a',
  '#4dabf7',
  '#f368e0',
];
const KEYS = {
  name: 'office-board:name',
  draft: 'office-board:pin-draft',
  active: 'office-board:active-list',
  hidden: 'office-board:hidden-lists',
  pins: 'office-board:pins-visible',
};
const POLL_MS = 5000;
// With the live link up, changes arrive as notices; polling is only a net.
const LIVE_POLL_MS = 30_000;
const US_LOWER48 = [-125, 24.2, -66.9, 49.5];

/** A draft saved before the note box held title and note as one text. */
function draftFrom(draft) {
  if (!draft || typeof draft !== 'object') return null;
  if (typeof draft.text === 'string') return draft;
  const { title = '', note = '', ...rest } = draft;
  return { ...rest, text: joinNote(title, note) };
}

const read = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
};
const write = (key, value) => {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or full storage: the server copy is the real one anyway.
  }
};

const alpha = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

/**
 * The scene object the app hands its layers and tools. Pointer input is keyed
 * by it: a second dispatcher on the raw Cesium viewer would bridge the same
 * input twice, and the two bridges would end each other's claim. gev does not
 * publish it, so look for the object a renderer is bound to among the debug
 * handles (a bounded walk; null if it is not there).
 */
function findSceneHost(gev) {
  const seen = new WeakSet();
  const queue = Object.entries(gev)
    .filter(([key]) => key !== 'viewer' && key !== 'tileset')
    .map(([, value]) => [value, 0]);
  let visited = 0;
  while (queue.length && visited < 20000) {
    const [obj, depth] = queue.shift();
    if (!obj || typeof obj !== 'object' || seen.has(obj)) continue;
    seen.add(obj);
    visited++;
    try {
      if (rendererOf(obj)) return obj;
    } catch {
      // Not a scene object.
    }
    if (depth >= 6) continue;
    let keys = [];
    try {
      keys = Object.keys(obj);
    } catch {
      continue;
    }
    for (const key of keys.slice(0, 200)) {
      let value;
      try {
        value = obj[key];
      } catch {
        continue;
      }
      if (value && typeof value === 'object' && !(value instanceof Node)) queue.push([value, depth + 1]);
    }
  }
  return null;
}

/**
 * @param {object} options
 * @param {object} options.gev window.__godsEyeView
 * @param {object} options.shell The panel shell from entry.js.
 */
export function createBoard({ gev, shell, pinia = null }) {
  const viewer = gev.viewer;
  const requestRender = () => gev.requestRender?.() ?? viewer.scene.requestRender();

  const state = reactive({
    open: false,
    tab: 'pins',
    mobile: false,
    user: read(KEYS.name, ''),
    items: [],
    rev: 0,
    sync: 'connecting', // connecting | live | saving | offline
    error: '',
    toast: null, // {text, undo?}
    regionsReady: false,
    regionsError: '',
    focusSt: null,
    picking: true,
    pointerLost: false,
    dropping: false,
    editor: draftFrom(read(KEYS.draft, null)),
    saving: false,
    activeListId: read(KEYS.active, null),
    hiddenLists: read(KEYS.hidden, []),
    pinsVisible: read(KEYS.pins, true),
    selectedPin: null,
    now: Date.now(),
  });
  let regions = null;
  const api = createBoardApi({ user: () => state.user });
  /** gev's own card (Context); a shared pin opens there. */
  const cardStore = pinia ? useEntityCardStore(pinia) : null;

  const lists = computed(() =>
    state.items.filter((i) => i.kind === 'list' && !i.deletedAt),
  );
  const pins = computed(() =>
    state.items
      .filter((i) => i.kind === 'pin' && !i.deletedAt)
      .sort((a, b) => b.updatedAt - a.updatedAt),
  );
  const deleted = computed(() =>
    state.items.filter((i) => i.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt).slice(0, 20),
  );
  const activeList = computed(
    () => lists.value.find((l) => l.id === state.activeListId) ?? lists.value[0] ?? null,
  );
  /** geoid → lists that hold it (shown lists only), active list first. */
  const memberIndex = computed(() => {
    const index = new Map();
    const active = activeList.value;
    const shown = lists.value.filter(
      (l) => l === active || !state.hiddenLists.includes(l.id),
    );
    shown.sort((a, b) => (a === active ? -1 : b === active ? 1 : 0));
    for (const list of shown)
      for (const m of list.members ?? []) {
        const [scheme, code] = m.region.split(':');
        if (scheme !== 'us-county') continue;
        if (!index.has(code)) index.set(code, []);
        index.get(code).push(list);
      }
    return index;
  });

  const inActive = (geoid) =>
    Boolean(activeList.value?.members?.some((m) => m.region === `us-county:${geoid}`));

  // ---------- map ----------

  // The hover card floats above every panel, so it lives on <body>.
  const tip = document.createElement('div');
  tip.className = 'ob-tip';
  tip.hidden = true;
  document.body.append(tip);

  function showTip(hit, html) {
    if (!hit || !html) {
      tip.hidden = true;
      return;
    }
    tip.replaceChildren(...html);
    tip.hidden = false;
    const box = viewer.container.getBoundingClientRect();
    const px = box.left + hit.x;
    const py = box.top + hit.y;
    const x = px + 16 + tip.offsetWidth > innerWidth - 8 ? px - tip.offsetWidth - 16 : px + 16;
    const y = Math.max(8, py - tip.offsetHeight - 14);
    tip.style.transform = `translate(${Math.max(8, x)}px, ${y}px)`;
  }
  // A moving camera leaves the card behind; hide it until the next move.
  const offCameraMove = viewer.camera.moveStart.addEventListener(() => showTip(null));
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  const host = findSceneHost(gev);
  if (!host)
    console.warn('[office board] the scene object was not found; map clicks may reach other layers too');
  const layer = createMapLayer({
    viewer,
    host,
    requestRender,
    onHover(hit) {
      if (!hit || !regions || !state.open) {
        layer.setHover({});
        showTip(null);
        return;
      }
      if (state.dropping) {
        layer.setHover({});
        showTip(hit, [el('strong', null, 'Drop a pin here'), el('span', null, `${hit.lat.toFixed(4)}, ${hit.lon.toFixed(4)}`)]);
        return;
      }
      const county = state.focusSt ? regions.countyIn(state.focusSt, hit.lon, hit.lat) : null;
      if (county) {
        layer.setHover({ geoid: county.geoid }, colorIfSelected);
        const list = activeList.value;
        const has = inActive(county.geoid);
        const others = (memberIndex.value.get(county.geoid) ?? []).filter((l) => l !== list);
        showTip(hit, [
          el('strong', null, `${county.full}, ${county.st}`),
          el('span', 'ob-tip-meta', `FIPS ${county.geoid}${others.length ? ` · also in ${others.map((l) => l.data.name).join(', ')}` : ''}`),
          el('span', has ? 'ob-tip-act ob-tip-remove' : 'ob-tip-act', list ? `Click to ${has ? 'remove from' : 'add to'} “${list.data.name}”` : 'Click to start a list'),
        ]);
        return;
      }
      const st = regions.stateAt(hit.lon, hit.lat);
      layer.setHover({ st: st?.st ?? null });
      if (!st) return showTip(null);
      const picked = st.counties.filter((c) => inActive(c.geoid)).length;
      showTip(hit, [
        el('strong', null, st.name),
        el('span', 'ob-tip-meta', `${st.counties.length} counties${picked ? ` · ${picked} in your list` : ''}`),
        el('span', 'ob-tip-act', 'Click to open its counties'),
      ]);
    },
    onGroundClick(at) {
      showTip(null);
      if (state.dropping) return startPinAt(at);
      if (!regions || state.tab !== 'lists') return;
      const county = state.focusSt ? regions.countyIn(state.focusSt, at.lon, at.lat) : null;
      if (county) return toggleCounty(county.geoid);
      const st = regions.stateAt(at.lon, at.lat);
      if (st) focusState(st.st, { fly: true });
    },
    onPinClick(id) {
      openCard(id);
    },
    onPointerLost() {
      state.pointerLost = true;
      state.dropping = false;
      showTip(null);
    },
  });

  function colorIfSelected(geoid) {
    const holders = memberIndex.value.get(geoid);
    return holders?.length ? holders[0].data.color : null;
  }

  layer.setFillColors((geoid, hovered) => {
    const holders = memberIndex.value.get(geoid);
    const active = activeList.value;
    if (holders?.length) {
      const first = holders[0];
      const strong = first === active;
      return alpha(first.data.color, hovered ? (strong ? 0.66 : 0.5) : strong ? 0.44 : 0.26);
    }
    if (hovered) return 'rgba(220,240,255,0.18)';
    return null;
  });

  // Which states need fill primitives: the focused one and any holding a shown county.
  function refreshFills() {
    if (!regions) return;
    const sts = new Set();
    if (state.focusSt) sts.add(state.focusSt);
    for (const geoid of memberIndex.value.keys()) {
      const c = regions.counties.get(geoid);
      if (c) sts.add(c.st);
    }
    layer.ensureFills(sts);
    layer.recolor();
    layer.refreshCountyLabels(colorIfSelected);
    clearTimeout(selectionTimer);
    // Rebuilt a moment after the last change: a burst of clicks builds once.
    selectionTimer = setTimeout(() => {
      layer.setSelection(
        [...memberIndex.value].map(([geoid, holders]) => ({ geoid, color: holders[0].data.color })),
      );
    }, 120);
  }
  let selectionTimer = 0;
  watch(memberIndex, refreshFills);

  // The pointer is held only while it is being used for this board.
  function updatePointer() {
    const want =
      state.open &&
      !state.pointerLost &&
      (state.dropping || (state.tab === 'lists' && state.picking && state.regionsReady));
    if (want) layer.holdPointer();
    else layer.releasePointer();
    if (!want) showTip(null);
  }
  watch(
    () => [state.open, state.tab, state.picking, state.dropping, state.regionsReady, state.pointerLost],
    updatePointer,
  );
  watch(
    () => [state.open, state.tab, state.regionsReady],
    () => layer.setShowStates(state.open && state.tab === 'lists' && state.regionsReady),
  );
  watch(
    () => [pins.value, state.selectedPin],
    () => layer.setPins(pins.value, { selected: state.selectedPin }),
    { immediate: true },
  );
  watch(
    () => state.pinsVisible,
    (on) => {
      // Only a person's switch in LAYERS is remembered (pinsLayer.js): gev
      // also hides layers on teardown and for its own modes.
      layer.setPinsVisible(on);
    },
    { immediate: true },
  );
  watch(() => state.editor, (draft) => write(KEYS.draft, draft), { deep: true });

  // ---------- sync ----------

  function apply(snapshot) {
    if (!snapshot) return;
    state.items = snapshot.items;
    state.rev = snapshot.rev;
  }

  let polling = false;
  let again = false;
  let lastSynced = 0;
  async function sync() {
    // A change notice during a read must not be lost: read once more after.
    if (polling) {
      again = true;
      return;
    }
    polling = true;
    try {
      apply(await api.snapshot());
      lastSynced = Date.now();
      if (state.sync !== 'saving') state.sync = 'live';
    } catch (error) {
      state.sync = 'offline';
      if (!state.error) state.error = error.message;
    } finally {
      polling = false;
      if (again) {
        again = false;
        sync();
      }
    }
  }
  const pollTimer = setInterval(() => {
    state.now = Date.now();
    if (document.visibilityState !== 'visible') return;
    if (liveUp && Date.now() - lastSynced < LIVE_POLL_MS) return;
    sync();
  }, POLL_MS);
  const onVisible = () => document.visibilityState === 'visible' && sync();
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);

  // ---------- live pointers ----------
  // Everyone's pointer on the globe and faces in the top bar (presence.js).
  // The same socket says when the board changed, so pins and lists refresh
  // at once. GEV_OFFICE_LIVE=0 at build time leaves it out.
  let presence = null;
  let liveUp = false;
  let destroyed = false;
  if (typeof __OFFICE_LIVE__ === 'undefined' || __OFFICE_LIVE__) {
    import('./presence.js')
      .then(({ createPresence }) => {
        if (destroyed) return;
        presence = createPresence({
          viewer,
          host,
          board: 'office',
          getName: () => state.user,
          setName: (name) => board.setUser(name),
          onRev: (rev) => rev !== state.rev && sync(),
          onState: ({ status }) => {
            liveUp = status === 'live';
          },
        });
      })
      .catch((error) => console.warn('[office board] live pointers are off:', error));
  }

  /** Run a write; on success refresh, on failure explain and give the data back. */
  async function save(run, { undo, done } = {}) {
    state.sync = 'saving';
    state.error = '';
    try {
      const result = await run();
      state.sync = 'live';
      api.forget();
      await sync();
      if (done) toast(done, undo);
      return result;
    } catch (error) {
      state.sync = error.offline ? 'offline' : 'live';
      state.error = error.offline
        ? 'Not saved: the board server cannot be reached. Try again in a moment.'
        : `Not saved: ${error.message}`;
      api.forget();
      sync();
      throw error;
    }
  }

  let toastTimer = 0;
  function toast(text, undo) {
    clearTimeout(toastTimer);
    state.toast = { text, undo: undo ? markRaw(undo) : null };
    toastTimer = setTimeout(() => (state.toast = null), undo ? 8000 : 3500);
  }

  // ---------- regions ----------

  let regionsLoading = null;
  function ensureRegions() {
    if (regions || regionsLoading) return regionsLoading;
    regionsLoading = import('./regions.js')
      .then((m) => m.loadRegions())
      .then((r) => {
        regions = markRaw(r);
        layer.setRegions(regions);
        state.regionsReady = true;
        state.regionsError = '';
        refreshFills();
        // Bring the US into view, unless the camera already looks at it.
        const cam = viewer.camera.positionCartographic;
        const lon = (cam.longitude * 180) / Math.PI;
        const lat = (cam.latitude * 180) / Math.PI;
        const overUs = lon > -172 && lon < -60 && lat > 15 && lat < 72 && cam.height < 7e6;
        if (!state.focusSt && !overUs) flyTo(US_LOWER48, { pad: 0.04 });
      })
      .catch((error) => {
        state.regionsError = `Could not load the county map: ${error.message}`;
      })
      .finally(() => {
        regionsLoading = null;
      });
    return regionsLoading;
  }

  function focusState(st, { fly = false } = {}) {
    state.focusSt = st;
    // On a phone the sheet shrinks so the state's counties can be tapped.
    shell.setPeek?.(Boolean(st));
    layer.setFocus(st, colorIfSelected);
    refreshFills();
    if (!regions) return;
    if (st && fly) flyTo(regions.states.get(st).bbox);
    if (!st && fly) flyTo(US_LOWER48, { pad: 0.04 });
  }

  async function ensureList() {
    if (activeList.value) return activeList.value;
    const { item } = await save(() =>
      api.create('list', { name: 'My list', color: PALETTE[lists.value.length % PALETTE.length] }),
    );
    setActiveList(item.id);
    return item;
  }

  /** Change membership at once on screen, then on the server. */
  async function changeMembers(add, remove, label) {
    const list = await ensureList();
    const local = lists.value.find((l) => l.id === list.id) ?? list;
    const before = local.members ? [...local.members] : [];
    const addRefs = add.map((g) => `us-county:${g}`);
    const removeRefs = new Set(remove.map((g) => `us-county:${g}`));
    local.members = [
      ...before.filter((m) => !removeRefs.has(m.region)),
      ...addRefs
        .filter((r) => !before.some((m) => m.region === r))
        .map((region) => ({ region, addedAt: Date.now(), addedBy: state.user || 'you' })),
    ];
    try {
      await save(() => api.members(list.id, { add: addRefs, remove: [...removeRefs] }), {
        done: label,
        undo:
          add.length + remove.length > 1
            ? () => changeMembers(remove, add, 'Undone')
            : null,
      });
    } catch {
      local.members = before;
    }
  }

  function toggleCounty(geoid) {
    if (inActive(geoid)) return changeMembers([], [geoid]);
    return changeMembers([geoid], []);
  }

  function setActiveList(id) {
    state.activeListId = id;
    write(KEYS.active, id);
  }

  // ---------- pins ----------

  /**
   * Open gev's own card for a shared pin: the place card for its spot, with
   * the note under its buttons (cardNote.js). Without gev's card store the
   * board's list shows it instead.
   */
  function openCard(id, { fly = false } = {}) {
    const pin = pins.value.find((p) => p.id === id);
    if (!pin) return;
    state.selectedPin = id;
    if (!cardStore) return selectPin(id, { open: true, fly });
    if (fly) layer.flyToPin(pin);
    cardStore.select(placeIdentity({ name: pin.data.title, lat: pin.lat, lon: pin.lon, from: 'spot' }), {
      explicit: true,
    });
  }

  function startPinAt(at) {
    state.dropping = false;
    state.selectedPin = null;
    state.editor = {
      id: null,
      lon: Number(at.lon.toFixed(6)),
      lat: Number(at.lat.toFixed(6)),
      height: Math.round(Math.max(0, Math.min(8000, at.height || 0))),
      text: '',
      color: state.editor?.color ?? PIN_PALETTE[0],
    };
    shell.setPeek?.(false);
    shell.focusEditor?.();
  }

  // Frame a box in the part of the screen the phone sheet leaves open.
  function flyTo(box, options = {}) {
    layer.flyToBox(box, { ...options, bottomCover: shell.coverFraction?.() ?? 0 });
  }

  function selectPin(id, { open = false, fly = false } = {}) {
    state.selectedPin = id;
    if (open) {
      state.tab = 'pins';
      shell.open();
    }
    const pin = pins.value.find((p) => p.id === id);
    if (pin && fly) layer.flyToPin(pin);
    shell.scrollToPin?.(id);
  }

  const sharing = new Set();
  /** Save a shared pin for a spot gev pinned (see shareFromGev). */
  async function shareSpot({ title, lon, lat }) {
    for (let i = 0; !lastSynced && i < 40; i++) await new Promise((r) => setTimeout(r, 250));
    const same = pins.value.find((p) => Math.abs(p.lon - lon) < 2e-5 && Math.abs(p.lat - lat) < 2e-5);
    if (same) {
      state.selectedPin = same.id;
      toast(`Already shared: “${same.data.title}”`);
      return same;
    }
    const ground = await layer.groundHeight(lon, lat);
    const height = Math.round(Math.max(0, Math.min(8000, ground)));
    const name = title || `View at ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    try {
      const result = await save(
        () =>
          api.create(
            'pin',
            { title: name.slice(0, 120), note: '', color: PIN_PALETTE[0], height },
            { lon, lat },
          ),
        { done: 'Pin saved for everyone' },
      );
      state.selectedPin = result.item.id;
      shell.showPins?.();
      return result.item;
    } catch {
      return null; // save() already says why on the board.
    }
  }

  const board = {
    state,
    lists,
    pins,
    deleted,
    activeList,
    memberIndex,
    PALETTE,
    PIN_PALETTE,
    get regions() {
      return regions;
    },
    inActive,

    setOpen(open) {
      state.open = open;
      if (open) {
        state.pointerLost = false;
        sync();
        if (state.tab === 'lists') ensureRegions();
      } else {
        state.dropping = false;
        showTip(null);
      }
    },
    setMobile(mobile) {
      state.mobile = mobile;
    },
    setTab(tab) {
      state.tab = tab;
      state.pointerLost = false;
      if (tab === 'lists') ensureRegions();
      if (tab !== 'pins') state.dropping = false;
    },
    retryRegions: ensureRegions,
    setUser(name) {
      state.user = String(name || '').trim().slice(0, 60);
      write(KEYS.name, state.user);
      presence?.rename(state.user);
    },
    resumePointer() {
      state.pointerLost = false;
      state.picking = true;
    },
    focusState,
    flyToCounty(geoid) {
      const c = regions?.counties.get(geoid);
      if (!c) return;
      if (state.focusSt !== c.st) focusState(c.st);
      flyTo(c.bbox, { pad: 0.6 });
    },
    toggleCounty,
    addState(st) {
      const s = regions?.states.get(st);
      if (!s) return;
      const add = s.counties.filter((c) => !inActive(c.geoid)).map((c) => c.geoid);
      if (add.length) changeMembers(add, [], `Added ${add.length} counties in ${s.name}`);
    },
    clearState(st) {
      const s = regions?.states.get(st);
      if (!s) return;
      const remove = s.counties.filter((c) => inActive(c.geoid)).map((c) => c.geoid);
      if (remove.length) changeMembers([], remove, `Removed ${remove.length} counties in ${s.name}`);
    },
    importCounties(geoids) {
      const add = geoids.filter((g) => !inActive(g));
      if (add.length) return changeMembers(add, [], `Added ${add.length} counties`);
      return Promise.resolve();
    },
    search(text) {
      return regions ? regions.search(text) : [];
    },
    parseList(text) {
      return regions ? regions.parseList(text) : { found: [], missed: [] };
    },
    async createList(name) {
      const { item } = await save(
        () =>
          api.create('list', {
            name: name || `List ${lists.value.length + 1}`,
            color: PALETTE[lists.value.length % PALETTE.length],
          }),
        { done: 'List made' },
      );
      setActiveList(item.id);
      return item;
    },
    setActiveList,
    async updateList(id, data) {
      await save(() => api.update(id, { data }));
    },
    toggleListShown(id) {
      const hidden = new Set(state.hiddenLists);
      if (hidden.has(id)) hidden.delete(id);
      else hidden.add(id);
      state.hiddenLists = [...hidden];
      write(KEYS.hidden, state.hiddenLists);
    },
    async deleteItem(item) {
      const name = item.data.name ?? item.data.title;
      await save(() => api.remove(item.id), {
        done: `Deleted “${name}”`,
        undo: () => board.restoreItem(item),
      });
      if (state.selectedPin === item.id) state.selectedPin = null;
    },
    async restoreItem(item) {
      await save(() => api.restore(item.id), { done: `Restored “${item.data.name ?? item.data.title}”` });
    },

    startDrop() {
      state.tab = 'pins';
      state.pointerLost = false;
      state.dropping = true;
      state.editor = null;
      shell.setPeek?.(true);
    },
    cancelDrop() {
      state.dropping = false;
      shell.setPeek?.(false);
    },
    editPin(id) {
      const pin = pins.value.find((p) => p.id === id);
      if (!pin) return;
      state.dropping = false;
      state.tab = 'pins';
      state.editor = {
        id: pin.id,
        lon: pin.lon,
        lat: pin.lat,
        height: pin.data.height ?? 0,
        text: joinNote(pin.data.title, pin.data.note),
        color: pin.data.color,
      };
      shell.open();
      state.selectedPin = pin.id;
      shell.focusEditor?.();
    },
    cancelEdit() {
      state.editor = null;
    },
    async savePin() {
      const draft = state.editor;
      if (!draft || state.saving) return;
      const { title, note } = splitNote(draft.text);
      if (!title) {
        state.error = 'Write a title on the first line.';
        return;
      }
      state.saving = true;
      const data = { title, note, color: draft.color, height: draft.height };
      try {
        const result = await save(
          () =>
            draft.id
              ? api.update(draft.id, { data })
              : api.create('pin', data, { lon: draft.lon, lat: draft.lat }),
          { done: draft.id ? 'Note saved' : 'Pin saved for everyone' },
        );
        state.editor = null;
        state.selectedPin = result.item.id;
        shell.showPins?.();
        openCard(result.item.id);
      } catch {
        // The draft stays open (and in this browser) so nothing typed is lost.
      } finally {
        state.saving = false;
      }
    },
    selectPin,
    openCard,
    /**
     * gev's own pin button (Context, a place's card) keeps its pins in one
     * tab only; entry.js sends views and places here so everyone sees them.
     * The same spot pinned again (gev forgets its pins on reload) selects the
     * shared pin instead of adding a second one.
     */
    async shareFromGev({ title, lon, lat }) {
      lon = Number(lon.toFixed(6));
      lat = Number(lat.toFixed(6));
      // Pin, unpin, pin again while the first is still saving: one pin.
      const spot = `${lat.toFixed(5)},${lon.toFixed(5)}`;
      if (sharing.has(spot)) return null;
      sharing.add(spot);
      try {
        return await shareSpot({ title, lon, lat });
      } finally {
        sharing.delete(spot);
      }
    },
    flyToPin(id) {
      const pin = pins.value.find((p) => p.id === id);
      if (pin) {
        state.selectedPin = id;
        layer.flyToPin(pin);
      }
    },
    setPinsVisible(on) {
      state.pinsVisible = on;
    },
    dismissError() {
      state.error = '';
    },
    runUndo() {
      const undo = state.toast?.undo;
      state.toast = null;
      undo?.();
    },

    /** The active list's counties, sorted by state then name. */
    activeRows() {
      const list = activeList.value;
      if (!list || !regions) return [];
      return (list.members ?? [])
        .map((member) => ({ member, county: regions.fromRef(member.region) }))
        .filter((r) => r.county && r.county.geoid)
        .sort(
          (a, b) =>
            a.county.state.localeCompare(b.county.state) ||
            a.county.name.localeCompare(b.county.name),
        );
    },
    async copyList() {
      const rows = board.activeRows();
      const ok = await copyText(listText(rows));
      toast(ok ? `Copied ${rows.length} counties` : 'Copy was blocked by the browser; use CSV instead');
    },
    downloadCsv() {
      const list = activeList.value;
      if (!list) return;
      download(fileName(list.data.name, 'csv'), listCsv(list, board.activeRows()), 'text/csv;charset=utf-8');
    },
    downloadJson() {
      const list = activeList.value;
      if (!list) return;
      download(fileName(list.data.name, 'json'), listJson(list, board.activeRows()), 'application/json');
    },
    listCsv: () => listCsv(activeList.value, board.activeRows()),

    destroy() {
      destroyed = true;
      presence?.destroy();
      clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      cardNote?.destroy();
      layer.destroy();
      offCameraMove();
      tip.remove();
      app.unmount();
    },
  };

  const cardNote = cardStore
    ? attachCardNote({
        cardStore,
        pins,
        now: () => state.now,
        ago,
        edit: (id) => board.editPin(id),
        remove: (pin) => board.deleteItem(pin),
        restore: (pin) => board.restoreItem(pin),
      })
    : null;

  const app = createApp(BoardPanel, { board });
  app.mount(shell.mount);
  sync();
  // For checks from the console, as window.__godsEyeView is for the app.
  window.__officeBoard = board;
  return board;
}
