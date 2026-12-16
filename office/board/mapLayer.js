/**
 * What the Regions board draws on the globe, and the clicks it takes.
 *
 * - State outlines (all US states) while the panel is open.
 * - County fills, one ground primitive per state, built when a state is
 *   focused or holds a selected county. Every county of that state is an
 *   instance, so hover and select only recolour (no rebuild, no lag).
 * - County outlines for the focused state.
 * - Pins (billboards) with their titles as world-overlay labels; gev draws
 *   no Cesium text labels.
 *
 * Picking is geometric: the ground point under the pointer is tested against
 * the county polygons, so no GPU pick runs on hover.
 */
import * as Cesium from 'cesium';
import { overlayHost } from '../../src/app/layers/overlayHost.js';
import {
  claimPointer,
  inputFor,
  pickGroundPosition,
  releasePointer,
} from '../../src/input/dispatcher.js';

const OWNER = 'office-board';
const SRC_STATES = 'office-board-states';
const SRC_COUNTIES = 'office-board-counties';
const SRC_PINS = 'office-board-pins';
const CLEAR = new Cesium.Color(0, 0, 0, 0);

const ringPositions = (ring) =>
  Cesium.Cartesian3.fromDegreesArray(ring.flat());

/** One pin glyph per colour: a teardrop with a light core and a dark rim. */
const pinImages = new Map();
function pinImage(color, selected = false) {
  const key = `${color}|${selected}`;
  if (pinImages.has(key)) return pinImages.get(key);
  const scale = 2;
  const w = 30;
  const h = 40;
  const canvas = document.createElement('canvas');
  canvas.width = w * scale;
  canvas.height = h * scale;
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  const cx = w / 2;
  const r = 11;
  const top = 3;
  g.shadowColor = 'rgba(0,0,0,0.55)';
  g.shadowBlur = 4;
  g.shadowOffsetY = 1.5;
  g.beginPath();
  g.moveTo(cx, h - 2);
  g.bezierCurveTo(cx - 4, h - 12, cx - r, top + r + 7, cx - r, top + r);
  g.arc(cx, top + r, r, Math.PI, 0);
  g.bezierCurveTo(cx + r, top + r + 7, cx + 4, h - 12, cx, h - 2);
  g.closePath();
  g.fillStyle = color;
  g.fill();
  g.shadowColor = 'transparent';
  g.lineWidth = selected ? 2.4 : 1.4;
  g.strokeStyle = selected ? '#ffffff' : 'rgba(5,12,20,0.85)';
  g.stroke();
  g.beginPath();
  g.arc(cx, top + r, 4.2, 0, Math.PI * 2);
  g.fillStyle = 'rgba(255,255,255,0.95)';
  g.fill();
  pinImages.set(key, canvas);
  return canvas;
}

/**
 * @param {object} options
 * @param {object} options.viewer Cesium viewer (drawing, camera).
 * @param {object|null} options.host The app's scene object (input).
 * @param {() => void} options.requestRender
 * @param {(hit: {lon: number, lat: number, height: number, x: number, y: number}|null) => void} options.onHover
 * @param {(hit: {lon: number, lat: number, height: number}) => void} options.onGroundClick
 * @param {(pinId: string) => void} options.onPinClick
 * @param {() => void} options.onPointerLost
 */
