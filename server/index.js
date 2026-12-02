/* 燕子户外后端：手机号/邮箱验证码登录 + 拼队帖接口 + 静态站点托管 */
const path = require('path');
const express = require('express');
const crypto = require('crypto');
const zlib = require('zlib');
/* 先读 server/.env，让密钥可从文件注入；已存在的真实环境变量优先 */
require('./env').loadEnv();
const { stmts, maskPhone, maskAccount } = require('./db');
const { sendSms, usingConsole } = require('./sms');
const { sendMail, mailUsingConsole } = require('./mailer');
/* config.json 只承载非敏感配置（端口、token 天数、发信人名等）；
   密钥一律走环境变量或 server/.env，不再明文落盘。 */
const config = (() => { try { return require('./config.json'); } catch (e) { return {}; } })();

/* ---------- 本地助手自愈（B12）：天气/车票/DeepSeek 转发都依赖 agent/proxy.py（127.0.0.1:8899）。
   只要网站活着，就自动把代理拉起来——用户只需打开地址，其余全自动，无需手动跑 bat。 ---------- */
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
const AGENT_DIR = path.join(__dirname, '..', 'agent');
const PY_CANDIDATES = [
  'C:\\Users\\34430\\.workbuddy\\binaries\\python\\versions\\3.13.12\\python.exe',
  'python.exe'
];
function proxyAlive(cb) {
  const req = http.get({ host: '127.0.0.1', port: 8899, path: '/health', timeout: 2000 }, (r) => {
    r.resume();
    cb(r.statusCode === 200);
  });
  req.on('timeout', () => { req.destroy(); cb(false); });
  req.on('error', () => cb(false));
}
function ensureProxy() {
  proxyAlive((ok) => {
    if (ok) return;
    const py = PY_CANDIDATES.find((p) => { try { return fs.existsSync(p); } catch (e) { return false; } });
    if (!py) return console.warn('[guard] 8899 失联且找不到 python.exe，跳过拉起');
    const child = spawn(py, ['proxy.py'], { cwd: AGENT_DIR, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref(); // 脱离父进程：node 重启也不影响已拉起的代理
    console.log('[' + new Date().toISOString() + '] [guard] 8899 失联 -> 已自动拉起 agent/proxy.py');
  });
}
ensureProxy();
setInterval(ensureProxy, 10_000);

const isProd = process.env.YZ_PROD === '1' || process.env.NODE_ENV === 'production';

/* DeepSeek 中继密钥：环境变量 DEEPSEEK_KEY 优先（可用 server/.env 注入），不再落盘 config.json */
const DEEPSEEK_KEY = String(process.env.DEEPSEEK_KEY || '').trim();
/* 已实测可用的官方模型 ID（2026-10 经真实 API 逐个验证，B11） */
const AI_MODELS = ['deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-pro', 'deepseek-flash'];

/* JWT 密钥：只从环境变量读；开发模式缺失时生成一次性随机串（重启即失效，仅本机调试用） */
let JWT_SECRET = process.env.YZ_JWT_SECRET || '';
if (!JWT_SECRET) {
  if (isProd) {
    console.error('安全检查失败：请先设置环境变量 YZ_JWT_SECRET（至少 32 位随机串）再上线。');
    process.exit(1);
  }
  JWT_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[开发模式] 未设置 YZ_JWT_SECRET，已生成临时随机密钥（重启后失效）。');
}
if (!JWT_SECRET) {
  JWT_SECRET = crypto.randomBytes(32).toString('hex');
  console.log('提示: 未设置 YZ_JWT_SECRET，本次使用随机临时密钥（重启后已登录用户会掉线）');
}

const app = express();

/* ---------- 基础访问日志（E4）：stdout 输出，systemd journal 天然收集 ---------- */
app.use((req, res, next) => {
  if (req.path === '/favicon.ico') return next();
  const t0 = Date.now();
  res.on('finish', () => {
    console.log('[' + new Date().toISOString() + '] ' + req.method + ' ' + req.originalUrl + ' ' + res.statusCode + ' ' + (Date.now() - t0) + 'ms');
  });
  next();
});

/* ---------- gzip 压缩（E4）：仅压 html/css/js/json/svg，图片字体直接透传，零第三方依赖 ---------- */
const NOZIP_RE = /\.(png|jpe?g|webp|avif|gif|ico|mp4|woff2?|ttf|otf)$/i;
app.use((req, res, next) => {
  if (NOZIP_RE.test(req.path) || !/\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''))) return next();
  const chunks = [];
  let size = 0;
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  res.write = function (chunk, enc) {
    if (chunk) { const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc); chunks.push(b); size += b.length; }
    return true;
  };
  res.end = function (chunk, enc) {
    if (chunk) { const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc); chunks.push(b); size += b.length; }
    const buf = Buffer.concat(chunks);
    const ct = String(res.getHeader('Content-Type') || '');
    /* 注意：send/express 会预设 Content-Length，不能作为跳过依据 —— 本中间件已缓冲完整 body，直接覆盖 */
    const zipable = /^(text\/|application\/(json|javascript|xml)|image\/svg)/i.test(ct)
      && size >= 1024 && res.statusCode >= 200 && res.statusCode < 300
      && !res.getHeader('Content-Encoding') && !req.headers.range;
    const done = (out) => { res.setHeader('Content-Length', out.length); origEnd.call(res, out); };
    if (!zipable) return done(buf);
    zlib.gzip(buf, (err, gz) => {
      if (err) return done(buf);
      res.removeHeader('ETag'); /* 压缩体与原 ETag 不再对应，避免协商缓存错配 */
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      done(gz);
    });
  };
  next();
});

