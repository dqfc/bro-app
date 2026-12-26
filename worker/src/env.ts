import type { Hub } from "./hub";

export interface Env {
  HUB: DurableObjectNamespace<Hub>;
  ASSETS: Fetcher;

  E2_LIMIT_GB?: string;
  OWNER_SETUP_CODE?: string;

  IMGFLY_API_KEY?: string;
  /** Only set by the tests. */
  IMAGE_HOST_ORIGIN?: string;
  E2_ENDPOINT?: string;
  E2_REGION?: string;
  E2_BUCKET?: string;
  E2_ACCESS_KEY_ID?: string;
  E2_SECRET_ACCESS_KEY?: string;

  // Either Cloudflare TURN...
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  // ...or Metered.
  METERED_DOMAIN?: string;
  METERED_API_KEY?: string;

  /** Finding GIFs. */
  KLIPY_API_KEY?: string;

  // Email, for password resets
  SMTP_SERVER?: string;
  SMTP_EMAIL?: string;
  SMTP_PASSWORD?: string;

  // Optional push notifications
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
}
