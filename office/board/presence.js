/**
 * Live presence on the globe: everyone's pointer, in their colour and name,
 * where it is on the Earth (not where it is on their screen: every camera
 * differs), plus a stack of faces in the top bar. Click a face to see what
 * that person sees.
 *
 * Positions travel as lon/lat/height about 15 times a second and are eased
 * here, so a pointer glides instead of jumping. Nothing is stored anywhere:
 * mapboard keeps presence in memory and drops it when a tab closes.
 *
 * Drawing never asks the globe to render. Pointers are DOM elements moved on
 * the globe's own frames (when the camera moves) and on animation frames only
 * while a pointer is still easing.
 */
import * as Cesium from 'cesium';
import { pickGroundPosition } from '../../src/input/dispatcher.js';
import { createLiveLink } from './live.js';
import './presence.css';

const COLOR_NAMES = {
  '#ff6b6b': 'Red',
  '#ff9f43': 'Orange',
  '#ffd43b': 'Yellow',
  '#51cf66': 'Green',
  '#20c997': 'Teal',
  '#4dabf7': 'Blue',
  '#9775fa': 'Violet',
  '#f06595': 'Pink',
};
export const POINTER_COLORS = Object.keys(COLOR_NAMES);
const KEYS = {
  client: 'office-board:client',
  color: 'office-board:color',
  share: 'office-board:share-pointer',
  show: 'office-board:show-pointers',
};
const PICK_MS = 66; // own pointer: about 15 picks a second
const VIEW_MS = 1000; // own camera: at most once a second while moving
const EASE_MS = 85; // how quickly a pointer catches up
const SNAP_M = 300_000; // a longer jump appears there instead of sweeping
const IDLE_MS = 60_000; // a pointer that has not moved for this long fades
const CHIP_MS = 20_000; // off-screen pointers get an edge chip while this fresh
const MAX_FACES = 5;
const PICK_DEPTH_BELOW_M = 120_000; // below this height, pick buildings and terrain

const deg = Cesium.Math.toDegrees;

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
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode: settings last for this visit only.
  }
};

function clientId() {
  let id = read(KEYS.client, '');
  if (!/^[a-z0-9]{16}$/.test(id)) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    id = [...bytes].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
    write(KEYS.client, id);
  }
  return id;
}

function colorFor(id) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return POINTER_COLORS[h % POINTER_COLORS.length];
}

/** Dark text on light colours, white on dark ones. */
function inkOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#06121c' : '#ffffff';
}

function initials(name) {
  const words = String(name || 'Guest').trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? 'G').slice(0, 2);
  return letters.toUpperCase();
}

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

const ARROW =
  '<svg class="ol-arrow" viewBox="0 0 20 22" aria-hidden="true"><path d="M2.2 1.6 17.4 10.4c.8.5.7 1.7-.2 1.9l-6.2 1.6-3.3 5.6c-.5.8-1.7.6-1.9-.3Z"/></svg>';
const CHEVRON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 1.8 8.2 6l-4.7 4.2"/></svg>';

/**
 * @param {object} options
 * @param {import('cesium').Viewer} options.viewer
 * @param {object} [options.host] gev's scene host, for picking buildings and terrain
 * @param {string} [options.board]
 * @param {() => string} options.getName
 * @param {(name: string) => void} options.setName
 * @param {(rev: number) => void} [options.onRev] the board changed on the server
 * @param {(info: {status: string, people: number}) => void} [options.onState]
 */
