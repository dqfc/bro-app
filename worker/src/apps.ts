import {
  APP_EVENTS,
  MAX_REDIRECTS,
  SCOPES,
  type AppEvent,
  type BotCommand,
  type ButtonStyle,
  type CommandOption,
  type MessageComponent,
  type ModalField,
  type OptionType,
  type Scope,
} from "../../shared/protocol";
import { text, webLink } from "./embeds";
import { b64url, HttpError, sha256, unb64url } from "./util";

/** Everything about applications that doesn't need the database. */

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (message: string) => new HttpError(400, message);

function words(value: unknown, label: string, max: number, min = 1): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < min) throw bad(`${label} is missing`);
  if (text.length > max) throw bad(`${label} can be up to ${max} characters`);
  return text;
}

// --------------------------------------------------------------------- oauth2

/** Errors the way OAuth2 libraries expect them. */
export class OAuthError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export function parseScopes(value: unknown): Scope[] {
  const names = Array.isArray(value) ? value.map(String) : typeof value === "string" ? value.split(/[\s+]+/).filter(Boolean) : [];
  for (const name of names) if (!Object.hasOwn(SCOPES, name)) throw bad(`There's no scope called "${name.slice(0, 40)}"`);
  // Kept in one order, so the same scopes always look the same.
  return (Object.keys(SCOPES) as Scope[]).filter((s) => names.includes(s));
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const isLoopback = (url: URL) => url.protocol === "http:" && LOOPBACK.has(url.hostname);

/**
 * Websites, programs on the same computer, and phone apps with a scheme such as
 * com.example.app. Anything else, like javascript:, could run as this website.
 */
export function parseRedirects(value: unknown): string[] {
  if (!Array.isArray(value)) throw bad("redirects must be a list");
  if (value.length > MAX_REDIRECTS) throw bad(`Up to ${MAX_REDIRECTS} redirects`);
  const list = value.map((raw) => {
    const text = words(raw, "Redirect", 1000);
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw bad(`${text} isn't a full address`);
    }
    if (url.protocol !== "https:" && !isLoopback(url) && !/^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol)) {
      throw bad("Redirects must start with https://, http://localhost, or your phone app's own scheme such as com.example.app:/");
    }
    if (text.includes("#")) throw bad("Redirects can't contain #");
    if (url.username || url.password) throw bad("Redirects can't contain a username or password");
    return text;
  });
  return [...new Set(list)];
}

/** An address of the app's own that we send requests to. */
export function parseEndpoint(value: unknown, label: string): string | null {
  if (value === null || value === "") return null;
  const link = webLink(value);
  if (!link || (!link.startsWith("https:") && !isLoopback(new URL(link)))) throw bad(`${label} must start with https://`);
  return link;
}

export function parseLink(value: unknown, label: string): string | null {
  if (value === null || value === "") return null;
  const link = webLink(value);
  if (!link?.startsWith("https:")) throw bad(`${label} must start with https://`);
  return link;
}

export function parseTags(value: unknown): string[] {
  if (!Array.isArray(value)) throw bad("tags must be a list");
  const tags = [...new Set(value.map((t) => words(t, "Tag", 20)))];
  if (tags.length > 5) throw bad("Up to 5 tags");
  return tags;
}

export function parseEvents(value: unknown): AppEvent[] {
  if (!Array.isArray(value)) throw bad("events must be a list");
  return (Object.keys(APP_EVENTS) as AppEvent[]).filter((e) => value.includes(e));
}

export function addParams(address: string, params: Record<string, string | undefined>): string {
  const url = new URL(address);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.href;
}

/** PKCE: whether the secret someone brings matches what the sign-in started with. */
export async function provesChallenge(verifier: string, challenge: string): Promise<boolean> {
  return /^[\w.~-]{43,128}$/.test(verifier) && (await sha256(verifier)) === challenge;
}

