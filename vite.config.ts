import { defineConfig } from 'vitest/config';
export default defineConfig({
  root: 'web',
  base: './',
  build: { outDir: '../dist-web', emptyOutDir: true },
  test: { root: '.', include: ['test/**/*.test.ts'] },
});
