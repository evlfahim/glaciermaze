/**
 * GlacierMaze UI shell — thin Canvas 2D renderer + input wiring.
 *
 * This folder is a pure subscriber to the core: it maps state -> draw calls
 * and key events -> Input structs. No simulation logic lives here.
 * (Step 11/12 will add render.ts and main.ts.)
 */

export const UI_VERSION = '0.1.0' as const;