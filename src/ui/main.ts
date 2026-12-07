/**
 * GlacierMaze UI entry point.
 *
 * Step 12 wires input + HUD here (WASD move, Shift grip, Space vent,
 * E ping, R restart). For now it is a minimal placeholder that proves the
 * Vite build pipeline works end to end.
 */

import { coreVersion } from '../core/index.ts';

const app = document.querySelector<HTMLDivElement>('#app');
if (app) {
  app.innerHTML = `
    <main style="font-family: system-ui; color: #cfe8ff; background: #06121f; min-height: 100vh; display: grid; place-items: center;">
      <div style="text-align: center;">
        <h1>GlacierMaze</h1>
        <p>core ${coreVersion()} — simulation shell ready. The game arrives in later steps.</p>
      </div>
    </main>
  `;
}