app.use(express.json({ limit: '512kb' })); /* 头像图片以 data URL 上传，普通接口不受影响 */

/* 跨域：默认只放行本地开发；部署时用 YZ_CORS_ORIGIN 指定正式域名（逗号分隔）。
   file:// 打开时 Origin 为 null（开发放行）；上线同源后基本不再依赖 CORS。 */
const CORS_ORIGINS = String(process.env.YZ_CORS_ORIGIN ||
  'http://localhost:3000,http://127.0.0.1:3000,null').split(',').map(s => s.trim()).filter(Boolean);
app.use((req, res, next) => {
  const o = req.headers.origin || '';
  if (o && CORS_ORIGINS.indexOf(o) > -1) res.setHeader('Access-Control-Allow-Origin', o);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/* ---------- 内容安全：敏感词 + 发帖频控（B5） ---------- */
const DIRTY_WORDS = ['刷单', '网赚', '博彩', '赌博', '代开发票', '色情', '约炮', '援交', '外挂', '传销', '炒币', '虚拟币', '加VX', '加vx', '加威信'];
function isDirty(...fields) {
  return fields.some(t => DIRTY_WORDS.some(w => String(t || '').indexOf(w) > -1));
}

const flood = new Map(); /* key: uid|ip + kind → {day, n, last} */
function floodCheck(key, kind, gapMs, perDay) {
  const day = Math.floor(Date.now() / 864e5);
  const k = key + ':' + kind;
  let b = flood.get(k);
  if (!b || b.day !== day) { b = { day: day, n: 0, last: 0 }; flood.set(k, b); }
  if (flood.size > 5000) flood.clear();
  const now = Date.now();
  if (b.last && now - b.last < gapMs) return '操作太频繁，歇一会儿再试';
  if (b.n >= perDay) return '今天的次数用完了，明天再来';
  b.last = now; b.n += 1;
  return null;
}

/* 登录用户统一署名（B14）：昵称存在账号上，发帖/留言由服务端盖戳，客户端填什么都不采信 */
function stampNick(user, fallbackSeed) {
  const n = String(user.nick_name || '').trim();
  if (n) return n;
  const acc = String(user.phone || '');
  const tail = /^1\d{10}$/.test(acc)
    ? maskPhone(acc).slice(-4)
    : (acc.split('@')[0] || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 4) || '0000';
  return '旅人' + tail + (fallbackSeed || '');
}

/* ---------- 登录身份：手机号 / 邮箱二选一（2026-10 新增邮箱通道） ---------- */
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
function readIdentity(b) {
  const phone = String((b && b.phone) || '').replace(/\s|-/g, '');
  const email = String((b && b.email) || '').trim().toLowerCase();
  if (phone) return /^1[3-9]\d{9}$/.test(phone) ? { target: phone, channel: 'sms' } : null;
  if (email) return (email.length <= 80 && EMAIL_RE.test(email)) ? { target: email, channel: 'email' } : null;
  return null;
}

/* ---------- 会话令牌（HS256，无第三方依赖） ---------- */
function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function sign(data) {
  return b64url(crypto.createHmac('sha256', JWT_SECRET).update(data).digest());
}
function makeToken(uid) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ uid, exp: Date.now() + config.tokenDays * 864e5 }));
  return header + '.' + payload + '.' + sign(header + '.' + payload);
}
function parseToken(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  if (sign(parts[0] + '.' + parts[1]) !== parts[2]) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString());
    if (!payload.uid || Date.now() > payload.exp) return null;
    return payload;
  } catch (e) { return null; }
}
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  const payload = parseToken(token);
  if (!payload) return res.status(401).json({ error: '请先登录' });
  const user = stmts.getUser.get(payload.uid);
  if (!user) return res.status(401).json({ error: '请先登录' });
  req.user = user;
  /* 滑动续期：剩余有效期不足一半时自动续一枚新令牌（7 天不访问才失效，天天来就一直在线） */
  const ttl = (config.tokenDays || 7) * 864e5;
  if (payload.exp - Date.now() < ttl / 2) req.freshToken = makeToken(user.id);
  next();
}

/* ---------- 登录接口（手机号或邮箱 + 验证码） ---------- */
app.post('/api/auth/send-code', (req, res) => {
  const id = readIdentity(req.body);
  if (!id) return res.status(400).json({ error: '账号格式不对：请填 11 位手机号或正确的邮箱地址' });
  const target = id.target;

  const last = stmts.lastSentAt.get(target);
  if (last && Date.now() - last.created_at < 60 * 1000) {
    return res.status(429).json({ error: '发送太频繁，等 1 分钟再试' });
  }
  if (stmts.countToday.get(target, Date.now() - 864e5).n >= 10) {
    return res.status(429).json({ error: '今天的验证码次数用完了' });
  }

  const code = String(crypto.randomInt(100000, 999999));
  const codeHash = crypto.createHash('sha256').update(target + code + JWT_SECRET).digest('hex');
  stmts.saveOtp.run({ target: target, channel: id.channel, code_hash: codeHash, expires_at: Date.now() + 5 * 60 * 1000, created_at: Date.now() });

  const sending = id.channel === 'email' ? sendMail(target, code) : sendSms(target, code);
  sending.then(r => {
    if (!r.ok) return res.status(502).json({ error: r.error });
    const out = { ok: true, message: '验证码已发送，5 分钟内有效', channel: id.channel };
    const dev = id.channel === 'email' ? mailUsingConsole() : usingConsole();
    if (dev && !isProd) out.devCode = code; /* 仅本地开发返回；生产环境走真实通道后不返回 */
    res.json(out);
  });
});

