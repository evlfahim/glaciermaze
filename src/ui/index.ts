/**
 * GlacierMaze UI shell — thin Canvas 2D renderer + input wiring.
 *
 * This folder is a pure subscriber to the core: it maps state -> draw calls
 * and key events -> Input structs. No simulation logic lives here.
 * (Step 11/12 will add render.ts and main.ts.)
 */

export {
  renderGame,
  computeCamera,
  type RenderContext,
  type RenderOptions,
  type Camera,
} from './render.ts';
export { moveIntent, facedWallIndex } from './main.ts';