/**
 * The live link to mapboard: one WebSocket per tab, at /_live/<board> on gev's
 * own origin (gev forwards it). It carries presence (who is here, their
 * pointer and their view) and board-change notices. It reconnects by itself,
 * backing off, and says hello again each time.
 */

const BACKOFF_MS = [800, 1500, 3000, 6000, 12000, 20000];

/**
 * @param {object} options
 * @param {string} options.board
 * @param {() => {id: string, name: string, color: string, touch: boolean}} options.identity
 * @param {(msg: object) => void} options.onMessage
 * @param {(status: 'connecting'|'live'|'offline') => void} options.onStatus
 */
export function createLiveLink({ board, identity, onMessage, onStatus }) {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/_live/${encodeURIComponent(board)}`;
  let ws = null;
  let attempt = 0;
  let timer = 0;
  let stopped = false;
  let open = false;

  function connect() {
    clearTimeout(timer);
    if (stopped) return;
    onStatus('connecting');
    try {
      ws = new WebSocket(url);
    } catch {
      return retry();
    }
    ws.onopen = () => {
      open = true;
      attempt = 0;
      ws.send(JSON.stringify({ t: 'hi', ...identity() }));
      onStatus('live');
    };
    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      onMessage(msg);
    };
    ws.onclose = () => {
      const was = open;
      open = false;
      ws = null;
      if (was) onMessage({ t: 'gone' });
      retry();
    };
    ws.onerror = () => {};
  }

  function retry() {
    if (stopped) return;
    onStatus('offline');
    const base = BACKOFF_MS[Math.min(attempt++, BACKOFF_MS.length - 1)];
    timer = setTimeout(connect, base * (0.75 + Math.random() * 0.5));
  }

  // Coming back to the tab or the network: try now rather than at the next step.
  const now = () => {
    if (!ws && !stopped && document.visibilityState === 'visible') {
      attempt = 0;
      connect();
    }
  };
  window.addEventListener('online', now);
  document.addEventListener('visibilitychange', now);

  connect();

  return {
    get open() {
      return open;
    },
    send(msg) {
      if (!open || ws?.readyState !== WebSocket.OPEN) return false;
      // A link that cannot keep up drops pointer moves rather than queueing them.
      if (msg.t === 'p' && ws.bufferedAmount > 16 * 1024) return false;
      ws.send(JSON.stringify(msg));
      return true;
    },
    close() {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('online', now);
      document.removeEventListener('visibilitychange', now);
      ws?.close(1000);
    },
  };
}