app.post('/api/auth/login', (req, res) => {
  const id = readIdentity(req.body);
  if (!id) return res.status(400).json({ error: '账号格式不对：请填 11 位手机号或正确的邮箱地址' });
  const target = id.target;
  const code = String(req.body.code || '');

  const otp = stmts.latestOtp.get(target);
  if (!otp) return res.status(400).json({ error: '先获取验证码' });
  if (Date.now() > otp.expires_at) return res.status(400).json({ error: '验证码已过期，重新获取一个' });
  if (otp.attempts >= 5) return res.status(429).json({ error: '错误次数太多，重新获取一个' });

  const hash = crypto.createHash('sha256').update(target + code + JWT_SECRET).digest('hex');
  if (hash !== otp.code_hash) {
    stmts.bumpOtpAttempts.run(otp.id);
    return res.status(400).json({ error: '验证码不对' });
  }
  stmts.markOtpUsed.run(otp.id);

  let user = id.channel === 'email' ? stmts.getUserByEmail.get(target) : stmts.getUserByPhone.get(target);
  let isNew = false;
  if (!user) {
    user = id.channel === 'email'
      ? stmts.createUserEmail.run(target, target)
      : stmts.createUser.run(target);
    isNew = true;
    user = stmts.getUser.get(user.lastInsertRowid);
  }

  res.json({ ok: true, isNew, token: makeToken(user.id), phone: maskAccount(user.phone) });
});

app.get('/api/me', auth, (req, res) => {
  res.json({
    id: req.user.id,
    phone: maskAccount(req.user.phone),
    nick_name: req.user.nick_name || '',
    nickFallback: stampNick(req.user),
    avatar: req.user.avatar || '',
    ava_color: Number.isInteger(req.user.ava_color) ? req.user.ava_color : -1,
    freshToken: req.freshToken || '', /* 前端拿到就替换本地令牌（滑动续期） */
    created_at: req.user.created_at
  });
});

/* 改个人资料（B14）：登录身份唯一，昵称/头像只是显示层
   · nick:  2-16 字
   · color: 头像色板索引 0-5（与前端 AVA_COLORS 对应）
   · avatar: data URL（前端压缩后的 256px JPEG）；空串 = 清除，恢复字母色块 */
app.patch('/api/me', auth, (req, res) => {
  const b = req.body || {};

  if (b.nick_name !== undefined || b.nick !== undefined) {
    const n = String(b.nick_name || b.nick || '').trim();
    if (!n) return res.status(400).json({ error: '昵称不能为空' });
    if (n.length < 2 || n.length > 16) return res.status(400).json({ error: '昵称 2-16 个字' });
    if (isDirty(n)) return res.status(400).json({ error: '昵称里有不允许的内容' });
    stmts.setNickName.run(n, req.user.id);
  }

  if (b.color !== undefined) {
    const c = parseInt(b.color, 10);
    if (!(c >= 0 && c < 6)) return res.status(400).json({ error: '颜色不对' });
    stmts.setAvaColor.run(c, req.user.id);
  }

  if (b.avatar !== undefined) {
    const a = String(b.avatar || '');
    if (a === '') {
      stmts.setAvatar.run(null, req.user.id);
    } else {
      if (a.length > 350000) return res.status(413).json({ error: '图片太大，换张小点的再试' });
      if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(a)) {
        return res.status(400).json({ error: '图片格式不对，请选 jpg/png 图片' });
      }
      stmts.setAvatar.run(a, req.user.id);
    }
  }

  const u = stmts.getUser.get(req.user.id);
  res.json({ ok: true, nick_name: u.nick_name || '', ava_color: Number.isInteger(u.ava_color) ? u.ava_color : -1, avatar: u.avatar || '' });
});

/* 个人中心统计一次取齐（顺带替代前端两次拉全量列表数数） */
app.get('/api/me/stats', auth, (req, res) => {
  res.json({
    notes: stmts.myNotes.get(req.user.id).n,
    posts: stmts.myPosts.get(req.user.id).n,
    joins: stmts.joinsReceived.get(req.user.id).n
  });
});

/* ---------- 拼队帖接口 ---------- */
function shape(row, user) {
  const mine = !!(user && row.user_id === user.id);
  return {
    id: row.id,
    userId: row.user_id,
    nick: row.nick,
    time: row.created_at,
    route: row.route,
    when: row.when_text,
    need: row.need_count,
    joined: row.joined_count,
    style: row.style_tags,
    note: row.note,
    hasContact: !!row.contact, /* 列表只给"有没有"，不给值 */
    contact: mine ? row.contact : undefined, /* 联系方式只有楼主本人能看到 */
    img: row.img,
    mine: mine,
    joinedByMe: !!(user && stmts.hasJoin.get(user.id, row.id))
  };
}

