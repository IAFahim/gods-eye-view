<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import { renderMarkdown, splitNote } from './markdown.js';
import { ago as agoText } from './time.js';

const props = defineProps({ board: { type: Object, required: true } });
const b = props.board;
const s = b.state;

const ICON = {
  search: 'M10.5 4a6.5 6.5 0 1 0 4.03 11.6l4.43 4.43 1.06-1.06-4.43-4.43A6.5 6.5 0 0 0 10.5 4Zm0 1.5a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z',
  eye: 'M12 6c-4.6 0-8.1 3.4-9.5 6 1.4 2.6 4.9 6 9.5 6s8.1-3.4 9.5-6c-1.4-2.6-4.9-6-9.5-6Zm0 1.5c3.6 0 6.5 2.6 7.8 4.5-1.3 1.9-4.2 4.5-7.8 4.5S5.5 13.9 4.2 12C5.5 10.1 8.4 7.5 12 7.5Zm0 1.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  eyeOff: 'M4.3 3.2 3.2 4.3l3 3C4.6 8.6 3.3 10.3 2.5 12c1.4 2.6 4.9 6 9.5 6 1.7 0 3.3-.5 4.6-1.2l3.1 3.1 1.1-1.1Zm3 5.2 1.8 1.8a3 3 0 0 0 4.7 3.6l1.6 1.6c-1 .5-2.2.8-3.4.8-3.6 0-6.5-2.6-7.8-4.5.7-1.2 1.8-2.4 3.1-3.3ZM12 6c-.9 0-1.8.1-2.6.4l1.2 1.2c.5-.1.9-.1 1.4-.1 3.6 0 6.5 2.6 7.8 4.5-.5.8-1.2 1.6-2 2.3l1.1 1.1c1.1-.9 2-2.1 2.6-3.4C20.1 9.4 16.6 6 12 6Z',
  trash: 'M9 3h6l1 2h4v1.5H4V5h4Zm-3 5h12l-1 12.5H7Zm3.5 2v8h1.5v-8Zm3.5 0v8h1.5v-8Z',
  edit: 'M15.6 4.4a2 2 0 0 1 2.8 0l1.2 1.2a2 2 0 0 1 0 2.8L9 19H5v-4Zm-.9 3L6.5 15.6V17.5h1.9l8.2-8.2Z',
  fly: 'M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 4.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z',
  pin: 'M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Zm0 4.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z',
  close: 'M6.4 5.3 12 10.9l5.6-5.6 1.1 1.1-5.6 5.6 5.6 5.6-1.1 1.1-5.6-5.6-5.6 5.6-1.1-1.1 5.6-5.6-5.6-5.6Z',
  plus: 'M11.25 5h1.5v6.25H19v1.5h-6.25V19h-1.5v-6.25H5v-1.5h6.25Z',
  copy: 'M8 3h10a2 2 0 0 1 2 2v10h-1.5V5a.5.5 0 0 0-.5-.5H8Zm-3 4h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm0 1.5a.5.5 0 0 0-.5.5v10c0 .3.2.5.5.5h10c.3 0 .5-.2.5-.5V9a.5.5 0 0 0-.5-.5Z',
  down: 'M11.25 4h1.5v9.4l3.7-3.7 1.06 1.06L12 16.3l-5.5-5.54L7.56 9.7l3.7 3.7ZM5 18.5h14V20H5Z',
  paste: 'M9 2h6v2h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3Zm1.5 1.5v2h3v-2ZM6 5.5a.5.5 0 0 0-.5.5v14c0 .3.2.5.5.5h12c.3 0 .5-.2.5-.5V6a.5.5 0 0 0-.5-.5h-3V7h-6V5.5Z',
  target: 'M11.25 2h1.5v2.55a7.5 7.5 0 0 1 6.7 6.7H22v1.5h-2.55a7.5 7.5 0 0 1-6.7 6.7V22h-1.5v-2.55a7.5 7.5 0 0 1-6.7-6.7H2v-1.5h2.55a7.5 7.5 0 0 1 6.7-6.7Zm.75 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12Zm0 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z',
  undo: 'M9 5 3.5 10.5 9 16l1.06-1.06-3.69-3.69H14a4.5 4.5 0 0 1 0 9h-2V21.75h2a6 6 0 0 0 0-12H6.37l3.69-3.69Z',
  check: 'M9.5 16.2 5.3 12l-1.06 1.06 5.26 5.26L20.8 7.02 19.74 5.96Z',
  back: 'M10.5 5.5 4 12l6.5 6.5 1.06-1.06-4.69-4.69H20v-1.5H6.87l4.69-4.69Z',
};

