import type { Env } from "./env";
import { b64url, unb64url } from "./util";

export interface PushPayload {
  title: string;
  body: string;
  channelId: string;
  /** Notifications with the same tag replace each other. */
  tag: string;
  messageId?: number;
  /** Whether replying from the notification should quote the message, which is only useful in a busy channel. */
  quote?: boolean;
  call?: boolean;
}

export interface WebSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

const enc = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const key = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource },
    key,
    bytes * 8,
  );
  return new Uint8Array(bits);
}

/** Encrypts a payload for one browser (RFC 8291, aes128gcm). */
export async function encryptWebPush(sub: WebSubscription, plaintext: string): Promise<Uint8Array<ArrayBuffer>> {
  const clientPub = unb64url(sub.keys.p256dh);
  const auth = unb64url(sub.keys.auth);
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const pair = (await crypto.subtle.generateKey(curve, true, ["deriveBits"])) as CryptoKeyPair;
  const serverPub = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const clientKey = await crypto.subtle.importKey("raw", clientPub, curve, false, []);
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: clientKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      pair.privateKey,
      256,
    ),
  );
  const ikm = await hkdf(auth, shared, concat(enc.encode("WebPush: info\0"), clientPub, serverPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(enc.encode(plaintext), new Uint8Array([2]))),
  );
  // Header: salt, record size (4096), key length, server public key.
  return concat(salt, new Uint8Array([0, 0, 16, 0, serverPub.length]), serverPub, cipher);
}

async function signJwt(header: object, claims: object, key: CryptoKey, alg: AlgorithmIdentifier | object) {
  const body = `${b64url(enc.encode(JSON.stringify(header)))}.${b64url(enc.encode(JSON.stringify(claims)))}`;
  const sig = await crypto.subtle.sign(alg as SubtleCryptoSignAlgorithm, key, enc.encode(body));
  return `${body}.${b64url(sig)}`;
}

export async function vapidAuthHeader(pub: string, priv: string, endpoint: string, contact: string): Promise<string> {
  const raw = unb64url(pub);
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x: b64url(raw.slice(1, 33)), y: b64url(raw.slice(33, 65)), d: priv },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const jwt = await signJwt(
    { typ: "JWT", alg: "ES256" },
    { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact },
    key,
    { name: "ECDSA", hash: "SHA-256" },
  );
  return `vapid t=${jwt}, k=${pub}`;
}

/** Returns false when the subscription is dead and should be removed. */
export async function sendWebPush(env: Env, sub: WebSubscription, payload: PushPayload, contact: string) {
  const body = await encryptWebPush(sub, JSON.stringify(payload));
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      authorization: await vapidAuthHeader(
        env.VAPID_PUBLIC_KEY!.trim(),
        env.VAPID_PRIVATE_KEY!.trim(),
        sub.endpoint,
        contact,
      ),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "86400",
      urgency: "high",
    },
    body,
  });
  await res.body?.cancel();
  if (!res.ok) console.warn("web push failed", res.status);
  return res.status !== 404 && res.status !== 410;
}

let googleToken: { value: string; expires: number } | null = null;

async function getGoogleToken(account: { client_email: string; private_key: string }): Promise<string> {
  if (googleToken && googleToken.expires > Date.now() + 60_000) return googleToken.value;
  const der = atob(account.private_key.replace(/-----[^-]+-----|\s/g, ""));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(der, (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const now = Math.floor(Date.now() / 1000);
  const assertion = await signJwt(
    { typ: "JWT", alg: "RS256" },
    {
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    },
    key,
    { name: "RSASSA-PKCS1-v1_5" },
  );
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw new Error(`Google token request failed: ${res.status}`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  googleToken = { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
  return googleToken.value;
}

/** The app shows these itself, so it can tell when it already has. Before 0.3.1 it left that to Android. */
export async function sendFcm(env: Env, deviceToken: string, payload: PushPayload, showsItself: boolean): Promise<boolean> {
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON!) as {
    project_id: string;
    client_email: string;
    private_key: string;
  };
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
    method: "POST",
    headers: { authorization: `Bearer ${await getGoogleToken(account)}`, "content-type": "application/json" },
    body: JSON.stringify({
      message: {
        token: deviceToken,
        ...(showsItself
          ? {
              data: {
                title: payload.title,
                body: payload.body,
                channelId: payload.channelId,
                messageId: String(payload.messageId ?? ""),
                quote: payload.quote ? "1" : "",
                call: payload.call ? "1" : "",
              },
              // A call isn't worth ringing for once it's over.
              android: { priority: "HIGH", ttl: payload.call ? "45s" : "86400s" },
            }
          : {
              notification: { title: payload.title, body: payload.body },
              data: { channelId: payload.channelId },
              android: { priority: "HIGH", notification: { tag: payload.tag } },
            }),
      },
    }),
  });
  if (!res.ok) console.warn("fcm failed", res.status, (await res.text()).slice(0, 300));
  else await res.body?.cancel();
  return res.status !== 404;
}