app.get('/api/posts', (req, res) => {
  let user = null;
  const h = req.headers.authorization || '';
  const payload = parseToken(h.startsWith('Bearer ') ? h.slice(7) : null);
  if (payload) user = stmts.getUser.get(payload.uid);

  /* 分页（B4）：带 offset/limit 参数时返回 {rows,total}；不带则维持老的全量数组（兼容旧脚本） */
  const hasPage = req.query.offset !== undefined || req.query.limit !== undefined;
  if (!hasPage) {
    const rows = stmts.listPosts.all();
    return res.json(rows.map(r => shape(r, user)));
  }
  const off = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const lim = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 24));
  /* mine=1：只看自己的帖子（服务端筛选，分页才准确；未登录返回空集） */
  if (req.query.mine === '1') {
    if (!user) return res.json({ rows: [], total: 0, offset: off, limit: lim });
    const rows = stmts.listMyPostsPage.all({ uid: user.id, limit: lim, offset: off });
    return res.json({ rows: rows.map(r => shape(r, user)), total: stmts.countMyPosts.get({ uid: user.id }).n, offset: off, limit: lim });
  }
  const rows = stmts.listPostsPage.all({ limit: lim, offset: off });
  res.json({ rows: rows.map(r => shape(r, user)), total: stmts.countPosts.get().n, offset: off, limit: lim });
});

app.post('/api/posts', auth, (req, res) => {
  const b = req.body || {};
  if (!b.route || !String(b.route).trim()) return res.status(400).json({ error: '先写目的地路线' });
  if (isDirty(b.route, b.note, b.style, b.nick)) return res.status(400).json({ error: '内容里有不允许的词，改一改再发' });
  const floodErr = floodCheck('u' + req.user.id, 'post', 30 * 1000, 10);
  if (floodErr) return res.status(429).json({ error: floodErr });
  const row = stmts.createPost.run({
    user_id: req.user.id,
    nick: stampNick(req.user), /* 服务端盖戳，不采信客户端昵称（B14） */
    route: String(b.route).trim().slice(0, 32),
    when_text: String(b.when || '').slice(0, 32),
    need_count: Math.max(1, Math.min(20, parseInt(b.need, 10) || 2)),
    style_tags: String(b.style || '').slice(0, 60),
    note: String(b.note || '').slice(0, 200),
    contact: String(b.contact || '').slice(0, 80),
    img: String(b.img || '').slice(0, 200)
  });
  res.json(shape(stmts.getPost.get(row.lastInsertRowid), req.user));
});

app.post('/api/posts/:id/join', auth, (req, res) => {
  const post = stmts.getPost.get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  if (post.user_id === req.user.id) return res.status(400).json({ error: '这是你自己的帖子' });
  if (stmts.hasJoin.get(req.user.id, post.id)) return res.status(400).json({ error: '已经报过名了' });
  if (post.joined_count >= post.need_count) return res.status(400).json({ error: '已经满员了' });
  stmts.addJoin.run(req.user.id, post.id);
  stmts.bumpJoined.run(post.id);
  res.json({ ok: true, joined: post.joined_count + 1 });
});

/* 取消报名（B1） */
app.delete('/api/posts/:id/join', auth, (req, res) => {
  const post = stmts.getPost.get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  if (post.user_id === req.user.id) return res.status(400).json({ error: '这是你自己的帖子，不能退出' });
  if (!stmts.hasJoin.get(req.user.id, post.id)) return res.status(400).json({ error: '你还没有报名这个帖子' });
  stmts.delJoin.run(req.user.id, post.id);
  stmts.subJoined.run(post.id);
  res.json({ ok: true, joined: Math.max(0, post.joined_count - 1) });
});

/* 报名名单（B2）：只有帖主能看，隐私只到掩码手机号 */
app.get('/api/posts/:id/joins', auth, (req, res) => {
  const post = stmts.getPost.get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  if (post.user_id !== req.user.id) return res.status(403).json({ error: '只有帖主能看报名名单' });
  const rows = stmts.listJoins.all(post.id).map(r => ({
    phone: maskAccount(r.phone),
    time: r.at
  }));
  res.json({ rows: rows, total: stmts.countJoins.get(post.id).n });
});

/* 联系方式：登录 + 本人或已报名才给（A4） */
app.get('/api/posts/:id/contact', auth, (req, res) => {
  const post = stmts.getPost.get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  const own = post.user_id === req.user.id;
  if (!own && !stmts.hasJoin.get(req.user.id, post.id)) {
    return res.status(403).json({ error: '报名后才能查看联系方式' });
  }
  res.json({ ok: true, contact: post.contact || '' });
});

app.put('/api/posts/:id', auth, (req, res) => {
  const post = stmts.getPost.get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  if (post.user_id !== req.user.id) return res.status(403).json({ error: '只能修改自己的帖子' });
  const b = req.body || {};
  if (isDirty(b.route, b.note, b.style, b.nick)) return res.status(400).json({ error: '内容里有不允许的词，改一改再保存' });
  /* 人数倒挂校验（B3）：需要人数不能小于已报名人数 */
  const newNeed = Math.max(1, Math.min(20, parseInt(b.need, 10) || post.need_count));
  if (newNeed < post.joined_count) {
    return res.status(400).json({ error: '还缺人数不能小于已报名人数（已报名 ' + post.joined_count + ' 人）' });
  }
  stmts.updatePost.run({
    id: post.id, user_id: req.user.id,
    nick: post.nick, /* 署名归账号管，编辑不改昵称（B14） */
    route: String(b.route ?? post.route).trim().slice(0, 32) || post.route,
    when_text: String(b.when ?? post.when_text).slice(0, 32),
    need_count: newNeed,
    style_tags: String(b.style ?? post.style_tags).slice(0, 60),
    note: String(b.note ?? post.note).slice(0, 200),
    contact: String(b.contact ?? post.contact).slice(0, 80),
    img: String(b.img ?? post.img).slice(0, 200)
  });
  res.json(shape(stmts.getPost.get(post.id), req.user));
});

