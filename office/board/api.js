/**
 * Client for the mapboard service (a separate small server), which gev serves on its
 * own origin at /_board. One board, `office`, is shared by everyone.
 */

// gev proxies /_board to the service's /api/board (vite.office.config.js).
const BASE = '/_board';

export class BoardError extends Error {
  constructor(message, { status = 0, offline = false } = {}) {
    super(message);
    this.status = status;
    this.offline = offline;
  }
}

export function createBoardApi({ board = 'office', user = () => '' } = {}) {
  let etag = null;
  const root = `${BASE}/boards/${board}`;

  async function call(method, path, body) {
    let res;
    try {
      res = await fetch(`${root}${path}`, {
        method,
        headers: {
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          'X-Board-User': encodeURIComponent(user() || ''),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
      });
    } catch {
      throw new BoardError('The board server cannot be reached.', { offline: true });
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok)
      throw new BoardError(json?.error || `The board server answered ${res.status}.`, {
        status: res.status,
        offline: res.status >= 502,
      });
    return json;
  }

  return {
    /** The whole board, or null when nothing changed since the last read. */
    async snapshot({ deleted = true } = {}) {
      let res;
      try {
        res = await fetch(`${root}${deleted ? '?deleted=1' : ''}`, {
          headers: etag ? { 'If-None-Match': etag } : {},
          cache: 'no-store',
        });
      } catch {
        throw new BoardError('The board server cannot be reached.', { offline: true });
      }
      if (res.status === 304) return null;
      if (!res.ok)
        throw new BoardError(`The board server answered ${res.status}.`, {
          status: res.status,
          offline: res.status >= 502,
        });
      etag = res.headers.get('ETag');
      return res.json();
    },
    forget() {
      etag = null;
    },
    create: (kind, data, point = {}) => call('POST', '/items', { kind, data, ...point }),
    update: (id, patch) => call('PATCH', `/items/${id}`, patch),
    remove: (id) => call('DELETE', `/items/${id}`),
    restore: (id) => call('POST', `/items/${id}/restore`),
    members: (id, change) => call('POST', `/items/${id}/members`, change),
    history: (params = {}) =>
      call('GET', `/history?${new URLSearchParams(params)}`),
  };
}
