/** Emoji and the words that find them. */
export const EMOJI: Record<string, [emoji: string, words: string][]> = {
  Faces: [
    ["😀", "grin happy"], ["😄", "smile happy"], ["😁", "beam grin"], ["😂", "joy laugh cry lol"], ["🤣", "rofl laugh lol"],
    ["😅", "sweat phew nervous"], ["😊", "blush smile"], ["🙂", "slight smile"], ["🙃", "upside down"], ["😉", "wink"],
    ["😍", "heart eyes love"], ["😘", "kiss"], ["😋", "yum tasty"], ["😜", "wink tongue silly"], ["🤪", "zany crazy"],
    ["🤨", "eyebrow suspicious"], ["🧐", "monocle inspect"], ["🤓", "nerd"], ["😎", "cool sunglasses"], ["🥳", "party celebrate"],
    ["😏", "smirk"], ["😒", "unamused"], ["🙄", "eye roll"], ["😬", "grimace awkward"], ["😌", "relieved"],
    ["😔", "sad pensive"], ["😴", "sleep tired"], ["🤤", "drool"], ["🤢", "sick nausea"], ["🤮", "vomit"],
    ["🤯", "mind blown"], ["🥶", "cold freezing"], ["🥵", "hot"], ["😱", "scream shock"], ["😳", "flushed embarrassed"],
    ["🥺", "pleading please"], ["😢", "cry sad"], ["😭", "sob cry"], ["😤", "huff annoyed"], ["😡", "angry mad"],
    ["🤬", "swear angry"], ["💀", "skull dead"], ["🤡", "clown"], ["👻", "ghost"], ["🤖", "robot bot"],
    ["🤔", "think hmm"], ["🫡", "salute"], ["🤫", "shush quiet"], ["🫠", "melt"], ["🫣", "peek"],
  ],
  People: [
    ["👍", "thumbs up yes good"], ["👎", "thumbs down no bad"], ["👌", "ok"], ["✌️", "peace"], ["🤞", "fingers crossed luck"],
    ["🤝", "handshake deal"], ["👏", "clap"], ["🙌", "raise hands praise"], ["🙏", "pray thanks please"], ["💪", "muscle strong"],
    ["👋", "wave hi bye"], ["🤙", "call me shaka"], ["👀", "eyes look"], ["🫶", "heart hands"], ["✊", "fist"],
    ["👊", "fist bump punch"], ["🤷", "shrug"], ["🤦", "facepalm"], ["💃", "dance"], ["🕺", "dance"],
  ],
  Hearts: [
    ["❤️", "heart love red"], ["🧡", "orange heart"], ["💛", "yellow heart"], ["💚", "green heart"], ["💙", "blue heart"],
    ["💜", "purple heart"], ["🖤", "black heart"], ["🤍", "white heart"], ["💔", "broken heart"], ["💯", "hundred perfect"],
    ["🔥", "fire lit hot"], ["✨", "sparkles"], ["⭐", "star"], ["⚡", "lightning zap"], ["💥", "boom explosion"], ["💩", "poop"],
  ],
  Things: [
    ["🎉", "tada party celebrate"], ["🎂", "cake birthday"], ["🎁", "gift present"], ["🏆", "trophy win"], ["🎮", "game controller"],
    ["🎲", "dice game"], ["🎧", "headphones music"], ["🎵", "music note"], ["🎸", "guitar"], ["🎬", "movie film"],
    ["📸", "camera photo"], ["💻", "laptop computer"], ["📱", "phone"], ["🔧", "wrench fix"], ["🐛", "bug"],
    ["🚀", "rocket ship launch"], ["🚗", "car"], ["✈️", "plane travel"], ["💰", "money"], ["📌", "pin"],
    ["📅", "calendar date"], ["⏰", "alarm clock time"], ["🔒", "lock"], ["💡", "idea bulb"], ["✅", "check done yes"],
    ["❌", "cross no wrong"], ["⚠️", "warning"], ["❓", "question"], ["❗", "exclamation"], ["➕", "plus add"],
  ],
  "Food and nature": [
    ["🍕", "pizza"], ["🍔", "burger"], ["🍟", "fries"], ["🌮", "taco"], ["🍜", "noodles ramen"],
    ["🍣", "sushi"], ["🍿", "popcorn"], ["🍪", "cookie"], ["🍩", "donut"], ["🍎", "apple"],
    ["🍌", "banana"], ["🥑", "avocado"], ["☕", "coffee"], ["🍺", "beer"], ["🍻", "cheers beers"],
    ["🐶", "dog"], ["🐱", "cat"], ["🐸", "frog"], ["🐐", "goat"], ["🦆", "duck"],
    ["🐢", "turtle slow"], ["🦀", "crab"], ["🌈", "rainbow"], ["☀️", "sun"], ["🌙", "moon night"],
    ["🌊", "wave ocean"], ["❄️", "snow cold"], ["🌵", "cactus"], ["🌹", "rose"], ["🌍", "earth world"],
  ],
};

export const QUICK = ["👍", "❤️", "😂", "🔥"];

export function searchEmoji(query: string, limit = 40): string[] {
  const q = query.toLowerCase().trim();
  const all = Object.values(EMOJI).flat();
  const starts = all.filter(([, w]) => w.split(" ").some((x) => x.startsWith(q)));
  const has = all.filter((e) => !starts.includes(e) && e[1].includes(q));
  return [...starts, ...has].slice(0, limit).map(([e]) => e);
}