// --------------------------------------------------------------------- signing

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function newKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    publicKey: hex((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    privateKey: b64url((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer),
  };
}

/** Sends something signed, with the same headers Discord uses so its libraries can check them. */
export async function postSigned(address: string, privateKey: string, data: unknown, spoil = false): Promise<Response> {
  const body = JSON.stringify(data);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey("pkcs8", unb64url(privateKey), "Ed25519", false, ["sign"]);
  // A spoiled signature is for something else, to see if the app notices.
  const signed = new TextEncoder().encode(spoil ? `${timestamp}x${body}` : timestamp + body);
  return fetch(address, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "BroApp-Interactions/1.0",
      "x-signature-ed25519": hex(await crypto.subtle.sign("Ed25519", key, signed)),
      "x-signature-timestamp": timestamp,
    },
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
}

/** Makes sure an address answers, and turns away requests that aren't from us. */
export async function checkEndpoint(address: string, privateKey: string, ping: object) {
  const ask = (spoil: boolean) =>
    postSigned(address, privateKey, ping, spoil).catch(() => {
      throw bad("That address didn't answer");
    });
  const [good, spoiled] = await Promise.all([ask(false), ask(true)]);
  await spoiled.body?.cancel();
  if (!good.ok) throw bad(`That address answered a ping with status ${good.status} instead of 200`);
  const said: unknown = await good.json().catch(() => null);
  if (!isObject(said) || said.type !== "pong") throw bad('That address has to answer a ping with {"type": "pong"}');
  if (spoiled.status !== 401) throw bad("That address has to check signatures, and answer 401 when one is wrong");
}

// -------------------------------------------------------------------- commands

const OPTION_TYPES: OptionType[] = ["string", "integer", "number", "boolean", "user", "channel"];

export function parseOptions(value: unknown): CommandOption[] {
  if (!Array.isArray(value)) throw bad("options must be a list");
  if (value.length > 25) throw bad("Up to 25 options per command");
  const seen = new Set<string>();
  let optional = false;
  return value.map((raw: unknown) => {
    if (!isObject(raw)) throw bad("Each option must be an object");
    const name = words(raw.name, "Option name", 32).toLowerCase();
    if (!/^[a-z0-9_-]+$/.test(name)) throw bad("Option names can have letters, numbers, dashes and underscores");
    if (seen.has(name)) throw bad(`The option ${name} is listed twice`);
    seen.add(name);
    const type = (raw.type ?? "string") as OptionType;
    if (!OPTION_TYPES.includes(type)) throw bad(`Option types are ${OPTION_TYPES.join(", ")}`);
    const required = raw.required === true;
    if (required && optional) throw bad("Required options have to come first");
    optional ||= !required;
    const option: CommandOption = { name, description: typeof raw.description === "string" ? raw.description.trim().slice(0, 100) : "", type, required };
    if (raw.choices !== undefined) {
      if (!["string", "integer", "number"].includes(type)) throw bad("Only text and number options can have choices");
      if (!Array.isArray(raw.choices) || raw.choices.length > 25) throw bad("Up to 25 choices per option");
      option.choices = raw.choices.map((c: unknown) => {
        if (!isObject(c)) throw bad("Each choice needs a name and value");
        const v = c.value;
        const fits = type === "string" ? typeof v === "string" && v.length <= 100 : typeof v === "number" && Number.isFinite(v) && (type === "number" || Number.isInteger(v));
        if (!fits) throw bad(`A choice for ${name} has the wrong kind of value`);
        return { name: words(c.name, "Choice name", 100), value: v as string | number };
      });
    }
    return option;
  });
}

export function parseCommands(value: unknown): BotCommand[] {
  if (!Array.isArray(value)) throw new HttpError(400, "commands must be a list");
  if (value.length > 50) throw new HttpError(400, "Up to 50 commands per bot");
  const seen = new Set<string>();
  return value.map((raw: unknown) => {
    const c = isObject(raw) ? raw : {};
    if (c.type === "user" || c.type === "message") {
      // These are picked from a menu, so their names can look nicer.
      const name = text(c.name, 32);
      if (!name) throw new HttpError(400, "Each command needs a name");
      if (seen.has(`${c.type} ${name}`)) throw new HttpError(400, `${name} is listed twice`);
      seen.add(`${c.type} ${name}`);
      return { name, description: text(c.description, 100) ?? "", usage: "", type: c.type, options: [] };
    }
    const name = typeof c.name === "string" ? c.name.toLowerCase() : "";
    if (!/^[a-z0-9_-]{1,32}$/.test(name)) {
      throw new HttpError(400, "Command names are 1 to 32 letters, numbers, dashes or underscores");
    }
    if (seen.has(name)) throw new HttpError(400, `/${name} is listed twice`);
    seen.add(name);
    const command = { name, description: text(c.description, 100) ?? "", usage: text(c.usage, 100) ?? "" };
    if (c.options === undefined) return command;
    const options = parseOptions(c.options);
    return { ...command, usage: usageOf(options), options };
  });
}

/** What's shown after a command's name, such as "<sides> [times]". */
export const usageOf = (options: CommandOption[]) => options.map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`)).join(" ");

const unquote = (s: string) => /^"([\s\S]*)"$/.exec(s)?.[1] ?? s;

/**
 * Reads what someone typed after a command. Options can be named, as in
 * "sides:20 times:2", or just in order, as in "20 2". The last one takes the rest.
 */
export function readOptions(
  command: BotCommand,
  typed: string,
  find: { user: (name: string) => string | null; channel: (name: string) => string | null },
): Record<string, string | number | boolean> {
  const options = command.options ?? [];
  const raw = new Map<string, string>();
  const names = options.map((o) => o.name).join("|");
  // Named ones start at "name:", and go on until the next name. Names inside quotes don't count.
  const marks = names
    ? [...typed.matchAll(new RegExp(`"[^"]*"|(?<=^|\\s)(${names}):`, "gi"))].filter((m) => m[1]).map((m) => ({ name: m[1]!.toLowerCase(), at: m.index, from: m.index + m[0].length }))
    : [];
  marks.forEach((m, i) => raw.set(m.name, unquote(typed.slice(m.from, marks[i + 1]?.at).trim())));
  const rest = typed.slice(0, marks[0]?.at).trim();
  const left = options.filter((o) => !raw.has(o.name));
  if (rest && !left.length) throw bad(`/${command.name} doesn't take "${rest.slice(0, 50)}"`);
  let text = rest;
  left.forEach((o, i) => {
    if (!text) return;
    const part = i === left.length - 1 ? text : /^("[^"]*"|\S+)/.exec(text)![0];
    raw.set(o.name, unquote(part));
    text = text.slice(part.length).trim();
  });

  const out: Record<string, string | number | boolean> = {};
  for (const o of options) {
    const said = raw.get(o.name);
    if (!said) {
      if (o.required) throw bad(`${o.name} is missing. Use /${command.name} ${command.usage}`);
      continue;
    }
    out[o.name] = readOption(o, said, find);
  }
  return out;
}