app.delete('/api/posts/:id', auth, (req, res) => {
  const info = stmts.deletePost.run(req.params.id, req.user.id);
  if (!info.changes) return res.status(403).json({ error: '只能删除自己的帖子' });
  res.json({ ok: true });
});

/* ---------- 留言墙接口 ---------- */
function shapeMsg(row, user) {
  return {
    id: row.id,
    userId: row.user_id,
    nick: row.nick,
    text: row.text,
    time: row.created_at,
    echo: row.echo_count || 0,
    mine: !!(user && row.user_id === user.id)
  };
}

app.get('/api/messages', (req, res) => {
  let user = null;
  const h = req.headers.authorization || '';
  const payload = parseToken(h.startsWith('Bearer ') ? h.slice(7) : null);
  if (payload) user = stmts.getUser.get(payload.uid);

  const hasPage = req.query.offset !== undefined || req.query.limit !== undefined;
  if (!hasPage) {
    const rows = stmts.listMessages.all();
    return res.json(rows.map(r => shapeMsg(r, user)));
  }
  const off = Math.max(0, parseInt(req.query.offset, 10) || 0);
  const lim = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 40));
  /* mine=1：只看自己的便签（未登录返回空集） */
  if (req.query.mine === '1') {
    if (!user) return res.json({ rows: [], total: 0, realTotal: 0, offset: off, limit: lim });
    const rows = stmts.listMyMessagesPage.all({ uid: user.id, limit: lim, offset: off });
    const total = stmts.countMyMessages.get({ uid: user.id }).n;
    return res.json({ rows: rows.map(r => shapeMsg(r, user)), total, realTotal: total, offset: off, limit: lim });
  }
  const rows = stmts.listMessagesPage.all({ limit: lim, offset: off });
  res.json({ rows: rows.map(r => shapeMsg(r, user)), total: stmts.countMessages.get().n, realTotal: stmts.countRealMessages.get().n, offset: off, limit: lim });
});

app.post('/api/messages', auth, (req, res) => {
  const b = req.body || {};
  const text = String(b.text || '').trim();
  if (!text) return res.status(400).json({ error: '先写点什么再寄出吧' });
  if (text.length > 300) return res.status(400).json({ error: '留言最长 300 字' });
  if (isDirty(text, b.nick)) return res.status(400).json({ error: '内容里有不允许的词，改一改再寄出' });
  const floodErr = floodCheck('u' + req.user.id, 'msg', 15 * 1000, 30);
  if (floodErr) return res.status(429).json({ error: floodErr });
  const row = stmts.createMessage.run({ user_id: req.user.id, nick: stampNick(req.user), text: text });
  res.json(shapeMsg(stmts.getMessage.get(row.lastInsertRowid), req.user));
});

/* 回声（小心心）落库（B6）：真实计数，同一设备同一留言只算一次，可取消 */
app.post('/api/messages/:id/echo', (req, res) => {
  const msg = stmts.getMessage.get(req.params.id);
  if (!msg) return res.status(404).json({ error: '留言不存在' });
  const device = String((req.body || {}).device || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(device)) return res.status(400).json({ error: '设备标识不合法' });
  const on = (req.body || {}).on !== false;
  if (on) {
    const info = stmts.echoAdd.run(msg.id, device);
    if (info.changes) stmts.echoBump.run(msg.id);
  } else {
    const info = stmts.echoDel.run(msg.id, device);
    if (info.changes) stmts.echoDrop.run(msg.id);
  }
  res.json({ ok: true, count: stmts.getMessage.get(msg.id).echo_count || 0 });
});

/* 举报（B5）：登录用户可举报帖子/留言，同一目标一人一票，进库人工处理 */
app.post('/api/report', auth, (req, res) => {
  const b = req.body || {};
  const type = String(b.type || '');
  const id = parseInt(b.id, 10);
  if ((type !== 'post' && type !== 'message') || !id) return res.status(400).json({ error: '举报参数不对' });
  const floodErr = floodCheck('u' + req.user.id, 'report', 5 * 1000, 20);
  if (floodErr) return res.status(429).json({ error: floodErr });
  const info = stmts.addReport.run(req.user.id, type, id, String(b.reason || '').slice(0, 200));
  res.json({ ok: true, dup: !info.changes });
});

app.delete('/api/messages/:id', auth, (req, res) => {
  const info = stmts.deleteMessage.run(req.params.id, req.user.id);
  if (!info.changes) return res.status(403).json({ error: '只能删除自己的留言' });
  res.json({ ok: true });
});

/* ---------- 私信（一对一聊天） ---------- */
function chatMember(chat, uid) {
  return !!chat && (chat.user_a === uid || chat.user_b === uid);
}