export function createMapLayer({
  viewer,
  host,
  requestRender,
  onHover,
  onGroundClick,
  onPinClick,
  onPointerLost,
}) {
  const scene = viewer.scene;
  // Input goes through the app's own scene object, so this shares the one
  // dispatcher every layer uses (see findSceneHost in main.js).
  const sceneHost = host ?? viewer;
  const input = inputFor(sceneHost);
  let regions = null;
  let statesPrimitive = null;
  let countyOutline = null;
  let focusSt = null;
  /** st → {primitive, parts: Map<geoid, string[]>} */
  const fills = new Map();
  let fillColorOf = () => CLEAR;
  let hoverGeoid = null;
  let hoverSt = null;
  let showStates = false;

  const pins = new Cesium.BillboardCollection({ scene });
  scene.primitives.add(pins);
  /** id → {billboard, pin} */
  const pinMarks = new Map();
  let selectedPin = null;
  let pinsVisible = true;
  let pinsData = [];

  // Billboards draw over everything, so the far side of the globe is culled
  // by hand: a pin behind the Earth is hidden.
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, Cesium.Cartesian3.ZERO);
  const removePreRender = scene.preRender.addEventListener(() => {
    occluder.cameraPosition = scene.camera.positionWC;
    for (const { billboard, position } of pinMarks.values()) {
      const visible = pinsVisible && occluder.isPointVisible(position);
      if (billboard.show !== visible) billboard.show = visible;
    }
  });

  // Ground primitives finish on workers; keep frames coming until they do.
  function renderUntilReady(primitive) {
    const started = performance.now();
    const tick = () => {
      requestRender();
      if (primitive.isDestroyed?.() || primitive.ready || performance.now() - started > 15000) {
        if (primitive.ready) onReady.get(primitive)?.();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  const onReady = new WeakMap();

  // ---------- states ----------

  function stateColor(st) {
    if (st === focusSt) return new Cesium.Color(0, 0.83, 1, 0.0);
    if (st === hoverSt) return new Cesium.Color(0.55, 0.95, 1, 1);
    return new Cesium.Color(0, 0.83, 1, 0.5);
  }

  function buildStates() {
    if (statesPrimitive || !regions) return;
    const instances = [];
    for (const state of regions.states.values()) {
      const polygons =
        state.polygons ?? state.counties.flatMap((c) => c.polygons);
      polygons.forEach(([outer], i) => {
        if (outer.length < 3) return;
        instances.push(
          new Cesium.GeometryInstance({
            id: `${state.st}:${i}`,
            geometry: new Cesium.GroundPolylineGeometry({
              positions: ringPositions(outer),
              loop: true,
              width: 1.6,
            }),
            attributes: {
              color: Cesium.ColorGeometryInstanceAttribute.fromColor(stateColor(state.st)),
            },
          }),
        );
      });
    }
    statesPrimitive = new Cesium.GroundPolylinePrimitive({
      geometryInstances: instances,
      appearance: new Cesium.PolylineColorAppearance(),
      asynchronous: true,
      releaseGeometryInstances: true,
      allowPicking: false,
      show: showStates,
    });
    scene.groundPrimitives.add(statesPrimitive);
    onReady.set(statesPrimitive, recolorStates);
    renderUntilReady(statesPrimitive);
  }

  function recolorStates(only) {
    if (!statesPrimitive?.ready || !regions) return;
    const list = only ? only.filter(Boolean).map((st) => regions.states.get(st)) : regions.states.values();
    for (const state of list) {
      if (!state) continue;
      const value = Cesium.ColorGeometryInstanceAttribute.toValue(stateColor(state.st));
      const count = (state.polygons ?? state.counties.flatMap((c) => c.polygons)).length;
      for (let i = 0; i < count; i++) {
        const attrs = statesPrimitive.getGeometryInstanceAttributes(`${state.st}:${i}`);
        if (attrs) attrs.color = value;
      }
    }
    requestRender();
  }

  function stateLabels() {
    if (!showStates || focusSt || !regions) {
      overlayHost.clearSource(SRC_STATES);
      return;
    }
    overlayHost.setEntries(
      SRC_STATES,
      regions.stateList
        .filter((s) => s.polygons)
        .map((s) => ({
          id: s.st,
          position: Cesium.Cartesian3.fromDegrees(s.label[0], s.label[1], 0),
          variant: 'label',
          title: s.name,
          accent: '#00d4ff',
          priority: s.st === hoverSt ? 10 : 1,
        })),
      { collisionCapacity: 64 },
    );
  }

  // ---------- counties ----------

  function buildFill(st) {
    if (fills.has(st) || !regions) return;
    const state = regions.states.get(st);
    if (!state) return;
    const instances = [];
    const parts = new Map();
    for (const county of state.counties) {
      const ids = [];
      county.polygons.forEach(([outer, ...holes], i) => {
        if (outer.length < 3) return;
        const id = `${county.geoid}:${i}`;
        ids.push(id);
        instances.push(
          new Cesium.GeometryInstance({
            id,
            geometry: new Cesium.PolygonGeometry({
              polygonHierarchy: new Cesium.PolygonHierarchy(
                ringPositions(outer),
                holes
                  .filter((h) => h.length >= 3)
                  .map((h) => new Cesium.PolygonHierarchy(ringPositions(h))),
              ),
              granularity: Cesium.Math.RADIANS_PER_DEGREE / 2,
            }),
            attributes: {
              color: Cesium.ColorGeometryInstanceAttribute.fromColor(
                fillColorOf(county.geoid, county.geoid === hoverGeoid),
              ),
            },
          }),
        );
      });
      parts.set(county.geoid, ids);
    }
    const primitive = new Cesium.GroundPrimitive({
      geometryInstances: instances,
      appearance: new Cesium.PerInstanceColorAppearance({ flat: true, translucent: true }),
      asynchronous: true,
      releaseGeometryInstances: true,
      allowPicking: false,
      classificationType: Cesium.ClassificationType.BOTH,
      show: showStates,
    });
    scene.groundPrimitives.add(primitive);
    const fill = { primitive, parts };
    fills.set(st, fill);
    onReady.set(primitive, () => recolorFill(st));
    renderUntilReady(primitive);
  }

  function recolorFill(st, only) {
    const fill = fills.get(st);
    if (!fill?.primitive.ready) return;
    const geoids = only ?? fill.parts.keys();
    for (const geoid of geoids) {
      const ids = fill.parts.get(geoid);
      if (!ids) continue;
      const value = Cesium.ColorGeometryInstanceAttribute.toValue(
        fillColorOf(geoid, geoid === hoverGeoid),
      );
      for (const id of ids) {
        const attrs = fill.primitive.getGeometryInstanceAttributes(id);
        if (attrs) attrs.color = value;
      }
    }
    requestRender();
  }

  function buildCountyOutline() {
    if (countyOutline) {
      scene.groundPrimitives.remove(countyOutline);
      countyOutline = null;
    }
    const state = focusSt && regions?.states.get(focusSt);
    if (!state) return;
    const instances = [];
    for (const county of state.counties)
      county.polygons.forEach(([outer], i) => {
        if (outer.length < 3) return;
        instances.push(
          new Cesium.GeometryInstance({
            id: `${county.geoid}:${i}`,
            geometry: new Cesium.GroundPolylineGeometry({
              positions: ringPositions(outer),
              loop: true,
              width: 1.2,
            }),
            attributes: {
              color: Cesium.ColorGeometryInstanceAttribute.fromColor(
                new Cesium.Color(0.85, 0.95, 1, 0.55),
              ),
            },
          }),
        );
      });
    countyOutline = new Cesium.GroundPolylinePrimitive({
      geometryInstances: instances,
      appearance: new Cesium.PolylineColorAppearance(),
      asynchronous: true,
      allowPicking: false,
      show: showStates,
    });
    scene.groundPrimitives.add(countyOutline);
    renderUntilReady(countyOutline);
  }

  // Selected counties get a bright edge in their list's colour, so a list
  // reads at country scale where the fills are only specks.
  let selection = [];
  let selectionKey = '';
  function setSelection(entries) {
    const key = entries.map((e) => `${e.geoid}${e.color}`).join('|');
    if (key === selectionKey || !regions) return;
    selectionKey = key;
    const instances = [];
    for (const { geoid, color } of entries) {
      const county = regions.counties.get(geoid);
      if (!county) continue;
      const value = Cesium.Color.fromCssColorString(color).withAlpha(0.95);
      county.polygons.forEach(([outer], i) => {
        if (outer.length < 3) return;
        instances.push(
          new Cesium.GeometryInstance({
            id: `sel:${geoid}:${i}`,
            geometry: new Cesium.GroundPolylineGeometry({
              positions: ringPositions(outer),
              loop: true,
              width: 2.4,
            }),
            attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor(value) },
          }),
        );
      });
    }
    const dropOthers = (keep) => {
      for (const prim of selection)
        if (prim !== keep) scene.groundPrimitives.remove(prim);
      selection = keep ? [keep] : [];
      requestRender();
    };
    if (!instances.length) return dropOthers(null);
    const next = new Cesium.GroundPolylinePrimitive({
      geometryInstances: instances,
      appearance: new Cesium.PolylineColorAppearance(),
      asynchronous: true,
      allowPicking: false,
      show: showStates,
    });
    scene.groundPrimitives.add(next);
    selection.push(next);
    // The old edges stay until the new ones draw, so nothing blinks.
    onReady.set(next, () => {
      if (selection[selection.length - 1] === next) dropOthers(next);
    });
    renderUntilReady(next);
  }

  function countyLabels(isSelected) {
    const state = focusSt && regions?.states.get(focusSt);
    if (!state) {
      overlayHost.clearSource(SRC_COUNTIES);
      return;
    }
    overlayHost.setEntries(
      SRC_COUNTIES,
      state.counties.map((c) => ({
        id: c.geoid,
        position: Cesium.Cartesian3.fromDegrees(c.label[0], c.label[1], 0),
        variant: 'label',
        title: c.name,
        accent: isSelected(c.geoid) || '#9fdcff',
        emphasis: Boolean(isSelected(c.geoid)),
        priority: c.geoid === hoverGeoid ? 20 : isSelected(c.geoid) ? 5 : Math.min(4, c.areaKm2 / 2000),
      })),
      { collisionCapacity: 96, maxVisible: 90 },
    );
  }

  // ---------- pins ----------

  function pinPosition(pin) {
    return Cesium.Cartesian3.fromDegrees(pin.lon, pin.lat, Math.max(0, pin.data.height ?? 0));
  }

  function setPins(list, { selected = selectedPin } = {}) {
    pinsData = list;
    selectedPin = selected;
    const seen = new Set();
    for (const pin of list) {
      seen.add(pin.id);
      const position = pinPosition(pin);
      const image = pinImage(pin.data.color, pin.id === selectedPin);
      let mark = pinMarks.get(pin.id);
      if (!mark) {
        const billboard = pins.add({
          position,
          image,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
          scale: 0.5,
          id: `${OWNER}:${pin.id}`,
        });
        mark = { billboard, position, pin };
        pinMarks.set(pin.id, mark);
      }
      mark.pin = pin;
      mark.position = position;
      mark.billboard.position = position;
      mark.billboard.image = image;
      mark.billboard.scale = pin.id === selectedPin ? 0.62 : 0.5;
    }
    for (const [id, mark] of pinMarks)
      if (!seen.has(id)) {
        pins.remove(mark.billboard);
        pinMarks.delete(id);
      }
    pinLabels();
    requestRender();
  }

  function pinLabels() {
    if (!pinsVisible || !pinsData.length) {
      overlayHost.clearSource(SRC_PINS);
      return;
    }
    overlayHost.setEntries(
      SRC_PINS,
      pinsData.map((pin) => ({
        id: pin.id,
        position: pinPosition(pin),
        variant: 'label',
        title: pin.data.title,
        accent: pin.data.color,
        emphasis: pin.id === selectedPin,
        priority: pin.id === selectedPin ? 30 : 8,
        // The glyph stands above its tip: keep the title clear of it.
        anchorRadiusPx: 15,
        minAnchorGapPx: 4,
        accessibilityLabel: `Pin: ${pin.data.title}`,
        activate: () => onPinClick(pin.id),
      })),
      { collisionCapacity: 64 },
    );
  }

  /** The pin drawn under a screen point (its glyph stands above its anchor). */
  function pinAt(position) {
    let best = null;
    let bestD = Infinity;
    const out = new Cesium.Cartesian2();
    for (const { billboard, position: world, pin } of pinMarks.values()) {
      if (!billboard.show) continue;
      const p = Cesium.SceneTransforms.worldToWindowCoordinates(scene, world, out);
      if (!p) continue;
      const dx = position.x - p.x;
      const dy = position.y - (p.y - 12);
      if (Math.abs(dx) <= 13 && dy >= -14 && dy <= 14) {
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = pin.id;
        }
      }
    }
    return best;
  }

  // ---------- pointer ----------

  let lease = null;
  let leaseOffs = [];
  let moveFrame = 0;
  let lastMove = null;

  function groundAt(position) {
    const world = pickGroundPosition(sceneHost, position);
    if (!world) return null;
    const c = Cesium.Cartographic.fromCartesian(new Cesium.Cartesian3(world.x, world.y, world.z));
    if (!c) return null;
    return {
      lon: Cesium.Math.toDegrees(c.longitude),
      lat: Cesium.Math.toDegrees(c.latitude),
      height: c.height,
    };
  }

  function handleMove(event) {
    lastMove = event.endPosition;
    if (moveFrame) return;
    moveFrame = requestAnimationFrame(() => {
      moveFrame = 0;
      const at = lastMove && groundAt(lastMove);
      onHover(at ? { ...at, x: lastMove.x, y: lastMove.y } : null);
    });
  }

  function handleClick(event) {
    const pinId = pinAt(event.position);
    if (pinId) return onPinClick(pinId);
    const at = groundAt(event.position);
    if (at) onGroundClick(at);
  }

  /** Take the pointer: clicks on the globe come here instead of selecting aircraft or cameras. */
  function holdPointer() {
    if (lease) return;
    lease = claimPointer(OWNER, {
      onLost: () => {
        lease = null;
        for (const off of leaseOffs) off();
        leaseOffs = [];
        onHover(null);
        onPointerLost();
      },
    });
    if (!lease) return;
    leaseOffs = [
      input.onPointer('click', handleClick, { lease }),
      input.onPointer('move', handleMove, { lease }),
      input.suppressStockClicks(),
    ];
    viewer.container?.classList.add('office-board-picking');
  }

  function releasePointerHold() {
    viewer.container?.classList.remove('office-board-picking');
    if (!lease) return;
    const held = lease;
    lease = null;
    for (const off of leaseOffs) off();
    leaseOffs = [];
    releasePointer(held);
    onHover(null);
  }

  // A click on a pin while no tool holds the pointer opens its note, and
  // the click goes no further (no aircraft or camera beneath it is selected).
  const offOverlay = input.onOverlayClick((event) => {
    const pinId = pinAt(event.position);
    if (!pinId) return false;
    onPinClick(pinId);
    return true;
  });

  // ---------- camera ----------

  // `bottomCover`: share of the screen a phone sheet hides at the bottom; the
  // box grows south by as much, so what matters lands in the open part.
  function flyToBox([w, s, e, n], { pad = 0.12, duration = 1.4, bottomCover = 0 } = {}) {
    const dx = (e - w) * pad;
    const dy = (n - s) * pad;
    const cover = Math.min(0.7, Math.max(0, bottomCover));
    const south = s - dy - ((n - s + 2 * dy) * cover) / (1 - cover);
    viewer.camera.flyTo({
      destination: Cesium.Rectangle.fromDegrees(w - dx, Math.max(-89, south), e + dx, n + dy),
      duration,
    });
    requestRender();
  }

  function flyToPin(pin) {
    const target = pinPosition(pin);
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 400), {
      offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-55), 4500),
      duration: 1.4,
    });
    requestRender();
  }

  return {
    /**
     * Ground height (metres) at a point, from the 3D buildings or terrain
     * when they are loaded there, else 0. A pin at height 0 in the hills
     * would sit under the ground.
     */
    async groundHeight(lon, lat) {
      const at = Cesium.Cartographic.fromDegrees(lon, lat);
      try {
        if (scene.sampleHeightSupported) {
          const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 4000));
          const hits = await Promise.race([scene.sampleHeightMostDetailed([at.clone()]), timeout]);
          const height = hits?.[0]?.height;
          if (Number.isFinite(height)) return height;
        }
      } catch {
        // Fall through to the globe.
      }
      const height = scene.globe?.getHeight?.(at);
      return Number.isFinite(height) ? height : 0;
    },
    setRegions(r) {
      regions = r;
      buildStates();
    },
    /** @param {(geoid: string, hovered: boolean) => Cesium.Color} fn */
    setFillColors(fn) {
      fillColorOf = (geoid, hovered) => {
        const css = fn(geoid, hovered);
        return css ? Cesium.Color.fromCssColorString(css) : CLEAR;
      };
    },
    /** States that must have fills: the focused one and any with a shown selection. */
    ensureFills(sts) {
      for (const st of sts) buildFill(st);
    },
    setSelection,
    recolor(st, geoids) {
      if (st) recolorFill(st, geoids);
      else for (const key of fills.keys()) recolorFill(key);
    },
    setShowStates(on) {
      showStates = on;
      if (statesPrimitive) statesPrimitive.show = on;
      if (countyOutline) countyOutline.show = on;
      for (const { primitive } of fills.values()) primitive.show = on;
      for (const prim of selection) prim.show = on;
      stateLabels();
      if (!on) overlayHost.clearSource(SRC_COUNTIES);
      requestRender();
    },
    setFocus(st, isSelected) {
      const previous = focusSt;
      focusSt = st;
      if (st) buildFill(st);
      buildCountyOutline();
      recolorStates([previous, st]);
      stateLabels();
      if (showStates) countyLabels(isSelected);
    },
    refreshCountyLabels(isSelected) {
      if (showStates) countyLabels(isSelected);
      else overlayHost.clearSource(SRC_COUNTIES);
    },
    setHover({ st = null, geoid = null } = {}, isSelected) {
      if (st !== hoverSt) {
        const previous = hoverSt;
        hoverSt = st;
        recolorStates([previous, st]);
      }
      if (geoid !== hoverGeoid) {
        const previous = hoverGeoid;
        hoverGeoid = geoid;
        const touched = [previous, geoid].filter(Boolean);
        for (const g of touched) {
          const county = regions?.counties.get(g);
          if (county) recolorFill(county.st, [g]);
        }
        if (isSelected) countyLabels(isSelected);
      }
    },
    setPins,
    selectPin(id) {
      selectedPin = id;
      setPins(pinsData, { selected: id });
    },
    setPinsVisible(on) {
      pinsVisible = on;
      pinLabels();
      requestRender();
    },
    holdPointer,
    releasePointer: releasePointerHold,
    holdsPointer: () => Boolean(lease),
    flyToBox,
    flyToPin,
    destroy() {
      releasePointerHold();
      offOverlay();
      removePreRender();
      for (const src of [SRC_STATES, SRC_COUNTIES, SRC_PINS]) overlayHost.clearSource(src);
      for (const { primitive } of fills.values()) scene.groundPrimitives.remove(primitive);
      fills.clear();
      if (statesPrimitive) scene.groundPrimitives.remove(statesPrimitive);
      if (countyOutline) scene.groundPrimitives.remove(countyOutline);
      for (const prim of selection) scene.groundPrimitives.remove(prim);
      scene.primitives.remove(pins);
      requestRender();
    },
  };
}
