/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const dataDir = fileURLToPath(new URL('../data', import.meta.url));

/**
 * GeoJSON is plain JSON with another extension; Vite only parses `.json`.
 * `JSON.parse` of a string literal is faster to evaluate than an object literal.
 */
function geojson(): Plugin {
  return {
    name: 'aryknet-geojson',
    transform(code, id) {
      if (!id.endsWith('.geojson')) return null;
      JSON.parse(code); // fail the build on malformed data
      return { code: `export default JSON.parse(${JSON.stringify(code)});`, map: null };
    },
  };
}

export default defineConfig({
  plugins: [react(), geojson()],
  resolve: {
    alias: { '@data': dataDir },
  },
  server: {
    port: 5173,
    fs: { allow: ['..'] },
  },
  preview: { port: 4173 },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
