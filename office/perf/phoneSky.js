/**
 * Phones: the glow around the Earth (Cesium's sky atmosphere) is the costliest
 * thing on screen for a weak graphics chip when the camera is high. Measured
 * on a Snapdragon 680 while the camera moves: 24 frames a second over the
 * whole globe with it, 63 without; 38 against 62 at 300 km. Close to the
 * ground, where it is the blue sky, it costs little (57 against 62).
 *
 * So on a touch-only device the glow is drawn only below 100 km. gev's own
 * switch for it (`show`) is left alone: Visual settings and share links read
 * what the person chose, and higher up the Earth simply sits against space.
 */
const DRAW_BELOW_M = 100_000;

const touchOnly = () =>
  Boolean(globalThis.matchMedia?.('(pointer: coarse)').matches) &&
  !globalThis.matchMedia?.('(any-pointer: fine)').matches;

/** Wrap the scene's sky atmosphere so phones skip it above DRAW_BELOW_M. */
export function phoneSky(scene) {
  const sky = scene?.skyAtmosphere;
  if (!touchOnly() || typeof sky?.update !== 'function' || sky.officePhoneSky) return;
  const update = sky.update;
  sky.officePhoneSky = true;
  // Cesium draws nothing when update() returns no command.
  sky.update = function officeSkyUpdate(frameState, globe) {
    const height = (frameState?.camera ?? scene.camera)?.positionCartographic?.height;
    return height > DRAW_BELOW_M ? undefined : update.call(this, frameState, globe);
  };
}