function readOption(o: CommandOption, said: string, find: Parameters<typeof readOptions>[2]): string | number | boolean {
  if (o.choices?.length) {
    const lower = said.toLowerCase();
    const choice = o.choices.find((c) => c.name.toLowerCase() === lower || String(c.value).toLowerCase() === lower);
    if (!choice) throw bad(`${o.name} has to be one of: ${o.choices.map((c) => c.name).join(", ")}`.slice(0, 300));
    return choice.value;
  }
  switch (o.type) {
    case "integer":
    case "number": {
      const n = Number(said);
      if (!Number.isFinite(n) || (o.type === "integer" && !Number.isSafeInteger(n))) throw bad(`${o.name} has to be a ${o.type === "integer" ? "whole " : ""}number`);
      return n;
    }
    case "boolean":
      if (/^(true|yes|on)$/i.test(said)) return true;
      if (/^(false|no|off)$/i.test(said)) return false;
      throw bad(`${o.name} has to be yes or no`);
    case "user": {
      const id = find.user(said.replace(/^@/, "").toLowerCase());
      if (!id) throw bad(`${o.name} has to be someone here, such as @sam`);
      return id;
    }
    case "channel": {
      const id = find.channel(said.replace(/^#/, "").toLowerCase());
      if (!id) throw bad(`${o.name} has to be a channel here, such as #general`);
      return id;
    }
    default:
      return said;
  }
}

// ------------------------------------------------------------------ components

const STYLES: ButtonStyle[] = ["primary", "secondary", "success", "danger"];

/** Rows of buttons and menus. Takes our own shape, or Discord's numbers and snake_case. */
export function parseComponents(value: unknown): MessageComponent[][] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw bad("components must be a list of rows");
  if (value.length > 5) throw bad("Up to 5 rows of components");
  const ids = new Set<string>();
  const customId = (raw: Loose) => {
    const id = words(raw.customId ?? raw.custom_id, "customId", 100);
    if (ids.has(id)) throw bad(`Two components have the customId "${id}"`);
    ids.add(id);
    return id;
  };
  return value
    .map((row: unknown) => {
      const items = Array.isArray(row) ? row : isObject(row) && Array.isArray(row.components) ? row.components : null;
      if (!items) throw bad("Each row must be a list of components");
      const parsed = items.map((raw: unknown): MessageComponent => {
        if (!isObject(raw)) throw bad("Each component must be an object");
        const disabled = raw.disabled === true && { disabled: true as const };
        if (raw.type === "button" || raw.type === 2) {
          const label = words(raw.label, "Button label", 80);
          if (raw.url !== undefined) {
            const url = webLink(raw.url);
            if (!url) throw bad("A button's url must be a web address");
            return { type: "button", label, style: "secondary", url, ...disabled };
          }
          const style = typeof raw.style === "number" ? STYLES[raw.style - 1] : ((raw.style ?? "secondary") as ButtonStyle);
          if (!style || !STYLES.includes(style)) throw bad(`Button styles are ${STYLES.join(", ")}`);
          return { type: "button", label, style, customId: customId(raw), ...disabled };
        }
        if (raw.type === "select" || raw.type === 3) {
          if (!Array.isArray(raw.options) || !raw.options.length || raw.options.length > 25) throw bad("A select needs 1 to 25 options");
          const options = raw.options.map((o: unknown) => {
            if (!isObject(o)) throw bad("Each select option needs a label and value");
            return {
              label: words(o.label, "Option label", 100),
              value: words(o.value, "Option value", 100),
              ...(typeof o.description === "string" && o.description.trim() && { description: o.description.trim().slice(0, 100) }),
            };
          });
          if (new Set(options.map((o) => o.value)).size !== options.length) throw bad("Each select option needs its own value");
          const min = Number(raw.min ?? raw.min_values ?? 1);
          const max = Number(raw.max ?? raw.max_values ?? 1);
          if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 1 || min > max || max > options.length) {
            throw bad("A select's min and max don't fit its options");
          }
          return {
            type: "select",
            customId: customId(raw),
            ...(typeof raw.placeholder === "string" && raw.placeholder.trim() && { placeholder: raw.placeholder.trim().slice(0, 150) }),
            min,
            max,
            options,
            ...disabled,
          };
        }
        throw bad("Components are buttons or selects");
      });
      if (parsed.length > 5) throw bad("Up to 5 buttons in a row");
      if (parsed.length > 1 && parsed.some((c) => c.type === "select")) throw bad("A select needs a row of its own");
      return parsed;
    })
    .filter((row) => row.length);
}

