import { connect } from "cloudflare:sockets";
import type { Env } from "./env";

export const hasEmail = (env: Env) => !!(env.SMTP_SERVER && env.SMTP_EMAIL && env.SMTP_PASSWORD);

/** Accepts "smtp.example.com" or "smtp.example.com:587". Defaults to 465. */
export function parseServer(value: string): { hostname: string; port: number; tls: "on" | "starttls" | "off" } {
  const [, hostname = "", port] = /^(?:[a-z]+:\/\/)?([^:/]+)(?::(\d+))?\/*$/i.exec(value.trim()) ?? [];
  if (!hostname) throw new Error("SMTP_SERVER should look like smtp.example.com or smtp.example.com:587");
  // Unencrypted is only for the fake mail server the tests run.
  if (hostname === "127.0.0.1") return { hostname, port: Number(port), tls: "off" };
  return { hostname, port: Number(port) || 465, tls: port === undefined || port === "465" ? "on" : "starttls" };
}

const enc = new TextEncoder();
const base64 = (text: string) => {
  let s = "";
  for (const b of enc.encode(text)) s += String.fromCharCode(b);
  return btoa(s);
};
const wrap = (b64: string) => b64.replace(/.{76}/g, "$&\r\n");

export function buildMessage(from: string, to: string, subject: string, text: string, html: string): string {
  const boundary = `bro-${crypto.randomUUID()}`;
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(base64(body))}\r\n`;
  return [
    `From: Bro app <${from}>`,
    `To: <${to}>`,
    `Subject: =?utf-8?B?${base64(subject)}?=`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split("@")[1] ?? "bro.app"}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    part("text/plain", text) + part("text/html", html) + `--${boundary}--`,
  ].join("\r\n");
}

class Connection {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private decoder = new TextDecoder();
  private buffer = "";

  constructor(private socket: Socket) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }

  /** Reads one reply, which may span several "250-" lines. */
  async reply(expected: number): Promise<string> {
    for (;;) {
      const end = /^(\d{3})(?: .*)?\r\n/m.exec(this.buffer);
      if (end) {
        const text = this.buffer.slice(0, end.index + end[0].length);
        this.buffer = this.buffer.slice(text.length);
        if (Number(end[1]) !== expected) throw new Error(`Mail server said: ${text.trim().slice(0, 200)}`);
        return text;
      }
      const { value, done } = await this.reader.read();
      if (done) throw new Error("The mail server hung up");
      this.buffer += this.decoder.decode(value, { stream: true });
    }
  }

  async command(line: string, expected: number): Promise<string> {
    await this.writer.write(enc.encode(`${line}\r\n`));
    return this.reply(expected);
  }

  upgrade(): Connection {
    this.reader.releaseLock();
    this.writer.releaseLock();
    return new Connection(this.socket.startTls());
  }

  close() {
    return this.socket.close();
  }
}

export async function sendEmail(env: Env, to: string, subject: string, text: string, html: string): Promise<void> {
  if (!/^[^\s<>@,;:"\\]+@[^\s<>@,;:"\\]+$/.test(to)) throw new Error("Invalid recipient");
  const { hostname, port, tls } = parseServer(env.SMTP_SERVER!);
  const from = env.SMTP_EMAIL!.trim();
  let smtp = new Connection(connect({ hostname, port }, { secureTransport: tls, allowHalfOpen: false }));
  const run = async () => {
    await smtp.reply(220);
    await smtp.command("EHLO bro.app", 250);
    if (tls === "starttls") {
      await smtp.command("STARTTLS", 220);
      smtp = smtp.upgrade();
      await smtp.command("EHLO bro.app", 250);
    }
    await smtp.command("AUTH LOGIN", 334);
    await smtp.command(base64(from), 334);
    // Google shows app passwords with spaces in them, which it won't accept back.
    const password = hostname === "smtp.gmail.com" ? env.SMTP_PASSWORD!.replace(/\s/g, "") : env.SMTP_PASSWORD!;
    await smtp.command(base64(password), 235);
    await smtp.command(`MAIL FROM:<${from}>`, 250);
    await smtp.command(`RCPT TO:<${to}>`, 250);
    await smtp.command("DATA", 354);
    const message = buildMessage(from, to, subject, text, html);
    await smtp.command(`${message.replace(/^\./gm, "..")}\r\n.`, 250);
    await smtp.command("QUIT", 221).catch(() => {});
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Error("The mail server took too long")), 20_000);
  });
  try {
    await Promise.race([run(), timeout]);
  } finally {
    clearTimeout(timer);
    void smtp.close().catch(() => {});
  }
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** A short email with one button. */
export async function sendLinkEmail(
  env: Env,
  to: string,
  m: { subject: string; intro: string; button: string; link: string; outro: string },
) {
  await sendEmail(
    env,
    to,
    m.subject,
    `${m.intro}\n\n${m.link}\n\n${m.outro}\n`,
    `<div style="font:16px/1.5 system-ui,sans-serif;max-width:480px;margin:0 auto;padding:24px;color:#1b1c1f">
<p style="font-weight:700;font-size:20px;margin:0 0 16px">Bro app</p>
<p>${escape(m.intro)}</p>
<p style="margin:24px 0"><a href="${escape(m.link)}" style="background:#25d366;color:#07210f;font-weight:600;text-decoration:none;padding:12px 20px;border-radius:10px;display:inline-block">${escape(m.button)}</a></p>
<p style="color:#666a73;font-size:14px">${escape(m.outro)}</p></div>`,
  );
}
