import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { coreVersion, CORE_VERSION } from '../src/core/index.ts';

describe('scaffold smoke test', () => {
  it('core barrel is importable and reports its version', () => {
    expect(coreVersion()).toBe(CORE_VERSION);
    expect(typeof CORE_VERSION).toBe('string');
  });

  it('strict TypeScript is on', () => {
    // Read tsconfig (strip comments) and assert strictness flags are enabled.
    const raw = readFileSync('tsconfig.json', 'utf8');
    const cfg = JSON.parse(raw.replace(/\/\*[\s\S]*?\*\//g, ''));
    expect(cfg.compilerOptions.strict).toBe(true);
    expect(cfg.compilerOptions.noUncheckedIndexedAccess).toBe(true);
  });
});