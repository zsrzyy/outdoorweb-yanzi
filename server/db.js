/* SQLite 数据层：用户 / 验证码 / 帖子 / 报名 */
const path = require('path');
const Database = require('better-sqlite3');

const db = new Database(path.join(__dirname, 'yanzi.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT UNIQUE NOT NULL,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
CREATE TABLE IF NOT EXISTS otp_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER DEFAULT 0,
  used INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  nick TEXT DEFAULT '无名旅人',
  route TEXT NOT NULL,
  when_text TEXT,
  need_count INTEGER DEFAULT 2,
  joined_count INTEGER DEFAULT 0,
  style_tags TEXT,
  note TEXT,
  contact TEXT,
  img TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
CREATE TABLE IF NOT EXISTS joins (
  user_id INTEGER NOT NULL,
  post_id INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  UNIQUE(user_id, post_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  nick TEXT DEFAULT '无名旅人',
  text TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
`);

/* ---------- 轻量迁移：老库补列 / 补表（ALTER 无 IF NOT EXISTS，用 pragma 判断） ---------- */
function hasCol(table, col) {
  return db.pragma('table_info(' + table + ')').some(c => c.name === col);
}
if (!hasCol('messages', 'echo_count')) db.exec("ALTER TABLE messages ADD COLUMN echo_count INTEGER DEFAULT 0");
if (!hasCol('users', 'nick_name')) db.exec("ALTER TABLE users ADD COLUMN nick_name TEXT");
/* 邮箱登录（2026-10）：
   · users 加 email 列 + 唯一索引；邮箱注册的用户 phone 列同样存邮箱（登录账号），email 列做语义标记
   · otp_codes 加 target（手机号或邮箱）/ channel（sms 或 email），老数据 target 回填为 phone */
if (!hasCol('users', 'email')) db.exec("ALTER TABLE users ADD COLUMN email TEXT");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)");
if (!hasCol('otp_codes', 'target')) {
  db.exec("ALTER TABLE otp_codes ADD COLUMN target TEXT");
  db.exec("ALTER TABLE otp_codes ADD COLUMN channel TEXT DEFAULT 'sms'");
  db.exec("UPDATE otp_codes SET target = phone WHERE target IS NULL");
}
/* 自定义头像（2026-10）：
   · avatar 存 data URL（前端 canvas 压成 256px JPEG 再上传，几十 KB，SQLite TEXT 装得下）
   · ava_color 存色板索引（-1 = 未设置，用本地默认），换设备也一致 */
if (!hasCol('users', 'avatar')) db.exec("ALTER TABLE users ADD COLUMN avatar TEXT");
if (!hasCol('users', 'ava_color')) db.exec("ALTER TABLE users ADD COLUMN ava_color INTEGER DEFAULT -1");
db.exec(`
CREATE TABLE IF NOT EXISTS echoes (
  message_id INTEGER NOT NULL,
  device TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  UNIQUE(message_id, device)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  target_type TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  reason TEXT,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  UNIQUE(user_id, target_type, target_id)
);
/* 私信（2026-10）：两人一会话，user_a < user_b 保证唯一；消息条读回执用 read_at */
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_a INTEGER NOT NULL,
  user_b INTEGER NOT NULL,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  updated_at TEXT DEFAULT (datetime('now', 'localtime')),
  UNIQUE(user_a, user_b)
);
CREATE TABLE IF NOT EXISTS chat_msgs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  from_user INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now', 'localtime')),
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_chat_msgs_chat ON chat_msgs(chat_id, id);
`);

/* 站方示范留言入库（user_id 为 NULL = 站方）：回声从此是真计数（B6） */
const SEED_MSGS = [
  ["垭口的风", "上周走了五台山北台，风大到说话要喊，但云在脚下翻的时候，一切都值了。", "2026-09-14 00:00:00"],
  ["半两", "提醒大家：南极洛最近下午两点后基本必起云，想拍湖要赶早。", "2026-09-21 00:00:00"],
  ["Momo走山", "第一次重装选了奥太娜，向导说我是他带过话最多的队员，登顶那一刻全忘了。", "2026-09-28 00:00:00"],
  ["阿柴", "贡嘎那晚的银河是横着的，躺在帐篷外面看了半小时，脖子酸也不舍得进帐篷。", "2026-09-30 00:00:00"],
  ["Lynn", "求问哈巴雪山十月下旬雪况如何？想冲第一次雪山，装备够不够心里没底。", "2026-10-01 00:00:00"],
  ["老树", "环泸沽湖别赶路，下午的光落在水上，走三步就想停下拍一张。", "2026-09-19 00:00:00"]
];
const seedExists = db.prepare('SELECT 1 FROM messages WHERE text = ?');
const seedInsert = db.prepare('INSERT INTO messages (user_id, nick, text, created_at) VALUES (NULL, ?, ?, ?)');
for (const [nick, text, at] of SEED_MSGS) {
  if (!seedExists.get(text)) seedInsert.run(nick, text, at);
}

const stmts = {
  /* users.phone 列存「登录账号」：手机号或邮箱（邮箱用户两列同值），保证 UNIQUE 约束不变 */
  getUserByPhone: db.prepare('SELECT * FROM users WHERE phone = ?'),
  getUserByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),
  getUser: db.prepare('SELECT * FROM users WHERE id = ?'),
  createUser: db.prepare('INSERT INTO users (phone) VALUES (?)'),
  createUserEmail: db.prepare('INSERT INTO users (phone, email) VALUES (?, ?)'),
  setAvaColor: db.prepare('UPDATE users SET ava_color = ? WHERE id = ?'),
  setAvatar: db.prepare('UPDATE users SET avatar = ? WHERE id = ?'),
  saveOtp: db.prepare("INSERT INTO otp_codes (phone, target, channel, code_hash, expires_at, created_at) VALUES (@target, @target, @channel, @code_hash, @expires_at, @created_at)"),
  latestOtp: db.prepare('SELECT * FROM otp_codes WHERE target = ? AND used = 0 ORDER BY id DESC LIMIT 1'),
  lastSentAt: db.prepare('SELECT created_at FROM otp_codes WHERE target = ? ORDER BY id DESC LIMIT 1'),
  markOtpUsed: db.prepare('UPDATE otp_codes SET used = 1 WHERE id = ?'),
  bumpOtpAttempts: db.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?'),
  countToday: db.prepare("SELECT COUNT(*) AS n FROM otp_codes WHERE target = ? AND created_at > ?"),

  listPosts: db.prepare('SELECT * FROM posts ORDER BY id DESC LIMIT 100'),
  countPosts: db.prepare('SELECT COUNT(*) AS n FROM posts'),
  listPostsPage: db.prepare('SELECT * FROM posts ORDER BY id DESC LIMIT @limit OFFSET @offset'),
  listMyPostsPage: db.prepare('SELECT * FROM posts WHERE user_id = @uid ORDER BY id DESC LIMIT @limit OFFSET @offset'),
  countMyPosts: db.prepare('SELECT COUNT(*) AS n FROM posts WHERE user_id = @uid'),
  getPost: db.prepare('SELECT * FROM posts WHERE id = ?'),
  createPost: db.prepare(`INSERT INTO posts (user_id, nick, route, when_text, need_count, style_tags, note, contact, img)
                          VALUES (@user_id, @nick, @route, @when_text, @need_count, @style_tags, @note, @contact, @img)`),
  updatePost: db.prepare(`UPDATE posts SET nick=@nick, route=@route, when_text=@when_text, need_count=@need_count,
                          style_tags=@style_tags, note=@note, contact=@contact, img=@img WHERE id=@id AND user_id=@user_id`),
  deletePost: db.prepare('DELETE FROM posts WHERE id = ? AND user_id = ?'),
  addJoin: db.prepare('INSERT OR IGNORE INTO joins (user_id, post_id) VALUES (?, ?)'),
  hasJoin: db.prepare('SELECT 1 FROM joins WHERE user_id = ? AND post_id = ?'),
  bumpJoined: db.prepare('UPDATE posts SET joined_count = joined_count + 1 WHERE id = ?'),
  delJoin: db.prepare('DELETE FROM joins WHERE user_id = ? AND post_id = ?'),
  subJoined: db.prepare('UPDATE posts SET joined_count = MAX(joined_count - 1, 0) WHERE id = ?'),
  listJoins: db.prepare(`SELECT j.created_at AS at, u.phone AS phone FROM joins j
                         JOIN users u ON u.id = j.user_id WHERE j.post_id = ? ORDER BY j.created_at DESC`),
  countJoins: db.prepare('SELECT COUNT(*) AS n FROM joins WHERE post_id = ?'),

  listMessages: db.prepare('SELECT * FROM messages ORDER BY id DESC LIMIT 200'),
  countMessages: db.prepare('SELECT COUNT(*) AS n FROM messages'),
  countRealMessages: db.prepare('SELECT COUNT(*) AS n FROM messages WHERE user_id IS NOT NULL'), /* 真人留言数，站方示例不计（C7） */
  listMessagesPage: db.prepare('SELECT * FROM messages ORDER BY id DESC LIMIT @limit OFFSET @offset'),
  listMyMessagesPage: db.prepare('SELECT * FROM messages WHERE user_id = @uid ORDER BY id DESC LIMIT @limit OFFSET @offset'),
  countMyMessages: db.prepare('SELECT COUNT(*) AS n FROM messages WHERE user_id = @uid'),
  createMessage: db.prepare('INSERT INTO messages (user_id, nick, text) VALUES (@user_id, @nick, @text)'),
  getMessage: db.prepare('SELECT * FROM messages WHERE id = ?'),
  deleteMessage: db.prepare('DELETE FROM messages WHERE id = ? AND user_id = ?'),
  echoHas: db.prepare('SELECT 1 FROM echoes WHERE message_id = ? AND device = ?'),
  echoAdd: db.prepare('INSERT OR IGNORE INTO echoes (message_id, device) VALUES (?, ?)'),
  echoDel: db.prepare('DELETE FROM echoes WHERE message_id = ? AND device = ?'),
  echoBump: db.prepare('UPDATE messages SET echo_count = echo_count + 1 WHERE id = ?'),
  echoDrop: db.prepare('UPDATE messages SET echo_count = MAX(echo_count - 1, 0) WHERE id = ?'),

  addReport: db.prepare('INSERT OR IGNORE INTO reports (user_id, target_type, target_id, reason) VALUES (?, ?, ?, ?)'),
  reportDup: db.prepare('SELECT changes() AS n'),
  setNickName: db.prepare('UPDATE users SET nick_name = ? WHERE id = ?'),
  myNotes: db.prepare('SELECT COUNT(*) AS n FROM messages WHERE user_id = ?'),
  myPosts: db.prepare('SELECT COUNT(*) AS n FROM posts WHERE user_id = ?'),
  joinsReceived: db.prepare('SELECT COUNT(*) AS n FROM joins j JOIN posts p ON p.id = j.post_id WHERE p.user_id = ?'),

  /* ---- 私信 ---- */
  getChatByPair: db.prepare('SELECT * FROM chats WHERE user_a = @a AND user_b = @b'),
  getChat: db.prepare('SELECT * FROM chats WHERE id = ?'),
  createChat: db.prepare('INSERT INTO chats (user_a, user_b) VALUES (@a, @b)'),
  touchChat: db.prepare("UPDATE chats SET updated_at = datetime('now','localtime') WHERE id = ?"),
  listMyChats: db.prepare(`SELECT c.id AS chat_id, c.updated_at,
      u.id AS peer_id, u.nick_name AS peer_nick, u.phone AS peer_phone,
      (SELECT text FROM chat_msgs m WHERE m.chat_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_text,
      (SELECT created_at FROM chat_msgs m WHERE m.chat_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_at,
      (SELECT COUNT(*) FROM chat_msgs m WHERE m.chat_id = c.id AND m.from_user != @uid AND m.read_at IS NULL) AS unread
    FROM chats c JOIN users u ON u.id = (CASE WHEN c.user_a = @uid THEN c.user_b ELSE c.user_a END)
    WHERE c.user_a = @uid OR c.user_b = @uid
    ORDER BY c.updated_at DESC LIMIT 50`),
  listChatMsgs: db.prepare('SELECT * FROM chat_msgs WHERE chat_id = ? ORDER BY id DESC LIMIT 100'),
  listChatMsgsAfter: db.prepare('SELECT * FROM chat_msgs WHERE chat_id = ? AND id > ? ORDER BY id ASC LIMIT 100'),
  addChatMsg: db.prepare('INSERT INTO chat_msgs (chat_id, from_user, text) VALUES (@chat_id, @from_user, @text)'),
  markChatRead: db.prepare("UPDATE chat_msgs SET read_at = datetime('now','localtime') WHERE chat_id = ? AND from_user != ? AND read_at IS NULL"),
  countUnread: db.prepare('SELECT COUNT(*) AS n FROM chat_msgs m JOIN chats c ON c.id = m.chat_id WHERE (c.user_a = @uid OR c.user_b = @uid) AND m.from_user != @uid AND m.read_at IS NULL'),
};

function maskPhone(p) {
  return p ? p.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '';
}

/* 展示用脱敏：手机号掩中间四位；邮箱只露首字符和域名（如 a***@qq.com）；其余原样返回 */
function maskAccount(v) {
  if (!v) return '';
  if (/^1\d{10}$/.test(v)) return maskPhone(v);
  const at = v.indexOf('@');
  if (at > 0) return v.slice(0, 1) + '***' + v.slice(at);
  return v;
}

module.exports = { db, stmts, maskPhone, maskAccount };
