import { createDecipheriv, createECDH, hkdfSync, verify, createPublicKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encryptWebPush, vapidAuthHeader } from "../src/push";

const b64 = (b: Buffer) => b.toString("base64url");

describe("web push", () => {
  it("encrypts so that only the browser's keys can read it", async () => {
    const browser = createECDH("prime256v1");
    browser.generateKeys();
    const auth = Buffer.from("0123456789abcdef");
    const body = Buffer.from(
      await encryptWebPush({ endpoint: "https://x", keys: { p256dh: b64(browser.getPublicKey()), auth: b64(auth) } }, "hello"),
    );
    // Decrypted independently with Node's crypto, following RFC 8291.
    const salt = body.subarray(0, 16);
    const serverPub = body.subarray(21, 21 + body[20]!);
    const cipher = body.subarray(21 + body[20]!);
    const info = Buffer.concat([Buffer.from("WebPush: info\0"), browser.getPublicKey(), serverPub]);
    const ikm = Buffer.from(hkdfSync("sha256", browser.computeSecret(serverPub), auth, info, 32));
    const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(cipher.subarray(-16));
    const plain = Buffer.concat([d.update(cipher.subarray(0, -16)), d.final()]);
    expect(plain.toString()).toBe("hello\x02");
  });

  it("signs a valid VAPID token", async () => {
    const k = createECDH("prime256v1");
    k.generateKeys();
    const pub = k.getPublicKey();
    const header = await vapidAuthHeader(b64(pub), b64(k.getPrivateKey()), "https://push.example/abc", "https://bro.example");
    const [h, c, sig] = /t=([^,]+)/.exec(header)![1]!.split(".");
    expect(JSON.parse(Buffer.from(c!, "base64url").toString()).aud).toBe("https://push.example");
    const key = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) },
      format: "jwk",
    });
    const ok = verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"));
    expect(ok).toBe(true);
  });
});