// ---------- lists ----------

const query = ref('');
const cursor = ref(0);
const results = computed(() => (s.regionsReady ? b.search(query.value) : []));
watch(results, () => (cursor.value = 0));

function chooseResult(r) {
  if (!r) return;
  if (r.type === 'state') {
    b.focusState(r.item.st, { fly: true });
  } else {
    b.focusState(r.item.st);
    b.toggleCounty(r.item.geoid);
    b.flyToCounty(r.item.geoid);
  }
  query.value = '';
}
function searchKey(e) {
  if (e.key === 'ArrowDown') {
    cursor.value = Math.min(results.value.length - 1, cursor.value + 1);
    e.preventDefault();
  } else if (e.key === 'ArrowUp') {
    cursor.value = Math.max(0, cursor.value - 1);
    e.preventDefault();
  } else if (e.key === 'Enter') {
    chooseResult(results.value[cursor.value]);
    e.preventDefault();
  } else if (e.key === 'Escape' && query.value) {
    query.value = '';
    e.stopPropagation();
  }
}

const focus = computed(() => (s.focusSt && s.regionsReady ? b.regions.states.get(s.focusSt) : null));
const focusPicked = computed(() =>
  focus.value ? focus.value.counties.filter((c) => b.inActive(c.geoid)).length : 0,
);

const active = computed(() => b.activeList.value);
const rows = computed(() => {
  void active.value?.members?.length;
  void active.value?.members;
  return s.regionsReady ? b.activeRows() : [];
});
const groups = computed(() => {
  const out = [];
  for (const row of rows.value) {
    let g = out[out.length - 1];
    if (!g || g.st !== row.county.st) {
      g = { st: row.county.st, name: row.county.state, items: [] };
      out.push(g);
    }
    g.items.push(row.county);
  }
  return out;
});
const openGroups = ref(new Set());
const groupOpen = (st) => groups.value.length <= 3 || openGroups.value.has(st);
function toggleGroup(st) {
  const next = new Set(openGroups.value);
  if (next.has(st)) next.delete(st);
  else next.add(st);
  openGroups.value = next;
}
const summary = computed(() => {
  const n = rows.value.length;
  if (!n) return 'empty';
  const area = rows.value.reduce((sum, r) => sum + r.county.areaKm2, 0);
  return `${n} ${n === 1 ? 'county' : 'counties'} · ${groups.value.length} ${groups.value.length === 1 ? 'state' : 'states'} · ${Math.round(area).toLocaleString()} km²`;
});

const newName = ref('');
const making = ref(false);
const adding = ref(false);
function toggleAdding() {
  adding.value = !adding.value;
  if (adding.value) nextTick(() => document.querySelector('.ob-new-input')?.focus());
}
async function makeList() {
  making.value = true;
  try {
    await b.createList(newName.value.trim());
    newName.value = '';
    adding.value = false;
  } catch {
    // The status line explains.
  } finally {
    making.value = false;
  }
}

const menuFor = ref(null);
const renaming = ref(null);
const renameText = ref('');
function startRename(list) {
  menuFor.value = null;
  renaming.value = list.id;
  renameText.value = list.data.name;
  nextTick(() => document.querySelector('.ob-rename input')?.select());
}
async function finishRename(list) {
  const name = renameText.value.trim();
  renaming.value = null;
  if (name && name !== list.data.name) await b.updateList(list.id, { name }).catch(() => {});
}
async function recolor(list, color) {
  menuFor.value = null;
  await b.updateList(list.id, { color }).catch(() => {});
}