/* 发起（或复用）与某人的会话 */
app.post('/api/chats/with', auth, (req, res) => {
  const target = parseInt(req.body && req.body.userId, 10);
  if (!target || target === req.user.id) return res.status(400).json({ error: '不能和自己私信' });
  const peer = stmts.getUser.get(target);
  if (!peer) return res.status(404).json({ error: '对方账号不存在' });
  const a = Math.min(req.user.id, target), b = Math.max(req.user.id, target);
  let chat = stmts.getChatByPair.get({ a, b });
  if (!chat) {
    const info = stmts.createChat.run({ a, b });
    chat = stmts.getChat.get(info.lastInsertRowid);
  }
  res.json({ ok: true, id: chat.id, peerName: stampNick(peer) });
});

/* 我的会话列表：对方昵称/脱敏账号 + 最后一条 + 未读数 */
app.get('/api/chats', auth, (req, res) => {
  const rows = stmts.listMyChats.all({ uid: req.user.id }).map(r => ({
    id: r.chat_id,
    peerId: r.peer_id,
    peerName: stampNick({ nick_name: r.peer_nick, phone: r.peer_phone }),
    peerAccount: maskAccount(r.peer_phone),
    last: r.last_text || '',
    lastAt: r.last_at || '',
    unread: r.unread || 0
  }));
  res.json({ rows });
});

/* 未读总数（导航红点用） */
app.get('/api/chats/unread', auth, (req, res) => {
  res.json({ n: stmts.countUnread.get({ uid: req.user.id }).n });
});

/* 会话消息；after 传上次最后一条 id 则只回增量（轮询用）。顺带标记已读 */
app.get('/api/chats/:id/messages', auth, (req, res) => {
  const chat = stmts.getChat.get(req.params.id);
  if (!chatMember(chat, req.user.id)) return res.status(403).json({ error: '不在这个会话里' });
  const after = parseInt(req.query.after, 10) || 0;
  const rows = after ? stmts.listChatMsgsAfter.all(chat.id, after) : stmts.listChatMsgs.all(chat.id).reverse();
  stmts.markChatRead.run(chat.id, req.user.id);
  res.json({ rows: rows.map(m => ({ id: m.id, from: m.from_user, text: m.text, at: m.created_at })) });
});