export function createPresence({ viewer, host, board = 'office', getName, setName, onRev, onState }) {
  const scene = viewer.scene;
  const camera = viewer.camera;
  const container = viewer.container;
  const canvas = scene.canvas;
  const myId = clientId();
  const touchOnly = matchMedia('(any-pointer: fine)').matches === false;
  const settings = {
    color: read(KEYS.color, colorFor(myId)),
    share: read(KEYS.share, true),
    show: read(KEYS.show, true),
  };
  /** @type {Map<string, any>} connection id → peer */
  const peers = new Map();
  let me = null;
  let status = 'connecting';

  // ---------- DOM ----------
  const layer = el('div', 'ol-layer');
  container.append(layer);
  const stack = el('div', 'ol-stack', {
    role: 'group',
    'aria-label': 'People on the map',
    'data-world-overlay-occluder': '',
  });
  const faces = el('div', 'ol-faces');
  const meButton = el('button', 'ol-face ol-face--me', { type: 'button', 'aria-haspopup': 'dialog' });
  stack.append(faces, meButton);
  const hint = el('div', 'ol-hint', { role: 'tooltip' });
  hint.hidden = true;
  const pop = buildPopover();
  document.body.append(stack, hint, pop.node);

  // ---------- the link ----------
  const link = createLiveLink({
    board,
    identity: () => ({ id: myId, name: getName() || 'Guest', color: settings.color, touch: touchOnly }),
    onMessage,
    onStatus(next) {
      status = next;
      stack.classList.toggle('is-offline', next !== 'live');
      report();
    },
  });

  function report() {
    onState?.({ status, people: people().length + (status === 'live' ? 1 : 0) });
  }

  function onMessage(msg) {
    if (msg.t === 'w') {
      me = msg.you;
      const present = new Set();
      for (const p of msg.peers) {
        upsert(p, { snap: true });
        present.add(p.c);
      }
      for (const c of [...peers.keys()]) if (!present.has(c)) remove(c);
      if (msg.rev != null) onRev?.(msg.rev);
      if (document.visibilityState === 'hidden') link.send({ t: 'a', away: true });
      sendView(true);
      lastKey = '';
      pickNow();
      renderFaces();
    } else if (msg.t === 'u') {
      let faceChange = false;
      for (const p of msg.j ?? []) {
        if (p.c === me) continue;
        upsert(p, { snap: true });
        faceChange = true;
      }
      for (const c of msg.l ?? []) {
        remove(c);
        faceChange = true;
      }
      for (const [c, change] of Object.entries(msg.s ?? {})) {
        const peer = peers.get(c);
        if (!peer || c === me) continue;
        if ('name' in change || 'color' in change || 'away' in change) faceChange = true;
        apply(peer, change);
      }
      if (msg.r != null) onRev?.(msg.r);
      if (faceChange) renderFaces();
    } else if (msg.t === 'gone') {
      for (const c of [...peers.keys()]) remove(c);
      renderFaces();
    }
  }

  // ---------- peers ----------
  function upsert(data, { snap = false } = {}) {
    let peer = peers.get(data.c);
    if (!peer) {
      peer = {
        c: data.c,
        id: data.id,
        name: 'Guest',
        color: '#00d4ff',
        away: false,
        p: null,
        v: null,
        target: null,
        shown: null,
        lastMove: 0,
        joined: Date.now(),
        cursor: buildCursor(),
        chip: null,
        on: false,
      };
      peers.set(data.c, peer);
    }
    apply(peer, data, { snap });
    return peer;
  }

  function apply(peer, change, { snap = false } = {}) {
    if (change.name !== undefined || change.color !== undefined) {
      if (change.name !== undefined) peer.name = change.name;
      if (change.color !== undefined) peer.color = change.color;
      dress(peer);
    }
    if (change.away !== undefined) peer.away = change.away;
    if (change.touch !== undefined) peer.cursor.classList.toggle('is-touch', Boolean(change.touch));
    if (change.v !== undefined) peer.v = change.v;
    if (change.p !== undefined) setPoint(peer, change.p, snap);
    kick();
  }

  function setPoint(peer, p, snap) {
    peer.p = p;
    if (!p) {
      peer.target = null;
      return;
    }
    const target = Cesium.Cartesian3.fromDegrees(p[0], p[1], p[2]);
    const far = !peer.shown || !peer.on || Cesium.Cartesian3.distance(peer.shown, target) > SNAP_M;
    peer.target = target;
    if (snap || far) peer.shown = Cesium.Cartesian3.clone(target, peer.shown ?? undefined);
    peer.lastMove = Date.now();
  }

  function remove(c) {
    const peer = peers.get(c);
    if (!peer) return;
    peers.delete(c);
    peer.cursor.classList.remove('is-on');
    peer.cursor.classList.add('is-gone');
    setTimeout(() => peer.cursor.remove(), 320);
    peer.chip?.remove();
  }

  function buildCursor() {
    const node = el('div', 'ol-cursor');
    node.innerHTML = `${ARROW}<span class="ol-name"></span>`;
    layer.append(node);
    return node;
  }

  function dress(peer) {
    const ink = inkOn(peer.color);
    for (const node of [peer.cursor, peer.chip].filter(Boolean)) {
      node.style.setProperty('--c', peer.color);
      node.style.setProperty('--ink', ink);
    }
    peer.cursor.querySelector('.ol-name').textContent = peer.name;
    if (peer.chip) {
      peer.chip.querySelector('.ol-chip-face').textContent = initials(peer.name);
      peer.chip.querySelector('.ol-chip-name').textContent = peer.name;
      peer.chip.setAttribute('aria-label', `Go to ${peer.name}'s pointer`);
    }
  }

  // ---------- drawing ----------
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, Cesium.Cartesian3.ZERO);
  const scratch = new Cesium.Cartesian2();
  const toPoint = new Cesium.Cartesian3();
  const scratchA = new Cesium.Cartesian3();
  const scratchB = new Cesium.Cartesian3();
  let raf = 0;
  let lastFrame = 0;
  let safe = null;
  let safeAt = 0;

  function kick() {
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function frame(t) {
    raf = 0;
    const dt = lastFrame ? Math.min(100, t - lastFrame) : 16;
    lastFrame = t;
    const k = 1 - Math.exp(-dt / EASE_MS);
    const W = container.clientWidth;
    const H = container.clientHeight;
    const now = Date.now();
    const camPos = camera.positionWC;
    const settle = Math.max(0.5, camera.positionCartographic.height * 2e-5);
    occluder.cameraPosition = camPos;
    let easing = false;
    const off = [];

    for (const peer of peers.values()) {
      const live = settings.show && peer.target && !peer.away && now - peer.lastMove < IDLE_MS;
      if (!live) {
        show(peer, false);
        chip(peer, null);
        continue;
      }
      if (Cesium.Cartesian3.distance(peer.shown, peer.target) > settle) {
        Cesium.Cartesian3.lerp(peer.shown, peer.target, k, peer.shown);
        easing = true;
      } else Cesium.Cartesian3.clone(peer.target, peer.shown);

      Cesium.Cartesian3.subtract(peer.shown, camPos, toPoint);
      const ahead = Cesium.Cartesian3.dot(toPoint, camera.directionWC) > 0;
      const seen = ahead && occluder.isPointVisible(peer.shown);
      const xy = seen ? scene.cartesianToCanvasCoordinates(peer.shown, scratch) : undefined;
      if (xy && xy.x >= 0 && xy.y >= 0 && xy.x <= W && xy.y <= H) {
        peer.cursor.style.transform = `translate3d(${xy.x.toFixed(1)}px, ${xy.y.toFixed(1)}px, 0)`;
        show(peer, true);
        peer.cursor.classList.toggle('is-still', now - peer.lastMove > 8000);
        chip(peer, null);
      } else {
        show(peer, false);
        if (now - peer.lastMove < CHIP_MS) off.push({ peer, xy });
        else chip(peer, null);
      }
    }
    placeChips(off, W, H, now);
    if (easing) kick();
  }

  function show(peer, on) {
    if (peer.on === on) return;
    peer.on = on;
    peer.cursor.classList.toggle('is-on', on);
  }

  // Off-screen pointers: a chip on the screen's edge, pointing their way.
  function placeChips(list, W, H, now) {
    if (!safe || now - safeAt > 500) measureSafe(W, H, now);
    const { l, t, r, b } = safe;
    const cx = (l + r) / 2;
    const cy = (t + b) / 2;
    const placed = [];
    const right = camera.rightWC;
    const up = camera.upWC;
    for (const { peer, xy } of list) {
      let dx;
      let dy;
      if (xy) {
        // On this side of the Earth, just off the screen: straight that way.
        dx = xy.x - cx;
        dy = xy.y - cy;
      } else {
        // Behind the Earth or behind the camera: the way to turn the globe,
        // along the great circle from the ground below the camera.
        const below = Cesium.Cartesian3.normalize(camera.positionWC, scratchA);
        const there = Cesium.Cartesian3.normalize(peer.shown, scratchB);
        const along = Cesium.Cartesian3.subtract(
          there,
          Cesium.Cartesian3.multiplyByScalar(below, Cesium.Cartesian3.dot(below, there), toPoint),
          toPoint,
        );
        dx = Cesium.Cartesian3.dot(along, right);
        dy = -Cesium.Cartesian3.dot(along, up);
        if (Math.hypot(dx, dy) < 1e-6) dy = -1;
      }
      const len = Math.hypot(dx, dy) || 1;
      dx /= len;
      dy /= len;
      const tx = dx > 0 ? (r - cx) / dx : dx < 0 ? (l - cx) / dx : Infinity;
      const ty = dy > 0 ? (b - cy) / dy : dy < 0 ? (t - cy) / dy : Infinity;
      const hit = Math.min(tx, ty);
      const node = chip(peer, true);
      const w = node.offsetWidth || 120;
      const h = node.offsetHeight || 28;
      let x = Math.min(Math.max(cx + dx * hit - w / 2, l), r - w);
      let y = Math.min(Math.max(cy + dy * hit - h / 2, t), b - h);
      // Keep chips from covering each other.
      for (let guard = 0; guard < 8; guard++) {
        const clash = placed.find((p) => Math.abs(p.x - x) < (p.w + w) / 2 + 4 && Math.abs(p.y - y) < h + 4);
        if (!clash) break;
        y = clash.y + h + 6 > b - h ? clash.y - h - 6 : clash.y + h + 6;
      }
      placed.push({ x, y, w });
      node.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      node.querySelector('.ol-chip-arrow').style.transform = `rotate(${Math.atan2(dy, dx).toFixed(3)}rad)`;
    }
  }

  function chip(peer, on) {
    if (!on) {
      if (peer.chip) peer.chip.classList.remove('is-on');
      return null;
    }
    if (!peer.chip) {
      const node = el('button', 'ol-chip', { type: 'button' });
      node.innerHTML = `<span class="ol-chip-face"></span><span class="ol-chip-name"></span><span class="ol-chip-arrow">${CHEVRON}</span>`;
      node.addEventListener('click', () => goToPointer(peer));
      layer.append(node);
      peer.chip = node;
      dress(peer);
    }
    peer.chip.classList.add('is-on');
    return peer.chip;
  }

  // The open part of the screen: chips stay clear of gev's bars and panels.
  function measureSafe(W, H, now) {
    const box = (sel) => {
      const b = document.querySelector(sel)?.getBoundingClientRect();
      return b?.width && b.height ? b : null;
    };
    let l = 16;
    let t = 84;
    let r = W - 16;
    let b = H - 96;
    // The left rail (its labels stick out when it is expanded) and an open panel.
    const left = document.querySelectorAll(
      '.gev-panel-rail--left, .gev-panel-rail--left .ui-rail__label, #left-panel-stack > .panel-collapsible:not(.collapsed)',
    );
    for (const node of left) {
      const x = node.getBoundingClientRect();
      if (!x.width || x.right >= W / 2) continue;
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.1) continue;
      l = Math.max(l, x.right + 10);
    }
    // The expanded rail's backing is drawn by its ::after, which has no box.
    const nav = document.querySelector('.gev-panel-rail--left .ui-rail');
    if (nav) {
      const after = getComputedStyle(nav, '::after');
      const right = nav.getBoundingClientRect().left + (parseFloat(after.left) || 0) + (parseFloat(after.width) || 0);
      if (after.content !== 'none' && Number(after.opacity) >= 0.1 && right < W / 2) l = Math.max(l, right + 10);
    }
    const rail = box('#right-context-rail');
    if (rail && rail.left > W / 2) r = Math.min(r, rail.left - 10);
    const top = box('#top-center-actions');
    if (top && top.bottom < H / 3) t = Math.max(t, top.bottom + 10);
    for (const sel of ['#gev-omnibar', '#command-dock']) {
      const x = box(sel);
      if (x && x.top > (H * 2) / 3) b = Math.min(b, x.top - 10);
    }
    safe = { l, t, r: Math.max(l + 160, r), b: Math.max(t + 120, b) };
    safeAt = now;
  }

  const offPostRender = scene.postRender.addEventListener(kick);
  // Idle pointers fade, and edge chips age out, without any new message.
  const ageTimer = setInterval(() => peers.size && kick(), 1000);

  // ---------- going to someone ----------
  function goToView(peer) {
    if (!peer.v) return goToPointer(peer);
    const [lon, lat, h, heading, pitch] = peer.v;
    camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(lon, lat, h),
      orientation: { heading, pitch, roll: 0 },
      duration: 1.8,
      complete: () => ping(peer),
    });
  }

  function goToPointer(peer) {
    if (!peer.target) return peer.v ? goToView(peer) : undefined;
    const range = Math.min(2e7, Math.max(1500, camera.positionCartographic.height));
    camera.flyToBoundingSphere(new Cesium.BoundingSphere(peer.target, 1), {
      offset: new Cesium.HeadingPitchRange(camera.heading, Math.min(-0.35, camera.pitch), range),
      duration: 1.6,
      complete: () => ping(peer),
    });
  }

  function ping(peer) {
    peer.cursor.classList.remove('is-ping');
    void peer.cursor.offsetWidth;
    peer.cursor.classList.add('is-ping');
    setTimeout(() => peer.cursor.classList.remove('is-ping'), 1400);
  }

  // ---------- faces ----------
  function people() {
    const byId = new Map();
    for (const peer of peers.values()) {
      if (peer.id === myId) continue; // my other tabs
      const seen = byId.get(peer.id);
      if (!seen || peer.lastMove > seen.lastMove) byId.set(peer.id, peer);
    }
    return [...byId.values()].sort((a, b) => b.lastMove - a.lastMove || a.joined - b.joined);
  }

  function renderFaces() {
    hideHint();
    const list = people();
    const shown = list.slice(0, MAX_FACES);
    faces.replaceChildren(
      ...shown.map((peer) => {
        const face = el('button', 'ol-face', { type: 'button', 'aria-label': `${peer.name}: go to what they see` });
        face.style.setProperty('--c', peer.color);
        face.style.setProperty('--ink', inkOn(peer.color));
        face.classList.toggle('is-away', peer.away);
        face.textContent = initials(peer.name);
        face.addEventListener('click', () => goToView(peer));
        face.addEventListener('pointerenter', () => showHint(face, peer));
        face.addEventListener('focus', () => showHint(face, peer));
        face.addEventListener('pointerleave', hideHint);
        face.addEventListener('blur', hideHint);
        return face;
      }),
    );
    if (list.length > MAX_FACES) {
      const more = el('span', 'ol-more');
      more.textContent = `+${list.length - MAX_FACES}`;
      more.title = list.slice(MAX_FACES).map((p) => p.name).join(', ');
      faces.append(more);
    }
    stack.classList.toggle('is-alone', !list.length);
    dressMe();
    report();
    placeStack();
  }

  function dressMe() {
    meButton.style.setProperty('--c', settings.color);
    meButton.style.setProperty('--ink', inkOn(settings.color));
    meButton.textContent = initials(getName() || 'Guest');
    meButton.classList.toggle('needs-name', !getName());
    const n = people().length;
    meButton.setAttribute(
      'aria-label',
      `You${getName() ? ` (${getName()})` : ''}. ${n ? `${n} other ${n === 1 ? 'person is' : 'people are'} here.` : 'Nobody else is here.'} Settings`,
    );
  }

  function showHint(anchor, peer) {
    const state = peer.away ? 'Away from the map' : peer.target ? 'Pointing at the map' : 'Looking around';
    hint.innerHTML = '';
    const name = el('strong');
    name.textContent = peer.name;
    const line = el('span');
    line.textContent = state;
    const act = el('em');
    act.textContent = touchOnly ? 'Tap to see what they see' : 'Click to see what they see';
    hint.append(name, line, act);
    hint.style.setProperty('--c', peer.color);
    hint.hidden = false;
    const box = anchor.getBoundingClientRect();
    const x = Math.min(innerWidth - hint.offsetWidth - 8, Math.max(8, box.left + box.width / 2 - hint.offsetWidth / 2));
    hint.style.transform = `translate(${x}px, ${box.bottom + 8}px)`;
  }
  function hideHint() {
    hint.hidden = true;
  }

  // ---------- my settings ----------
  function buildPopover() {
    const node = el('div', 'ol-pop', { role: 'dialog', 'aria-label': 'Your live pointer' });
    node.hidden = true;
    node.innerHTML = `
      <div class="ol-pop-head"><span class="ol-pop-face"></span><div><strong>You</strong><span class="ol-pop-sub"></span></div></div>
      <label class="ol-pop-label" for="ol-name">Name others see</label>
      <input id="ol-name" class="ol-pop-input" maxlength="40" autocomplete="nickname" placeholder="e.g. Sam" />
      <div class="ol-pop-label">Your colour</div>
      <div class="ol-swatches" role="radiogroup" aria-label="Your colour"></div>
      <label class="ol-switch"><input type="checkbox" data-k="share" /><span class="ol-switch-ui"></span><span>Share my pointer</span></label>
      <label class="ol-switch"><input type="checkbox" data-k="show" /><span class="ol-switch-ui"></span><span>Show other people's pointers</span></label>
      <p class="ol-pop-note">Pointers are live only. Nothing is saved.</p>`;
    const input = node.querySelector('.ol-pop-input');
    const swatches = node.querySelector('.ol-swatches');
    for (const color of POINTER_COLORS) {
      const sw = el('button', 'ol-swatch', { type: 'button', role: 'radio', 'aria-label': COLOR_NAMES[color], title: COLOR_NAMES[color] });
      sw.style.setProperty('--c', color);
      sw.addEventListener('click', () => {
        settings.color = color;
        write(KEYS.color, color);
        link.send({ t: 'n', color });
        refresh();
      });
      swatches.append(sw);
    }
    const commit = () => {
      const name = input.value.trim().slice(0, 40);
      if (name === (getName() || '')) return;
      setName(name);
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        commit();
        close();
      }
    });
    for (const box of node.querySelectorAll('.ol-switch input')) {
      box.addEventListener('change', () => {
        settings[box.dataset.k] = box.checked;
        write(KEYS[box.dataset.k], box.checked);
        if (box.dataset.k === 'share' && !box.checked) sendPoint(null);
        if (box.dataset.k === 'share' && box.checked) pickNow();
        kick();
      });
    }
    function refresh() {
      const face = node.querySelector('.ol-pop-face');
      face.textContent = initials(getName() || 'Guest');
      face.style.setProperty('--c', settings.color);
      face.style.setProperty('--ink', inkOn(settings.color));
      const n = people().length;
      node.querySelector('.ol-pop-sub').textContent =
        status !== 'live' ? 'Reconnecting…' : n ? `${n} other${n === 1 ? '' : 's'} here now` : 'Nobody else is here yet';
      for (const sw of swatches.children)
        sw.setAttribute('aria-checked', String(sw.style.getPropertyValue('--c') === settings.color));
      for (const box of node.querySelectorAll('.ol-switch input')) box.checked = settings[box.dataset.k];
      dressMe();
    }
    function place() {
      const box = stack.getBoundingClientRect();
      node.style.top = `${box.bottom + 8}px`;
      node.style.right = `${Math.max(8, innerWidth - box.right)}px`;
    }
    function open() {
      input.value = getName() || '';
      refresh();
      node.hidden = false;
      place();
      meButton.setAttribute('aria-expanded', 'true');
      requestAnimationFrame(() => input.focus());
    }
    function close() {
      if (node.hidden) return;
      commit();
      node.hidden = true;
      meButton.setAttribute('aria-expanded', 'false');
    }
    return { node, open, close, refresh, place, input };
  }

  meButton.addEventListener('click', () => (pop.node.hidden ? pop.open() : pop.close()));
  const onDocDown = (e) => {
    if (!pop.node.hidden && !pop.node.contains(e.target) && !meButton.contains(e.target)) pop.close();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && !pop.node.hidden) {
      pop.close();
      meButton.focus();
    }
  };
  document.addEventListener('pointerdown', onDocDown, true);
  document.addEventListener('keydown', onKey);

  // In the top bar on a desktop, left of Stories (or of the style readout when
  // Stories is off) and centred on it. On a phone, in the top-left corner
  // beside the globe buttons when it fits there, else one row lower.
  function placeStack() {
    if (!stack.isConnected) return;
    const mobile = document.body.classList.contains('mobile-shell');
    stack.classList.toggle('is-mobile', mobile);
    const anchor = [document.getElementById('hStories'), document.getElementById('style-indicator')]
      .map((node) => node?.getBoundingClientRect())
      .find((box) => box?.width && box.height);
    if (!mobile && anchor) {
      stack.style.top = `${Math.round(anchor.top + anchor.height / 2 - 18)}px`;
      stack.style.right = `${Math.round(innerWidth - anchor.left + 12)}px`;
      stack.style.left = 'auto';
    } else if (mobile) {
      const buttons = document.getElementById('top-center-actions')?.getBoundingClientRect();
      const fits = buttons?.height && stack.getBoundingClientRect().left + stack.offsetWidth + 10 <= buttons.left;
      stack.style.top = fits ? `${Math.round(buttons.top + (buttons.height - stack.offsetHeight) / 2)}px` : '';
      stack.style.right = '';
      stack.style.left = '';
    } else {
      stack.style.top = '';
      stack.style.right = '';
      stack.style.left = '';
    }
    if (!pop.node.hidden) pop.place();
  }
  placeStack();
  window.addEventListener('resize', placeStack);
  const placeTimer = setInterval(placeStack, 3000);
  const bodyWatch = new MutationObserver(placeStack);
  bodyWatch.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // ---------- my pointer and view ----------
  let lastXY = null;
  let pickTimer = 0;
  let lastPick = 0;
  let lastKey = '';

  // Close up, the pointer lands on buildings and terrain (a depth pick). That
  // read stalls the GPU, so while the camera moves it lands instead on a
  // smooth Earth at the last ground height found (plain math), and one exact
  // pick follows when the camera stops.
  let cameraMoving = false;
  let groundHeight = 0;
  let groundShell = Cesium.Ellipsoid.WGS84;

  function groundAt({ x, y }) {
    const close = host && camera.positionCartographic.height < PICK_DEPTH_BELOW_M;
    let position = close && !cameraMoving ? pickGroundPosition(host, { x, y }) : null;
    if (!position) {
      const shell = close ? groundShell : Cesium.Ellipsoid.WGS84;
      position = camera.pickEllipsoid(new Cesium.Cartesian2(x, y), shell);
    }
    if (!position) return null;
    const c = Cesium.Cartographic.fromCartesian(new Cesium.Cartesian3(position.x, position.y, position.z));
    if (!c) return null;
    if (close && !cameraMoving && Math.abs(c.height - groundHeight) > 1) {
      groundHeight = c.height;
      const r = Cesium.Ellipsoid.WGS84.radii;
      groundShell = new Cesium.Ellipsoid(r.x + groundHeight, r.y + groundHeight, r.z + groundHeight);
    }
    return [deg(c.longitude), deg(c.latitude), Math.round(c.height)];
  }

  function sendPoint(p) {
    const key = p ? `${p[0].toFixed(6)},${p[1].toFixed(6)},${p[2]}` : 'none';
    if (key === lastKey) return;
    if (link.send({ t: 'p', p })) lastKey = key;
  }

  function pickNow() {
    clearTimeout(pickTimer);
    pickTimer = 0;
    lastPick = performance.now();
    if (!settings.share) return;
    sendPoint(lastXY ? groundAt(lastXY) : null);
  }
  function schedulePick() {
    if (pickTimer || !lastXY) return;
    pickTimer = setTimeout(pickNow, Math.max(0, lastPick + PICK_MS - performance.now()));
  }

  // A mouse or pen pointer is wherever it hovers. A finger is a phone's
  // pointer: it follows the finger while it touches the map (a drag keeps the
  // same ground spot under it) and stays where the finger lifted, resting like
  // a still mouse pointer, until the next touch.
  let fingerId = null;
  const place = (e) => {
    const box = canvas.getBoundingClientRect();
    lastXY = { x: e.clientX - box.left, y: e.clientY - box.top };
    schedulePick();
  };
  const onDown = (e) => {
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    fingerId = e.pointerId;
    place(e);
  };
  const onMove = (e) => {
    if (e.pointerType === 'touch' ? e.pointerId === fingerId : true) place(e);
  };
  const onUp = (e) => {
    if (e.pointerId !== fingerId) return;
    fingerId = null;
    if (!lastXY) return;
    pickNow(); // where the finger lifted, then no more picks until the next touch
    lastXY = null;
  };
  const onLeave = (e) => {
    if (e?.pointerType === 'touch') return;
    fingerId = null;
    lastXY = null;
    pickNow();
  };
  canvas.addEventListener('pointerdown', onDown, { passive: true });
  canvas.addEventListener('pointermove', onMove, { passive: true });
  canvas.addEventListener('pointerleave', onLeave);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  window.addEventListener('blur', onLeave);
  // The ground under a still pointer changes while the camera moves (and only
  // then: picking reads the depth buffer, so a still view does not pick).
  const lastCam = { p: new Cesium.Cartesian3(), d: new Cesium.Cartesian3() };
  const offPickOnRender = scene.postRender.addEventListener(() => {
    if (!lastXY) return;
    const p = camera.positionWC;
    const d = camera.directionWC;
    if (Cesium.Cartesian3.equalsEpsilon(p, lastCam.p, 0, 0.05) && Cesium.Cartesian3.equalsEpsilon(d, lastCam.d, 1e-7)) return;
    Cesium.Cartesian3.clone(p, lastCam.p);
    Cesium.Cartesian3.clone(d, lastCam.d);
    schedulePick();
  });

  let lastView = 0;
  function sendView(force = false) {
    const now = performance.now();
    if (!force && now - lastView < VIEW_MS) return;
    const c = camera.positionCartographic;
    if (link.send({ t: 'v', v: [deg(c.longitude), deg(c.latitude), Math.round(c.height), camera.heading, camera.pitch] }))
      lastView = now;
  }
  const offMoveStart = camera.moveStart.addEventListener(() => {
    cameraMoving = true;
  });
  const offMoveEnd = camera.moveEnd.addEventListener(() => {
    cameraMoving = false;
    sendView(true);
    if (lastXY) pickNow();
  });
  const offChanged = camera.changed.addEventListener(() => sendView());

  const onVisibility = () => {
    const away = document.visibilityState === 'hidden';
    link.send({ t: 'a', away });
    if (away) lastKey = 'none';
  };
  document.addEventListener('visibilitychange', onVisibility);

  dressMe();

  return {
    /** The name changed elsewhere (the Regions panel). */
    rename(name) {
      link.send({ t: 'n', name: name || 'Guest' });
      dressMe();
      if (!pop.node.hidden) pop.refresh();
    },
    get people() {
      return people().length;
    },
    destroy() {
      link.close();
      cancelAnimationFrame(raf);
      clearInterval(ageTimer);
      clearInterval(placeTimer);
      clearTimeout(pickTimer);
      offPostRender();
      offPickOnRender();
      offMoveStart();
      offMoveEnd();
      offChanged();
      bodyWatch.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      window.removeEventListener('blur', onLeave);
      window.removeEventListener('resize', placeStack);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('pointerdown', onDocDown, true);
      document.removeEventListener('keydown', onKey);
      layer.remove();
      stack.remove();
      hint.remove();
      pop.node.remove();
    },
  };
}