export function parseModal(value: unknown): { customId: string; title: string; fields: ModalField[] } {
  if (!isObject(value)) throw bad("A modal needs a customId, title and fields");
  if (!Array.isArray(value.fields) || !value.fields.length || value.fields.length > 5) throw bad("A modal needs 1 to 5 fields");
  const fields = value.fields.map((raw: unknown): ModalField => {
    if (!isObject(raw)) throw bad("Each field must be an object");
    const max = Number(raw.max ?? 4000);
    const min = Number(raw.min ?? 0);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 1 || max > 4000 || min > max) throw bad("A field's min and max don't make sense");
    return {
      customId: words(raw.customId ?? raw.custom_id, "customId", 100),
      label: words(raw.label, "Field label", 80),
      style: raw.style === "paragraph" ? "paragraph" : "short",
      ...(typeof raw.placeholder === "string" && raw.placeholder && { placeholder: raw.placeholder.slice(0, 100) }),
      ...(typeof raw.value === "string" && raw.value && { value: raw.value.slice(0, max) }),
      required: raw.required !== false,
      min,
      max,
    };
  });
  if (new Set(fields.map((f) => f.customId)).size !== fields.length) throw bad("Each field needs its own customId");
  return { customId: words(value.customId ?? value.custom_id, "customId", 100), title: words(value.title, "Title", 60), fields };
}

/** Checks the answers to a form against what it asked. */
export function readFields(fields: ModalField[], answers: unknown): Record<string, string> {
  const given = isObject(answers) ? answers : {};
  return Object.fromEntries(
    fields.map((f) => {
      const text = typeof given[f.customId] === "string" ? (given[f.customId] as string).trim() : "";
      if (!text && f.required) throw bad(`${f.label} is missing`);
      if (text && text.length < f.min) throw bad(`${f.label} needs at least ${f.min} characters`);
      if (text.length > f.max) throw bad(`${f.label} can be up to ${f.max} characters`);
      return [f.customId, text];
    }),
  );
}
