/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Comma-separated XYZ raster URL templates for the optional basemap (see map/style.ts). */
  readonly VITE_BASEMAP_TILES?: string;
  /** HTML attribution for that raster. */
  readonly VITE_BASEMAP_ATTRIBUTION?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '*.geojson' {
  const value: unknown;
  export default value;
}
