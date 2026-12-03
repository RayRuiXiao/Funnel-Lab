/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Origin of the hosted API (Pages build only). Empty in development. */
  readonly VITE_API_URL?: string;
}
