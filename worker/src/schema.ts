/** Each entry runs once, in order. Add new entries; never edit old ones. */
export const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
      pw_hash TEXT NOT NULL, pw_salt TEXT NOT NULL,
      avatar_url TEXT, avatar_file TEXT, bio TEXT NOT NULL DEFAULT '', status_text TEXT NOT NULL DEFAULT '',
      is_app_owner INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0,
      is_bot INTEGER NOT NULL DEFAULT 0, email TEXT UNIQUE, bot_owner TEXT, commands TEXT, created_at INTEGER NOT NULL)`,
    `CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE INDEX sessions_user ON sessions(user_id)`,
    `CREATE TABLE servers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, icon_url TEXT, icon_file TEXT,
      owner_id TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE TABLE members (
      server_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL,
      PRIMARY KEY (server_id, user_id))`,
    `CREATE INDEX members_user ON members(user_id)`,
    `CREATE TABLE channels (
      id TEXT PRIMARY KEY, server_id TEXT, type TEXT NOT NULL, name TEXT NOT NULL, topic TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL DEFAULT 0, dm_key TEXT UNIQUE, last_message_id INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL)`,
    `CREATE INDEX channels_server ON channels(server_id)`,
    `CREATE TABLE dm_members (channel_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (channel_id, user_id))`,
    `CREATE INDEX dm_members_user ON dm_members(user_id)`,
    `CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id TEXT NOT NULL, author_id TEXT NOT NULL,
      content TEXT NOT NULL, reply_to INTEGER, mentions_everyone INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, edited_at INTEGER,
      embeds TEXT, webhook_name TEXT, webhook_avatar TEXT)`,
    `CREATE INDEX messages_channel ON messages(channel_id, id)`,
    `CREATE INDEX messages_pinned ON messages(channel_id) WHERE pinned = 1`,
    `CREATE VIRTUAL TABLE messages_fts USING fts5(content)`,
    `CREATE TABLE mentions (
      user_id TEXT NOT NULL, channel_id TEXT NOT NULL, message_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, channel_id, message_id)) WITHOUT ROWID`,
    `CREATE INDEX mentions_message ON mentions(message_id)`,
    `CREATE TABLE reactions (
      message_id INTEGER NOT NULL, emoji TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (message_id, emoji, user_id)) WITHOUT ROWID`,
    `CREATE TABLE reads (
      user_id TEXT NOT NULL, channel_id TEXT NOT NULL, last_read_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, channel_id)) WITHOUT ROWID`,
    // scope: pending (uploaded, not used yet), message, profile (avatars and server icons)
    `CREATE TABLE files (
      id TEXT PRIMARY KEY, uploader_id TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'pending', message_id INTEGER,
      name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, width INTEGER, height INTEGER,
      store TEXT NOT NULL, object_key TEXT, url TEXT, thumb_url TEXT,
      ready INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
    `CREATE INDEX files_message ON files(message_id)`,
    `CREATE TABLE trash (object_key TEXT PRIMARY KEY)`,
    `CREATE TABLE invites (
      code TEXT PRIMARY KEY, server_id TEXT NOT NULL, creator_id TEXT NOT NULL, created_at INTEGER NOT NULL,
      expires_at INTEGER, max_uses INTEGER, uses INTEGER NOT NULL DEFAULT 0)`,
    `CREATE INDEX invites_server ON invites(server_id)`,
    `CREATE TABLE webhooks (
      id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, server_id TEXT NOT NULL, creator_id TEXT NOT NULL,
      name TEXT NOT NULL, avatar_url TEXT, token TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE INDEX webhooks_channel ON webhooks(channel_id)`,
    `CREATE TABLE resets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    // An address only moves onto the account once its link has been opened.
    `CREATE TABLE email_checks (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE TABLE push_subs (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_hash TEXT NOT NULL, kind TEXT NOT NULL,
      data TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    `CREATE INDEX push_subs_user ON push_subs(user_id)`,
    `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  ],
  [
    // One row per pair. It's a request until the person it was sent to accepts.
    `CREATE TABLE friends (
      from_id TEXT NOT NULL, to_id TEXT NOT NULL, accepted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      PRIMARY KEY (from_id, to_id)) WITHOUT ROWID`,
    `CREATE INDEX friends_to ON friends(to_id)`,
  ],
  [
    // Set on messages the app posts itself, such as "join". The author is who it's about.
    `ALTER TABLE messages ADD COLUMN system TEXT`,
    // Who first wrote a forwarded message. The name is kept for people the reader can't see, and webhooks.
    `ALTER TABLE messages ADD COLUMN forward_author TEXT`,
    `ALTER TABLE messages ADD COLUMN forward_name TEXT`,
    // What someone calls a friend. Only they see it.
    `CREATE TABLE nicknames (
      user_id TEXT NOT NULL, friend_id TEXT NOT NULL, nickname TEXT NOT NULL,
      PRIMARY KEY (user_id, friend_id)) WITHOUT ROWID`,
    `ALTER TABLE users ADD COLUMN pronouns TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE users ADD COLUMN banner_url TEXT`,
    `ALTER TABLE users ADD COLUMN banner_file TEXT`,
    `CREATE TABLE emojis (
      id TEXT PRIMARY KEY, server_id TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, file_id TEXT NOT NULL,
      created_at INTEGER NOT NULL, UNIQUE (server_id, name))`,
  ],
  [
    // How many more times to try moving an image from e2 to the image host.
    `ALTER TABLE files ADD COLUMN host_tries INTEGER NOT NULL DEFAULT 0`,
  ],
  [
    // Images from before there was an image host move there too.
    `UPDATE files SET host_tries = 5 WHERE store = 'e2'
      AND type IN ('image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp')`,
  ],
  [
    // What someone has written about someone else, for themselves.
    `CREATE TABLE notes (
      user_id TEXT NOT NULL, about_id TEXT NOT NULL, note TEXT NOT NULL,
      PRIMARY KEY (user_id, about_id))`,
  ],
  [
    `CREATE TABLE favorite_gifs (
      user_id TEXT NOT NULL, url TEXT NOT NULL, preview_url TEXT, width INTEGER, height INTEGER, created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, url))`,
  ],
  [`ALTER TABLE favorite_gifs ADD COLUMN video_url TEXT`],
  [`ALTER TABLE channels ADD COLUMN icon_url TEXT`, `ALTER TABLE channels ADD COLUMN icon_file TEXT`],
  [
    // A group stays one however many people leave it.
    `ALTER TABLE channels ADD COLUMN is_group INTEGER NOT NULL DEFAULT 0`,
    `UPDATE channels SET is_group = 1 WHERE type = 'dm' AND (SELECT COUNT(*) FROM dm_members WHERE channel_id = channels.id) > 2`,
  ],
  // The notice about the call that's going on in a chat, so it can say how long it lasted.
  [`ALTER TABLE channels ADD COLUMN call_message INTEGER`],
  [
    // Who made a group. Nobody wrote that down before, so the first to say something is the best guess.
    `ALTER TABLE channels ADD COLUMN owner_id TEXT`,
    `UPDATE channels SET owner_id = COALESCE(
      (SELECT m.author_id FROM messages m JOIN dm_members d ON d.channel_id = m.channel_id AND d.user_id = m.author_id
        WHERE m.channel_id = channels.id ORDER BY m.id LIMIT 1),
      (SELECT user_id FROM dm_members WHERE channel_id = channels.id ORDER BY rowid LIMIT 1)
    ) WHERE is_group = 1`,
  ],
  // Cards about the links in a message, apart from any a bot put there itself.
  [`ALTER TABLE messages ADD COLUMN previews TEXT`],
  [
    // An application and its bot share an id, so bots from before there were applications keep everything they had.
    `CREATE TABLE apps (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      icon_url TEXT, icon_file TEXT, tags TEXT NOT NULL DEFAULT '[]', terms_url TEXT, privacy_url TEXT,
      secret_hash TEXT, public_client INTEGER NOT NULL DEFAULT 0, redirects TEXT NOT NULL DEFAULT '[]',
      code_grant INTEGER NOT NULL DEFAULT 0,
      intent_presence INTEGER NOT NULL DEFAULT 0, intent_members INTEGER NOT NULL DEFAULT 0, intent_content INTEGER NOT NULL DEFAULT 0,
      install_scopes TEXT NOT NULL DEFAULT '["bot"]', install_role TEXT NOT NULL DEFAULT 'member',
      public_key TEXT, private_key TEXT, interactions_url TEXT, events_url TEXT, events TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL)`,
    `CREATE INDEX apps_owner ON apps(owner_id)`,
    `CREATE TABLE app_team (app_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (app_id, user_id)) WITHOUT ROWID`,
    `CREATE INDEX app_team_user ON app_team(user_id)`,
    `ALTER TABLE users ADD COLUMN bot_public INTEGER NOT NULL DEFAULT 0`,
    // Bots that are already running see what they always have.
    `INSERT INTO apps (id, owner_id, name, intent_presence, intent_members, intent_content, created_at)
      SELECT id, bot_owner, display_name, 1, 1, 1, created_at FROM users WHERE is_bot = 1 AND disabled = 0 AND bot_owner IS NOT NULL`,
    `CREATE TABLE oauth_grants (
      app_id TEXT NOT NULL, user_id TEXT NOT NULL, scopes TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (app_id, user_id)) WITHOUT ROWID`,
    `CREATE INDEX oauth_grants_user ON oauth_grants(user_id)`,
    `CREATE TABLE oauth_codes (
      code_hash TEXT PRIMARY KEY, app_id TEXT NOT NULL, user_id TEXT NOT NULL, scopes TEXT NOT NULL, redirect_uri TEXT NOT NULL,
      challenge TEXT, server_id TEXT, channel_id TEXT, role TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
    `CREATE TABLE oauth_tokens (
      access_hash TEXT PRIMARY KEY, refresh_hash TEXT UNIQUE, app_id TEXT NOT NULL, user_id TEXT NOT NULL,
      scopes TEXT NOT NULL, expires_at INTEGER NOT NULL, refresh_expires_at INTEGER NOT NULL)`,
    `CREATE INDEX oauth_tokens_app ON oauth_tokens(app_id, user_id)`,
    `CREATE INDEX oauth_tokens_user ON oauth_tokens(user_id)`,
    `CREATE TABLE interactions (
      id TEXT PRIMARY KEY, token TEXT NOT NULL, app_id TEXT NOT NULL, user_id TEXT NOT NULL, channel_id TEXT NOT NULL,
      type TEXT NOT NULL, label TEXT NOT NULL, source_id INTEGER, state TEXT NOT NULL DEFAULT 'waiting', only_user INTEGER NOT NULL DEFAULT 0,
      reply_id INTEGER, modal TEXT, created_at INTEGER NOT NULL)`,
    `CREATE INDEX interactions_created ON interactions(created_at)`,
    `ALTER TABLE messages ADD COLUMN components TEXT`,
    `ALTER TABLE messages ADD COLUMN used_by TEXT`,
    // Set on answers only one person can see.
    `ALTER TABLE messages ADD COLUMN only_for TEXT`,
    `ALTER TABLE messages ADD COLUMN interaction_id TEXT`,
  ],
];
