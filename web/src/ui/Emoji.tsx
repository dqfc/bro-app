import { mediaUrl } from "../media";
import { findEmoji, useStore } from "../store";

/** An ordinary emoji, or a server's own one written as :name:. */
export function EmojiView({ emoji }: { emoji: string }) {
  const name = /^:(\w+):$/.exec(emoji)?.[1];
  const custom = useStore((s) => (name ? findEmoji(name, s) : undefined));
  if (!custom) return <>{emoji}</>;
  return <img className="custom-emoji" src={mediaUrl(custom.url)} alt={emoji} title={emoji} draggable={false} />;
}
