/**
 * "Office pins" in gev's LAYERS list. gev lets a layer join while it runs
 * (the Data Library adds its entries the same way, under "Library"), so
 * the shared pins switch on and off like any other layer, show their count
 * there, and go off with gev's "turn off all layers". This layer draws
 * nothing itself: the board's map layer draws the pins; it owns the switch.
 * The Data Library only removes layers it added, so this one stays.
 */
export const PINS_LAYER_ID = 'lib-office-pins';

/**
 * @param {object} dataManager gev's layer lifecycle (window.__godsEyeView).
 * @param {{setOn: (on: boolean) => void, count: () => number, startOn: boolean}} options
 * @returns {{invalidate: () => void, setEnabled: (on: boolean) => void}|null}
 */
export function registerPinsLayer(dataManager, { setOn, count, startOn }) {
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
      return true;
    },
    async disable() {
      setOn(false);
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
  const setEnabled = (on) =>
    Promise.resolve(dataManager.setEnabled(PINS_LAYER_ID, on, { origin: 'programmatic' })).catch((error) =>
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
