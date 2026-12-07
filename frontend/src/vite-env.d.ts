/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** City basemap under the local style (map/cityBasemap.ts): `openfreemap` (default) or `off`. */
  readonly VITE_BASEMAP?: 'off' | 'openfreemap';
  /**
   * Public address of the backend (photo check, photo/api.ts). Dev default `http://localhost:8000`;
   * unset in a production build: the photo panel offers only the manual estimate, no requests.
   */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '*.geojson' {
  const value: unknown;
  export default value;
}
