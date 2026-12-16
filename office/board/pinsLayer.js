/**
 * "Office pins" in gev's LAYERS list. gev lets a layer join while it runs
 * (the Data Library adds its entries the same way, under "Library"), so
 * the shared pins switch on and off like any other layer, show their count
 * there, and go off with gev's "turn off all layers". This layer draws
 * nothing itself: the board's map layer draws the pins; it owns the switch.
 * The Data Library only removes layers it added, so this one stays.
 */
export const PINS_LAYER_ID = 'lib-office-pins';
/** Who switched it: only a person's choice is remembered. */
const PERSONAL = new Set(['user', 'voice']);

/**
 * @param {object} dataManager gev's layer lifecycle (window.__godsEyeView).
 * @param {{setOn: (on: boolean) => void, remember: (on: boolean) => void, count: () => number, startOn: boolean}} options
 *   `setOn` shows or hides the pins; `remember` keeps a person's own choice.
 *   gev also switches layers off for its own reasons (teardown, cleanup,
 *   Smart layers, a mode), and those must not be remembered: the choice is
 *   kept only when the switch came from a person (origin user or voice).
 * @returns {{invalidate: () => void, setEnabled: (on: boolean) => void}|null}
 */
export function registerPinsLayer(dataManager, { setOn, remember, count, startOn }) {
  const keepChoice = () => {
    const entry = dataManager.layers?.get?.(PINS_LAYER_ID);
    if (PERSONAL.has(entry?.visibilityIntentOrigin)) remember(Boolean(entry.visibilityIntentEnabled));
  };
  if (typeof dataManager?.registerLibraryLayer !== 'function') return null;
  let panel = null;
  let lastUpdate = null;
  const layer = {
    id: PINS_LAYER_ID,
    name: 'Office pins',
    icon: '📍',
    source: 'Office board',
    async init(viewer, options = {}) {
      panel = options.panel ?? null;
      return true;
    },
    async enable() {
      setOn(true);
      keepChoice();
      return true;
    },
    async disable() {
      setOn(false);
      keepChoice();
      return true;
    },
    async update() {
      return true;
    },
    async destroy() {
      panel = null;
    },
    getStats() {
      return { count: count(), lastUpdate };
    },
  };
  try {
    dataManager.registerLibraryLayer(layer);
  } catch (error) {
    console.warn('[office board] the Office pins layer could not join LAYERS:', error);
    return null;
  }
  const setEnabled = (on, origin = 'programmatic') =>
    Promise.resolve(dataManager.setEnabled(PINS_LAYER_ID, on, { origin })).catch((error) =>
      console.warn('[office board] Office pins could not switch:', error),
    );
  if (startOn) setEnabled(true);
  return {
    invalidate() {
      lastUpdate = Date.now();
      panel?.invalidate();
    },
    setEnabled,
  };
}
