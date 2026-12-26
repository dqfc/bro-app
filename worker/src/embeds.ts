import { MAX_EMBEDS, type BotCommand, type Embed } from "../../shared/protocol";
import { HttpError } from "./util";

type Loose = Record<string, unknown>;

const isObject = (v: unknown): v is Loose => !!v && typeof v === "object" && !Array.isArray(v);

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** Only plain web links are ever stored, so nothing can smuggle in a script. */
export function webLink(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function webImage(value: unknown): string | null {
  const url = webLink(value);
  return url?.startsWith("https:") ? url : null;
}

/** Accepts our own shape, plus Discord's color numbers, image and footer objects. */
export function parseEmbeds(value: unknown): Embed[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, "embeds must be a list");
  if (value.length > MAX_EMBEDS) throw new HttpError(400, `Up to ${MAX_EMBEDS} embeds per message`);
  return value.map((raw: unknown) => {
    if (!isObject(raw)) throw new HttpError(400, "Each embed must be an object");
    const embed: Embed = {};
    const title = text(raw.title, 200);
    const description = text(raw.description, 4000);
    const url = webLink(raw.url);
    const image = webImage(raw.imageUrl ?? (isObject(raw.image) ? raw.image.url : undefined));
    const footer = text(isObject(raw.footer) ? raw.footer.text : raw.footer, 200);
    if (title) embed.title = title;
    if (description) embed.description = description;
    if (url) embed.url = url;
    if (image) embed.imageUrl = image;
    if (footer) embed.footer = footer;
    if (typeof raw.color === "string" && /^#[0-9a-f]{6}$/i.test(raw.color)) embed.color = raw.color;
    if (typeof raw.color === "number" && Number.isInteger(raw.color) && raw.color >= 0 && raw.color <= 0xffffff) {
      embed.color = `#${raw.color.toString(16).padStart(6, "0")}`;
    }
    if (Array.isArray(raw.fields)) {
      const fields = raw.fields.slice(0, 25).flatMap((f: unknown) => {
        const name = isObject(f) ? text(f.name, 200) : undefined;
        const val = isObject(f) ? text(f.value, 1000) : undefined;
        return name && val ? [{ name, value: val, inline: !!(f as Loose).inline }] : [];
      });
      if (fields.length) embed.fields = fields;
    }
    if (!embed.title && !embed.description && !embed.imageUrl && !embed.fields) {
      throw new HttpError(400, "An embed needs a title, description, image or fields");
    }
    return embed;
  });
}

export function parseCommands(value: unknown): BotCommand[] {
  if (!Array.isArray(value)) throw new HttpError(400, "commands must be a list");
  if (value.length > 50) throw new HttpError(400, "Up to 50 commands per bot");
  const seen = new Set<string>();
  return value.map((raw: unknown) => {
    const name = isObject(raw) && typeof raw.name === "string" ? raw.name.toLowerCase() : "";
    if (!/^[a-z0-9_-]{1,32}$/.test(name)) {
      throw new HttpError(400, "Command names are 1 to 32 letters, numbers, dashes or underscores");
    }
    if (seen.has(name)) throw new HttpError(400, `/${name} is listed twice`);
    seen.add(name);
    const c = raw as Loose;
    return { name, description: text(c.description, 100) ?? "", usage: text(c.usage, 100) ?? "" };
  });
}