const pasteOpen = ref(false);
const pasteText = ref('');
const pasteResult = ref(null);
async function importPaste() {
  const { found, missed } = b.parseList(pasteText.value);
  pasteResult.value = { found: found.length, missed };
  if (found.length) {
    await b.importCounties(found.map((c) => c.geoid)).catch(() => {});
    if (!missed.length) {
      pasteText.value = '';
      pasteOpen.value = false;
    }
  }
}

// ---------- pins ----------

const name = ref(s.user);
const pinFilter = ref('');
const shownPins = computed(() => {
  const q = pinFilter.value.trim().toLowerCase();
  const all = b.pins.value;
  if (!q) return all;
  return all.filter((p) =>
    `${p.data.title} ${p.data.note} ${p.createdBy} ${p.updatedBy}`.toLowerCase().includes(q),
  );
});
const confirming = ref(null);
const NOTE_HINT = 'Title on the first line\nThen the note. Markdown works:\n**bold**, *italic*, - lists, [link](https://…)';
const draft = computed(() => splitNote(s.editor?.text ?? ''));
const draftHtml = computed(() => renderMarkdown(draft.value.note));
// Rows show the start of a note; the card shows all of it.
const noteCache = new Map();
function noteHtml(note) {
  let html = noteCache.get(note);
  if (html == null) {
    if (noteCache.size > 200) noteCache.clear();
    html = renderMarkdown(note);
    noteCache.set(note, html);
  }
  return html;
}
const deletedHere = computed(() =>
  b.deleted.value.filter((i) => i.kind === (s.tab === 'lists' ? 'list' : 'pin')),
);

const ago = (ms) => agoText(ms, s.now);
const fullTime = (ms) => new Date(ms).toLocaleString();

function editorKey(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    b.savePin();
    e.preventDefault();
  } else if (e.key === 'Escape') {
    b.cancelEdit();
    e.stopPropagation();
  }
}

const syncText = computed(
  () =>
    ({
      connecting: 'Connecting…',
      live: 'Live · shared with everyone',
      saving: 'Saving…',
      offline: 'Offline · changes cannot be saved',
    })[s.sync],
);
</script>

