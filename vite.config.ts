import { defineConfig } from 'vitest/config';
export default defineConfig({
  root: 'web',
  base: './',
  build: { outDir: '../dist-web', emptyOutDir: true },
  // Tests with many random programs take a few seconds, and several times that on a shared machine.
  test: { root: '.', include: ['test/**/*.test.ts'], testTimeout: 60_000 },
});