/* 发私信 */
app.post('/api/chats/:id/messages', auth, (req, res) => {
  const chat = stmts.getChat.get(req.params.id);
  if (!chatMember(chat, req.user.id)) return res.status(403).json({ error: '不在这个会话里' });
  const text = String((req.body && req.body.text) || '').trim();
  if (!text) return res.status(400).json({ error: '先写点什么再发' });
  if (text.length > 500) return res.status(400).json({ error: '一条最多 500 字' });
  if (isDirty(text)) return res.status(400).json({ error: '内容里有不允许的词，改一改再发' });
  const floodErr = floodCheck('u' + req.user.id, 'chat', 600, 500);
  if (floodErr) return res.status(429).json({ error: floodErr });
  const info = stmts.addChatMsg.run({ chat_id: chat.id, from_user: req.user.id, text });
  stmts.touchChat.run(chat.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

/* ---------- 数据代理口令（A5）：短时效 HMAC token，agent/proxy.py 校验 ---------- */
app.get('/api/proxy-token', (req, res) => {
  const exp = Date.now() + 30 * 60 * 1000;
  const p = b64url(JSON.stringify({ exp: exp }));
  const sig = crypto.createHmac('sha256', process.env.YZ_PROXY_SECRET || JWT_SECRET)
    .update('proxy:' + p).digest('base64url');
  res.json({ ok: true, token: p + '.' + sig, exp: exp });
});

/* AI 通道必须带口令。
   2026-11-05 事故：/api/ai/chat 原来只按 IP 限流、不校验身份，
   任何人 curl 一下域名就能用站长的 DeepSeek 余额，几个月攒的额度一夜刷空。
   这里复用 /api/proxy-token 的短时效 HMAC 口令，前端自动带 X-YZ-Token。
   口令由本服务签发、本服务校验，不涉及新增密钥。 */
function verifyProxyToken(req) {
  const raw = String(req.headers['x-yz-token'] || '');
  const dot = raw.indexOf('.');
  if (dot <= 0) return false;
  const p = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  try {
    const want = crypto.createHmac('sha256', process.env.YZ_PROXY_SECRET || JWT_SECRET)
      .update('proxy:' + p).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(want);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    return Date.now() < Number(payload.exp || 0);
  } catch (e) {
    return false;
  }
}

/* ---------- AI 中继（B10）+ 跨页续答缓存（C1）----------
   密钥只在服务端；按 IP 做简单频控；流式请求原样透传 SSE。
   续答缓存：同一请求指纹（model+messages+参数）——
   · 生成中 → 新请求挂起等待，原请求算完后重放（用户离开页面 AI 在服务端继续思考）；
   · 已完成 → 10 分钟内直接重放完整结果，不重复计费。
   客户端中途断开不再销毁上游：断开后继续把 SSE 攒进缓存。 */
const aiMemo = new Map();
const AI_MEMO_TTL = 10 * 60 * 1000;
function aiMemoSweep() {
  const now = Date.now();
  for (const [k, v] of aiMemo) {
    if (v.status === 'pending') {
      if (now - v.ts > 3 * 60 * 1000) { aiMemo.delete(k); v.waiters.splice(0).forEach(w => { try { w(); } catch (e) { /* 忽略 */ } }); }
      continue;
    }
    if (now - v.ts > AI_MEMO_TTL) aiMemo.delete(k);
  }
  if (aiMemo.size > 60) {
    const dones = Array.from(aiMemo.entries()).filter(([, v]) => v.status === 'done').sort((a, b) => a[1].ts - b[1].ts);
    for (let i = 0; i < dones.length - 30; i++) aiMemo.delete(dones[i][0]);
  }
}
function aiMemoReplay(m, res) {
  res.setHeader('X-Ai-Memo', 'replay');
  if (m.type === 'json') return res.status(200).type('application/json').send(m.body);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.write(m.body);
  res.end();
}
/* DeepSeek 偶发把内部工具调用标记（DSML 特殊 token，形如 <｜｜DSML｜｜tool_calls>…）当正文吐出，
   服务端对非流式响应统一剥离（流式由前端 stripDsml 处理，SSE 分块无法安全 scrub） */
function aiStripDsml(text) {
  let t = String(text || '');
  if (t.indexOf('DSML') < 0) return t;
  t = t.replace(/<｜｜DSML｜｜tool_calls>[\s\S]*?<\/｜｜DSML｜｜tool_calls>/g, '');
  t = t.replace(/<\/?｜｜DSML｜｜[^>]*>/g, '');
  const i = t.indexOf('<｜｜DSML｜｜');
  if (i >= 0) t = t.slice(0, i);
  return t;
}
app.post('/api/ai/chat', async (req, res) => {
  if (!DEEPSEEK_KEY) return res.status(503).json({ error: 'AI 通道未配置密钥' });
  // 先验口令，再谈别的：没有口令的人连模型名都不该知道
  if (!verifyProxyToken(req)) {
    return res.status(403).json({ error: 'AI 通道口令无效或已过期，请刷新页面重试' });
  }
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'ip').split(',')[0].trim();
  const floodErr = floodCheck('ip:' + ip, 'ai', 3 * 1000, 100);
  if (floodErr) return res.status(429).json({ error: floodErr });

  const b = req.body || {};
  const model = String(b.model || '');
  if (AI_MODELS.indexOf(model) < 0) return res.status(400).json({ error: '不支持的模型' });
  if (!Array.isArray(b.messages) || !b.messages.length) return res.status(400).json({ error: '对话内容不能为空' });

  const payload = { model: model, messages: b.messages, stream: !!b.stream };
  if (typeof b.temperature === 'number') payload.temperature = b.temperature;
  if (Array.isArray(b.tools) && b.tools.length) payload.tools = b.tools;

  const fp = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  aiMemoSweep();

  /* 命中缓存：已完成直接重放；还在生成则等它算完再重放 */
  for (;;) {
    const m = aiMemo.get(fp);
    if (!m) break;
    if (m.status === 'done') return aiMemoReplay(m, res);
    await new Promise(r => m.waiters.push(r));
  }

  /* 本请求成为这次上游生成的主人 */
  const memo = { status: 'pending', type: payload.stream ? 'sse' : 'json', body: '', waiters: [], ts: Date.now() };
  aiMemo.set(fp, memo);
  const settle = (ok) => {
    if (!ok) aiMemo.delete(fp);
    memo.status = 'done';
    memo.ts = Date.now();
    memo.waiters.splice(0).forEach(w => { try { w(); } catch (e) { /* 忽略 */ } });
  };
  /* 上游调用：Node 18+ 的全局 fetch 返回 Web ReadableStream，必须用 getReader() 读取。
     超时 60s 防止上游挂起长期占用连接；网络类错误重试 1 次（4xx 不重试，避免重复计费）。 */
  async function callUpstream(payload) {
    const body = JSON.stringify(payload);
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await fetch('https://api.deepseek.com/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + DEEPSEEK_KEY },
          body,
          signal: AbortSignal.timeout(60000)
        });
      } catch (e) {
        lastErr = e;
        /* 仅网络/超时类错误重试；已拿到响应则不重试 */
        if (attempt === 0) await new Promise(r => setTimeout(r, 400));
      }
    }
    throw lastErr || new Error('upstream fetch failed');
  }
  try {
    const up = await callUpstream(payload);
    if (!up.ok) {
      const t = await up.text();
      settle(false);
      return res.status(up.status).type('application/json').send(t);
    }
    if (payload.stream && up.body) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      let clientGone = false;
      /* 关键：客户端断开（用户点返回官网离开）不再销毁上游，AI 在服务端继续把答案攒完 */
      res.on('close', () => { clientGone = true; });
      /* Web ReadableStream 读取循环 —— 不能用 up.body.on('data')（那是 Node 老式流 API） */
      const reader = up.body.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          memo.body += chunk;
          if (!clientGone) res.write(chunk);
        }
        memo.body += decoder.decode();
        settle(true);
        if (!clientGone) res.end();
      } catch (e) {
        settle(false);
        if (!clientGone) res.end();
      }
    } else {
      const j = await up.json();
      try {
        const msg = j && j.choices && j.choices[0] && j.choices[0].message;
        if (msg && typeof msg.content === 'string') msg.content = aiStripDsml(msg.content);
      } catch (e) { /* 清洗失败不影响原响应 */ }
      memo.body = JSON.stringify(j);
      settle(true);
      res.json(j);
    }
  } catch (e) {
    settle(false);
    res.status(502).json({ error: 'AI 通道异常，请稍后再试' });
  }
});

