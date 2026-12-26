/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set for desktop builds, which don't share the site's address. */
  readonly VITE_API_BASE?: string;
}
