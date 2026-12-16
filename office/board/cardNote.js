/**
 * A shared pin's note inside gev's own card. Clicking a shared pin opens
 * gev's place card for it (map, weather, daylight, Fly to, Pin, Ask GEV),
 * and any place card that stands on a shared pin, however it was opened
 * (search, a click, the list), gets this block under its buttons: the note
 * as markdown, who wrote it and when, and Edit and Delete for everyone.
 *
 * The block is the board's own element placed into the card after Vue has
 * drawn it; it is put back when the card changes and it never edits gev's
 * component. The note HTML comes only from markdown.js (escape-first).
 */
import { nextTick, watch } from 'vue';
import { escapeHtml, renderMarkdown } from './markdown.js';

const BLOCK_CLASS = 'ob-card-note';
/** A card at a pin's spot (degrees, about 2 m). */
const NEAR_DEG = 2e-5;
const FIND_TRIES = 30;
const UNDO_MS = 8000;

const ICON_EDIT =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/></svg>';

/**
 * @param {object} options
 * @param {object} options.cardStore gev's entity card store.
 * @param {{value: Array<object>}} options.pins The board's live pins.
 * @param {() => number} options.now
 * @param {(id: string) => void} options.edit
 * @param {(pin: object) => Promise<void>} options.remove
 * @param {(pin: object) => Promise<void>} options.restore
 * @param {(ms: number, now: number) => string} options.ago
 */
export function attachCardNote({ cardStore, pins, now, edit, remove, restore, ago }) {
  let block = null;
  let shownHtml = '';
  let confirming = null;
  let deleted = null; // {pin, at}
  let tries = 0;
  let frame = 0;

  const pinFor = (card) => {
    if (!card || card.layerId !== 'place') return null;
    const { lat, lon } = card;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    return pins.value.find((p) => Math.abs(p.lat - lat) < NEAR_DEG && Math.abs(p.lon - lon) < NEAR_DEG) ?? null;
  };

  function removeBlock() {
    block?.remove();
    block = null;
    shownHtml = '';
  }

  function html(pin) {
    if (!pin && deleted)
      return `<p class="ob-card-note__gone">Pin deleted for everyone.
        <button type="button" class="ob-card-note__link" data-act="undo">Undo</button></p>`;
    const by = pin.updatedBy || pin.createdBy || 'someone';
    const note = pin.data.note?.trim()
      ? `<div class="ob-card-note__body ob-md">${renderMarkdown(pin.data.note)}</div>`
      : '<p class="ob-card-note__empty">No note yet. Edit to write one; markdown works.</p>';
    const del =
      confirming === pin.id
        ? '<button type="button" class="entity-card__action ob-card-note__danger" data-act="delete-yes">Delete for everyone?</button>'
        : '<button type="button" class="entity-card__action" data-act="delete" aria-label="Delete this pin for everyone"><span class="material-symbols-outlined ui-icon" aria-hidden="true">delete</span>Delete</button>';
    return `<div class="ob-card-note__head">
        <span class="ob-card-note__dot" aria-hidden="true"></span>
        <span class="ob-card-note__kicker">Office pin</span>
        <span class="ob-card-note__by" title="${escapeHtml(new Date(pin.updatedAt).toLocaleString())}">${escapeHtml(by)} · ${escapeHtml(ago(pin.updatedAt, now()))}</span>
      </div>
      ${note}
      <div class="entity-card__action-row entity-card__action-row--joined ob-card-note__actions">
        <button type="button" class="entity-card__action" data-act="edit">${ICON_EDIT}Edit note</button>
        ${del}
      </div>`;
  }

  function onClick(event) {
    const act = event.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    const pin = pinFor(cardStore.card);
    if (act === 'undo' && deleted) {
      const { pin: gone } = deleted;
      deleted = null;
      restore(gone).finally(apply);
      return;
    }
    if (!pin) return;
    if (act === 'edit') edit(pin.id);
    else if (act === 'delete') {
      confirming = pin.id;
      apply();
    } else if (act === 'delete-yes') {
      confirming = null;
      deleted = { pin, at: Date.now() };
      remove(pin).then(apply, () => {
        deleted = null;
        apply();
      });
      setTimeout(() => {
        if (deleted?.pin === pin) {
          deleted = null;
          apply();
        }
      }, UNDO_MS);
    }
  }

  function apply() {
    cancelAnimationFrame(frame);
    const card = cardStore.card;
    const pin = pinFor(card);
    const showGone = !pin && deleted && card?.layerId === 'place' &&
      Math.abs(deleted.pin.lat - card.lat) < NEAR_DEG && Math.abs(deleted.pin.lon - card.lon) < NEAR_DEG;
    if (!pin && !showGone) {
      confirming = null;
      return removeBlock();
    }
    const actions = document.querySelector('#entity-card .entity-card__actions');
    if (!actions) {
      // Vue has not drawn the card yet: look again next frame, a few times.
      if (tries++ < FIND_TRIES) frame = requestAnimationFrame(apply);
      return;
    }
    tries = 0;
    if (!block) {
      block = document.createElement('section');
      block.className = BLOCK_CLASS;
      block.setAttribute('aria-label', 'Office note');
      block.addEventListener('click', onClick);
    }
    if (block.previousElementSibling !== actions) actions.after(block);
    const next = html(pin);
    block.style.setProperty('--c', pin?.data.color ?? deleted?.pin.data.color ?? '#e6f1fa');
    block.dataset.pin = pin?.id ?? '';
    if (next !== shownHtml) {
      block.innerHTML = next;
      shownHtml = next;
    }
  }

  const schedule = () => {
    tries = 0;
    nextTick(() => requestAnimationFrame(apply));
  };
  const stops = [
    watch(() => cardStore.card, () => {
      confirming = null;
      schedule();
    }),
    watch(() => pins.value, schedule),
    // "5 min ago" moves on; the block is redrawn only when its text changes.
    watch(now, () => block && apply()),
  ];
  schedule();

  return {
    refresh: schedule,
    destroy() {
      for (const stop of stops) stop();
      cancelAnimationFrame(frame);
      removeBlock();
    },
  };
}
