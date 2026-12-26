/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set for desktop and mobile builds, which don't share the site's address. */
  readonly VITE_API_BASE?: string;
  /** "1" when the Android build includes Firebase. */
  readonly VITE_FCM?: string;
}
