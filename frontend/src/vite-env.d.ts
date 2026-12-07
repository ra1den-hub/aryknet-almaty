/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** City basemap under the local style (map/cityBasemap.ts): `openfreemap` (default) or `off`. */
  readonly VITE_BASEMAP?: 'off' | 'openfreemap';
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '*.geojson' {
  const value: unknown;
  export default value;
}