<template>
  <div class="ob" @keydown.escape="s.dropping && b.cancelDrop()">
    <div class="ob-tabs" role="tablist" aria-label="Pins and lists">
      <button
        type="button"
        role="tab"
        class="ob-tab"
        :aria-selected="s.tab === 'pins'"
        @click="b.setTab('pins')"
      >
        Pins &amp; notes <span class="ob-badge">{{ b.pins.value.length }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="ob-tab"
        :aria-selected="s.tab === 'lists'"
        @click="b.setTab('lists')"
      >
        County lists <span class="ob-badge">{{ b.lists.value.length }}</span>
      </button>
    </div>

    <p v-if="s.error" class="ob-error panel-surface-error" role="alert">
      <span>{{ s.error }}</span>
      <button type="button" class="ob-icon" aria-label="Dismiss" @click="b.dismissError()">
        <svg viewBox="0 0 24 24"><path :d="ICON.close" /></svg>
      </button>
    </p>

    <!-- ================= LISTS ================= -->
    <section v-if="s.tab === 'lists'" class="ob-section" role="tabpanel">
      <div class="ob-search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="ICON.search" /></svg>
        <input
          v-model="query"
          type="search"
          class="panel-surface-control"
          placeholder="Find a county, state or FIPS"
          aria-label="Find a county or state"
          autocomplete="off"
          spellcheck="false"
          :disabled="!s.regionsReady"
          @keydown="searchKey"
        />
        <ul v-if="results.length" class="ob-results" role="listbox">
          <li
            v-for="(r, i) in results"
            :key="r.type + (r.item.geoid || r.item.st)"
            role="option"
            :aria-selected="i === cursor"
          >
            <button type="button" @click="chooseResult(r)" @mouseenter="cursor = i">
              <span class="ob-r-name">{{ r.type === 'state' ? r.item.name : r.item.full }}</span>
              <span class="ob-r-meta">
                <template v-if="r.type === 'state'">State · {{ r.item.counties.length }} counties</template>
                <template v-else>{{ r.item.st }} · {{ r.item.geoid }}</template>
              </span>
              <span v-if="r.type === 'county' && b.inActive(r.item.geoid)" class="ob-r-in">
                <svg viewBox="0 0 24 24"><path :d="ICON.check" /></svg> in list
              </span>
            </button>
          </li>
        </ul>
      </div>

      <div v-if="s.regionsError" class="ob-note ob-note--warn">
        {{ s.regionsError }}
        <button type="button" class="ob-link" @click="b.retryRegions()">Try again</button>
      </div>
      <div v-else-if="!s.regionsReady" class="ob-note">
        <span class="ob-spinner" aria-hidden="true"></span> Loading 3,235 US counties…
      </div>

      <div v-if="focus" class="ob-focus">
        <button type="button" class="ob-icon" aria-label="Back to all states" title="Back to all states" @click="b.focusState(null, { fly: true })">
          <svg viewBox="0 0 24 24"><path :d="ICON.back" /></svg>
        </button>
        <div class="ob-focus-text">
          <strong>{{ focus.name }}</strong>
          <span>{{ focusPicked }} of {{ focus.counties.length }} counties in your list</span>
          <span class="ob-meter"><span :style="{ width: (100 * focusPicked) / focus.counties.length + '%', background: active?.data.color }"></span></span>
        </div>
        <div class="ob-focus-actions">
          <button type="button" class="ob-btn" :disabled="focusPicked === focus.counties.length" @click="b.addState(focus.st)">Add all</button>
          <button type="button" class="ob-btn" :disabled="!focusPicked" @click="b.clearState(focus.st)">Clear</button>
        </div>
      </div>
      <p v-else-if="s.regionsReady && !rows.length" class="ob-hint">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="ICON.target" /></svg>
        Click a state on the globe to open it, then click counties to add or remove them.
      </p>
      <p v-if="s.pointerLost" class="ob-note ob-note--warn">
        Another tool took the map clicks.
        <button type="button" class="ob-link" @click="b.resumePointer()">Pick again</button>
      </p>

      <div class="ob-heading">
        <h3>Lists <span class="ob-muted">· shared</span></h3>
        <button type="button" class="ob-btn ob-btn--tiny" :aria-expanded="adding" @click="toggleAdding">
          <svg viewBox="0 0 24 24"><path :d="ICON.plus" /></svg> New list
        </button>
      </div>
      <form v-if="adding || !b.lists.value.length" class="ob-new" @submit.prevent="makeList">
        <input v-model="newName" class="panel-surface-control ob-new-input" maxlength="80" placeholder="Name, e.g. Q1 outreach" aria-label="New list name" @keydown.escape.stop="adding = false" />
        <button type="submit" class="ob-btn ob-btn--primary" :disabled="making">Make</button>
      </form>
      <ul class="ob-lists">
        <li
          v-for="list in b.lists.value"
          :key="list.id"
          class="ob-list"
          :class="{ 'is-active': active?.id === list.id, 'is-hidden': s.hiddenLists.includes(list.id) && active?.id !== list.id }"
        >
          <button
            type="button"
            class="ob-swatch"
            :style="{ '--c': list.data.color }"
            :aria-label="`Colour of ${list.data.name}`"
            @click="menuFor = menuFor === list.id ? null : list.id"
          ></button>
          <form v-if="renaming === list.id" class="ob-rename" @submit.prevent="finishRename(list)">
            <input v-model="renameText" class="panel-surface-control" maxlength="80" aria-label="List name" @blur="finishRename(list)" @keydown.escape.stop="renaming = null" />
          </form>
          <button v-else type="button" class="ob-list-name" :aria-pressed="active?.id === list.id" @click="b.setActiveList(list.id)" @dblclick="startRename(list)">
            {{ list.data.name }}
          </button>
          <span class="ob-num">{{ list.members?.length ?? 0 }}</span>
          <button
            type="button"
            class="ob-icon"
            :aria-label="s.hiddenLists.includes(list.id) ? 'Show on map' : 'Hide from map'"
            :title="s.hiddenLists.includes(list.id) ? 'Show on map' : 'Hide from map'"
            @click="b.toggleListShown(list.id)"
          >
            <svg viewBox="0 0 24 24"><path :d="s.hiddenLists.includes(list.id) ? ICON.eyeOff : ICON.eye" /></svg>
          </button>
          <div v-if="menuFor === list.id" class="ob-menu">
            <div class="ob-swatches">
              <button
                v-for="c in b.PALETTE"
                :key="c"
                type="button"
                class="ob-swatch"
                :class="{ 'is-on': c === list.data.color }"
                :style="{ '--c': c }"
                :aria-label="`Colour ${c}`"
                @click="recolor(list, c)"
              ></button>
            </div>
            <div class="ob-menu-row">
              <button type="button" class="ob-btn" @click="startRename(list)">
                <svg viewBox="0 0 24 24"><path :d="ICON.edit" /></svg> Rename
              </button>
              <button type="button" class="ob-btn ob-btn--danger" @click="menuFor = null; b.deleteItem(list)">
                <svg viewBox="0 0 24 24"><path :d="ICON.trash" /></svg> Delete
              </button>
            </div>
          </div>
        </li>
      </ul>

      <div v-if="active" class="ob-active" :style="{ '--c': active.data.color }">
        <div class="ob-active-head">
          <strong>{{ active.data.name }}</strong>
          <span class="ob-muted">{{ summary }}</span>
        </div>
        <div class="ob-actions">
          <button type="button" class="ob-btn" :disabled="!rows.length" @click="b.copyList()">
            <svg viewBox="0 0 24 24"><path :d="ICON.copy" /></svg> Copy
          </button>
          <button type="button" class="ob-btn" :disabled="!rows.length" @click="b.downloadCsv()">
            <svg viewBox="0 0 24 24"><path :d="ICON.down" /></svg> CSV
          </button>
          <button type="button" class="ob-btn" :disabled="!rows.length" @click="b.downloadJson()">
            <svg viewBox="0 0 24 24"><path :d="ICON.down" /></svg> JSON
          </button>
          <button type="button" class="ob-btn" :aria-pressed="pasteOpen" :disabled="!s.regionsReady" @click="pasteOpen = !pasteOpen; pasteResult = null">
            <svg viewBox="0 0 24 24"><path :d="ICON.paste" /></svg> Paste
          </button>
        </div>
        <div v-if="pasteOpen" class="ob-paste">
          <textarea
            v-model="pasteText"
            class="panel-surface-control"
            rows="4"
            placeholder="One county per line:&#10;48453&#10;Travis County, TX&#10;Harris, Texas"
            aria-label="Counties to add"
          ></textarea>
          <div class="ob-row">
            <button type="button" class="ob-btn ob-btn--primary" :disabled="!pasteText.trim()" @click="importPaste">Add to “{{ active.data.name }}”</button>
            <span v-if="pasteResult" class="ob-muted">
              {{ pasteResult.found }} found<template v-if="pasteResult.missed.length">, {{ pasteResult.missed.length }} not matched</template>
            </span>
          </div>
          <p v-if="pasteResult?.missed.length" class="ob-missed">Not matched: {{ pasteResult.missed.slice(0, 8).join(' · ') }}<template v-if="pasteResult.missed.length > 8"> …</template></p>
        </div>

        <div v-for="g in groups" :key="g.st" class="ob-group">
          <div class="ob-group-head">
            <button type="button" class="ob-group-toggle" :aria-expanded="groupOpen(g.st)" @click="toggleGroup(g.st)">
              <span class="ob-caret" aria-hidden="true"></span>{{ g.name }}
              <span class="ob-num">{{ g.items.length }}</span>
            </button>
            <button type="button" class="ob-icon" :aria-label="`Show ${g.name}`" title="Show on the globe" @click="b.focusState(g.st, { fly: true })">
              <svg viewBox="0 0 24 24"><path :d="ICON.target" /></svg>
            </button>
          </div>
          <div v-if="groupOpen(g.st)" class="ob-chips">
            <span v-for="c in g.items" :key="c.geoid" class="ob-chip">
              <button type="button" :title="`${c.full}, ${c.st} · FIPS ${c.geoid}`" @click="b.flyToCounty(c.geoid)">{{ c.name }}</button>
              <button type="button" class="ob-chip-x" :aria-label="`Remove ${c.full}`" @click="b.toggleCounty(c.geoid)">
                <svg viewBox="0 0 24 24"><path :d="ICON.close" /></svg>
              </button>
            </span>
          </div>
        </div>
        <p v-if="s.regionsReady && !groups.length" class="ob-empty">No counties yet. Click them on the globe, search above, or paste a list.</p>
      </div>
      <details v-if="deletedHere.length" class="ob-deleted">
        <summary>Recently deleted ({{ deletedHere.length }})</summary>
        <ul>
          <li v-for="item in deletedHere" :key="item.id">
            <span class="ob-pin-dot" :style="{ '--c': item.data.color }" aria-hidden="true"></span>
            <span class="ob-del-name">{{ item.data.title ?? item.data.name }}<span class="ob-muted"> · by {{ item.deletedBy }}, {{ ago(item.deletedAt) }}</span></span>
            <button type="button" class="ob-btn ob-btn--tiny" @click="b.restoreItem(item)">
              <svg viewBox="0 0 24 24"><path :d="ICON.undo" /></svg> Restore
            </button>
          </li>
        </ul>
      </details>
    </section>

    <!-- ================= PINS ================= -->
    <section v-else class="ob-section" role="tabpanel">
      <label class="ob-field">
        <span>Your name <span class="ob-muted">(shown on your notes)</span></span>
        <input
          v-model="name"
          class="panel-surface-control"
          maxlength="60"
          placeholder="e.g. Sam"
          autocomplete="name"
          @change="b.setUser(name)"
          @blur="b.setUser(name)"
        />
      </label>

      <div class="ob-row ob-row--split">
        <button
          type="button"
          class="ob-btn ob-btn--primary ob-drop"
          :class="{ 'is-armed': s.dropping }"
          :aria-pressed="s.dropping"
          @click="s.dropping ? b.cancelDrop() : b.startDrop()"
        >
          <svg viewBox="0 0 24 24"><path :d="ICON.pin" /></svg>
          {{ s.dropping ? 'Click the map to place it · Esc cancels' : 'Drop a pin' }}
        </button>
      </div>
      <p v-if="s.pointerLost" class="ob-note ob-note--warn">Another tool took the map clicks. Press “Drop a pin” again.</p>

      <form v-if="s.editor" class="ob-editor" :style="{ '--c': s.editor.color }" @submit.prevent="b.savePin()" @keydown="editorKey">
        <div class="ob-editor-head">
          <strong>{{ s.editor.id ? 'Edit note' : 'New pin' }}</strong>
          <span class="ob-muted ob-mono">{{ s.editor.lat.toFixed(4) }}, {{ s.editor.lon.toFixed(4) }}</span>
        </div>
        <textarea
          v-model="s.editor.text"
          class="panel-surface-control ob-editor-title ob-editor-text"
          rows="6"
          maxlength="8200"
          :placeholder="NOTE_HINT"
          aria-label="Note: the first line is the title, markdown works"
          spellcheck="true"
        ></textarea>
        <div v-if="draft.title" class="ob-preview" aria-label="Preview">
          <strong class="ob-preview-title">{{ draft.title }}</strong>
          <div v-if="draft.note" class="ob-md" v-html="draftHtml"></div>
        </div>
        <div class="ob-swatches" role="radiogroup" aria-label="Pin colour">
          <button
            v-for="c in b.PIN_PALETTE"
            :key="c"
            type="button"
            role="radio"
            class="ob-swatch"
            :class="{ 'is-on': c === s.editor.color }"
            :aria-checked="c === s.editor.color"
            :style="{ '--c': c }"
            :aria-label="`Colour ${c}`"
            @click="s.editor.color = c"
          ></button>
        </div>
        <div class="ob-row">
          <button type="submit" class="ob-btn ob-btn--primary" :disabled="s.saving || !draft.title">
            <svg viewBox="0 0 24 24"><path :d="ICON.check" /></svg> {{ s.saving ? 'Saving…' : 'Save for everyone' }}
          </button>
          <button type="button" class="ob-btn" @click="b.cancelEdit()">Cancel</button>
          <span class="ob-muted ob-kbd">Ctrl+Enter</span>
        </div>
      </form>

      <input
        v-if="b.pins.value.length > 5"
        v-model="pinFilter"
        type="search"
        class="panel-surface-control ob-filter"
        placeholder="Filter notes"
        aria-label="Filter notes"
      />
      <ul class="ob-pins">
        <li
          v-for="pin in shownPins"
          :key="pin.id"
          class="ob-pin"
          :class="{ 'is-selected': s.selectedPin === pin.id }"
          :data-pin="pin.id"
          :style="{ '--c': pin.data.color }"
        >
          <button type="button" class="ob-pin-main" :title="`Open ${pin.data.title}`" @click="b.openCard(pin.id, { fly: true })">
            <span class="ob-pin-dot" aria-hidden="true"></span>
            <span class="ob-pin-text">
              <strong>{{ pin.data.title }}</strong>
              <span v-if="pin.data.note" class="ob-pin-note ob-md" v-html="noteHtml(pin.data.note)"></span>
              <span class="ob-pin-by" :title="fullTime(pin.updatedAt)">
                {{ pin.updatedBy }} · {{ ago(pin.updatedAt) }}<template v-if="pin.updatedBy !== pin.createdBy"> · started by {{ pin.createdBy }}</template>
              </span>
            </span>
          </button>
          <div class="ob-pin-actions">
            <button type="button" class="ob-icon" title="Fly there" :aria-label="`Fly to ${pin.data.title}`" @click="b.flyToPin(pin.id)">
              <svg viewBox="0 0 24 24"><path :d="ICON.target" /></svg>
            </button>
            <button type="button" class="ob-icon" title="Edit" :aria-label="`Edit ${pin.data.title}`" @click="b.editPin(pin.id)">
              <svg viewBox="0 0 24 24"><path :d="ICON.edit" /></svg>
            </button>
            <button
              v-if="confirming !== pin.id"
              type="button"
              class="ob-icon"
              title="Delete"
              :aria-label="`Delete ${pin.data.title}`"
              @click="confirming = pin.id"
            >
              <svg viewBox="0 0 24 24"><path :d="ICON.trash" /></svg>
            </button>
            <button v-else type="button" class="ob-btn ob-btn--danger ob-btn--tiny" @click="confirming = null; b.deleteItem(pin)">Delete?</button>
          </div>
        </li>
      </ul>
      <p v-if="!b.pins.value.length && !s.editor" class="ob-empty">
        No pins yet. Press <b>Drop a pin</b>, click a place on the globe, and write a note. Everyone in the office sees it.
      </p>
      <details v-if="deletedHere.length" class="ob-deleted">
        <summary>Recently deleted ({{ deletedHere.length }})</summary>
        <ul>
          <li v-for="item in deletedHere" :key="item.id">
            <span class="ob-pin-dot" :style="{ '--c': item.data.color }" aria-hidden="true"></span>
            <span class="ob-del-name">{{ item.data.title ?? item.data.name }}<span class="ob-muted"> · by {{ item.deletedBy }}, {{ ago(item.deletedAt) }}</span></span>
            <button type="button" class="ob-btn ob-btn--tiny" @click="b.restoreItem(item)">
              <svg viewBox="0 0 24 24"><path :d="ICON.undo" /></svg> Restore
            </button>
          </li>
        </ul>
      </details>

    </section>

    <footer class="ob-foot">
      <span class="ob-sync" :data-state="s.sync"><span class="ob-sync-dot"></span>{{ syncText }}</span>
      <span v-if="s.toast" class="ob-toast" role="status">
        {{ s.toast.text }}
        <button v-if="s.toast.undo" type="button" class="ob-link" @click="b.runUndo()">Undo</button>
      </span>
    </footer>
  </div>
</template>