/* ---------- 山河舆图 · 旅游下钻地图（map.html）：geo 代理 + AI 攻略，密钥复用 DEEPSEEK_KEY ---------- */
app.use('/map-api', require('./map/router'));
app.get('/map.html', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'map', 'index.html')));

/* ---------- 本地数据代理转发（与生产 Nginx 行为一致）----------
   前端 agent/app.js 按 PROXY_CANDIDATES 依次探测，第一候选是「当前域名」。
   生产环境由 Nginx 把这些路径反代到 agent/proxy.py；本地直连 express 时若不转发，
   会出现「/health 通了、/weather 却 404」的半残状态 —— 前端一旦把同源锁定为可用，
   后续所有天气/车次请求都会打到 express 上而失败。所以这里把 proxy.py 的路由整套转发。 */
const AGENT_UPSTREAM = ['/weather', '/train', '/tickets', '/price', '/cheapest', '/trace', '/deepseek'];
function forwardToAgent(req, res, upstreamPath) {
  const headers = Object.assign({}, req.headers);
  headers.host = '127.0.0.1:8899';
  let body = null;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    /* express.json() 已经把请求体读完了，这里按解析结果重新序列化再转发 */
    if (req.body && typeof req.body === 'object') {
      body = JSON.stringify(req.body);
      headers['content-type'] = 'application/json';
    }
    if (body) headers['content-length'] = Buffer.byteLength(body);
  }
  const up = http.request({
    host: '127.0.0.1', port: 8899, path: upstreamPath,
    method: req.method, headers: headers, timeout: 120000
  }, (r) => {
    /* 只透传内容相关头，避免 hop-by-hop 头（connection / transfer-encoding）打架 */
    if (r.headers['content-type']) res.setHeader('Content-Type', r.headers['content-type']);
    if (r.headers['cache-control']) res.setHeader('Cache-Control', r.headers['cache-control']);
    res.statusCode = r.statusCode || 502;
    r.pipe(res); /* 流式透传：SSE（/deepseek/chat/completions）也能逐块送达 */
  });
  up.on('timeout', () => {
    up.destroy();
    if (!res.headersSent) res.status(504).json({ ok: false, error: '本地数据代理响应超时' });
  });
  up.on('error', () => {
    if (!res.headersSent) res.status(503).json({ ok: false, error: '本地数据代理未启动' });
  });
  up.end(body === null ? undefined : body);
}
AGENT_UPSTREAM.forEach((base) => {
  /* 用 originalUrl 而不是 base + req.url：app.use 挂载后 req.url 会带上前导 '/'，
     拼出 '/weather/?loc=' 这种多一层斜杠的路径，proxy.py 的路由表匹配不上。 */
  app.use(base, (req, res) => forwardToAgent(req, res, req.originalUrl));
});

/* ---------- 同源 /health（前端探测入口，同样转发给代理）---------- */
app.get('/health', (req, res) => {
  const req2 = http.get({ host: '127.0.0.1', port: 8899, path: '/health', timeout: 2500 }, (r) => {
    let buf = '';
    r.on('data', (d) => { buf += d; });
    r.on('end', () => {
      res.status(r.statusCode === 200 ? 200 : 503).type('application/json')
        .send(buf || JSON.stringify({ ok: false, error: '本地数据代理未启动' }));
    });
  });
  req2.on('timeout', () => { req2.destroy(); res.status(503).json({ ok: false, error: '本地数据代理未启动' }); });
  req2.on('error', () => res.status(503).json({ ok: false, error: '本地数据代理未启动' }));
});

/* ---------- 静态站点托管：只指向 public/，密钥与数据库物理上在 public 之外 ---------- */
app.use((req, res, next) => {
  const p = (req.path || '').toLowerCase();
  /* robots.txt 是搜索引擎必需的标准文件，白名单放行 */
  const isRobots = p === '/robots.txt';
  if (!isRobots && (p.startsWith('/server') || p.startsWith('/.git') || p.startsWith('/node_modules') ||
      /\.(db|db-shm|db-wal|txt|py|bat|vbs|conf|md|log|json)$/.test(p))) {
    return res.status(404).json({ error: '接口不存在' });
  }
  next();
});
/* ---------- 静态托管（E4）：assets 长缓存 immutable，html 协商缓存 ---------- */
const PUB = path.join(__dirname, '..', 'public');
app.use(express.static(PUB, {
  extensions: ['html'],
  setHeaders: (res, fp) => {
    if (fp.indexOf(path.join(PUB, 'assets') + path.sep) === 0) res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    else if (fp.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  },
}));

/* ---------- 启动 ---------- */
/* ---------- 404 兜底（E8）：页面请求返回 404 页，其余返回 JSON ---------- */
app.use((req, res) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return res.status(404).sendFile(path.join(PUB, '404.html'));
  }
  res.status(404).json({ error: '接口不存在' });
});

const PORT = process.env.PORT || config.port || 3000;
app.listen(PORT, () => {
  console.log('燕子户外服务已启动: http://localhost:' + PORT);
  console.log('短信通道: ' + (usingConsole() ? 'console（开发模式，验证码打印在此）' : '阿里云短信'));
  console.log('邮件通道: ' + (mailUsingConsole() ? 'console（开发模式，验证码打印在此）' : 'SMTP ' + (process.env.YZ_MAIL_USER || '')));
  console.log('静态目录: public/  · 生产检查: YZ_PROD=1 时强制校验 YZ_JWT_SECRET');
});
