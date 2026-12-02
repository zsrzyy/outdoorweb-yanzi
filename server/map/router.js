/* 山河舆图 · 旅游下钻地图 API（挂载于 /map-api）
   从独立课程项目 travel-map-agent 并入；geo 代理 + RAG 检索 + DeepSeek 攻略 + 三类守门员 + 落盘缓存。
   密钥：复用燕子户外服务端的 DEEPSEEK_KEY（环境变量或 server/config.json），前端不落 Key。 */
const fs = require('fs');
const path = require('path');
const express = require('express');

const HERE = __dirname;
const GEO_DIR = path.join(HERE, 'geo');
const CACHE_DIR = path.join(HERE, 'cache');
const DATAV = 'https://geo.datav.aliyun.com/areas_v3/bound';
/* 缓存版本号：提示词/知识库大改后 +1，启动时删除非当前版本的旧缓存 */
const CACHE_VER = 3;

/* 密钥注入：必须在 require('./ai') 之前（ai.js 读的是环境变量） */
process.env.LLM_API_KEY = String(process.env.LLM_API_KEY
  || process.env.DEEPSEEK_KEY
  || (() => { try { return require('../config.json').deepseekKey || ''; } catch (e) { return ''; } })()
  || '').trim();
process.env.LLM_BASE_URL = process.env.LLM_BASE_URL || 'https://api.deepseek.com';
process.env.LLM_MODEL = process.env.LLM_MODEL || 'deepseek-chat';

const { askAI, askDetail } = require('./ai');
const { retrieve } = require('./rag');

const TOPICS = { tourism: '城市旅游', hiking: '徒步路线', mountain: '爬山登峰' };

/* 分类守门员 v2：前缀匹配 + 人文设施豁免（"泰山地质博物馆""华山庙"不误杀），三类全兜底 */
const MTN_NAMES = '黄山|泰山|华山|恒山|嵩山|衡山|五台山|芦芽山|峨眉山|普陀山|九华山|天柱山|武当山|青城山|老君山|云台山|龙虎山|三清山|庐山|井冈山|丹霞山|罗浮山|武夷山|梵净山|玉龙雪山|梅里雪山|四姑娘山|贡嘎山|长白山|天山天池|阿里山|鸣沙山|崆峒山|清源山|太姥山|天门山|太白山|神农架|雁荡山|雪窦山|齐云山|崂山|盘山';
const MTN_PREFIX = new RegExp(`^(${MTN_NAMES})`);
const MTN_HUMAN = /(博物馆|纪念馆|庙|寺|岩画|石窟|石刻|桥|楼|书院|公路|街区|老街|索道)/;
const ROUTE_LIKE = /(徒步|穿越|古道|步道|环线|之路|山径|线$|线）|反穿|朝台|转山)/;

function classifyGuard(data, topic) {
  if (!data || !Array.isArray(data.list)) return data;
  const keep = (arr) => { if (arr.length) data.list = arr; }; // 有多少剔多少，绝不因混入多而放行
  if (topic === 'tourism') {
    keep(data.list.filter((i) => !(MTN_PREFIX.test(i.name || '') && !MTN_HUMAN.test(i.name || ''))));
  } else if (topic === 'mountain') {
    keep(data.list.filter((i) => !ROUTE_LIKE.test(i.name || ''))); // 山峰页混入的徒步线路剔除
  } else if (topic === 'hiking') {
    // 徒步页混入的纯山峰（名称以山/峰/岳结尾且无线路特征、无里程天数）剔除
    keep(data.list.filter((i) => {
      const n = i.name || '';
      return !(/(山|峰|岳)$/.test(n) && !ROUTE_LIKE.test(n) && !i.km && !i.days);
    }));
  }
  return data;
}

/* IP 限流：每 IP 每分钟 60 次，防盗刷 AI 额度（正常连续浏览省份/切换类别不会触顶） */
// 每 IP 每分钟 10 次。原来是 60 次 —— 一天能刷 8.6 万次，
// 配合「无身份校验」等于给别人一个免费的 AI 接口。
// 正常用户看一个地区的攻略不会点十次以上，10 次够用。
const RATE_MAX = 10, RATE_WIN = 60_000;

/* 判断请求是否来自本站页面。
   /travel 会调用 DeepSeek 生成攻略（花钱的那一步），必须挡住脚本。
   注意：没有 Origin 不能当成放行 —— curl / python 默认都不发这个头。
   用 Sec-Fetch-Site 兜底：浏览器必带，脚本不带。 */
function isSameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host || '';
  if (!origin) {
    const site = String(req.headers['sec-fetch-site'] || '');
    return site === 'same-origin' || site === 'same-site' || site === 'none';
  }
  try {
    const o = new URL(origin);
    if (o.host === host) return true;
    return o.hostname.toLowerCase() === host.split(':')[0].toLowerCase();
  } catch (e) {
    return false;
  }
}
const hits = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) {
    const arr = v.filter((t) => now - t < RATE_WIN);
    if (arr.length) hits.set(k, arr); else hits.delete(k);
  }
}, RATE_WIN).unref();

function tooMany(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket?.remoteAddress || '?').split(',')[0].trim();
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < RATE_WIN);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > RATE_MAX;
}

function fallback(name, topic) {
  const list = topic === 'hiking'
    ? [{ name: '周边经典徒步线', tag: '进阶', days: '2天', km: '约30km', tip: '知识库暂无该地区详细线路，出发前请在两步路等专业平台核对最新轨迹与天气。' }]
    : topic === 'mountain'
      ? [{ name: '周边名山', tag: '1000m+', tip: '知识库暂无该地区山峰数据，建议选择成熟景区步道，量力而行，结伴出行。' }]
      : [{ name: '代表性景点', tag: '自然山水', tip: '知识库暂无该地区详细资料，可优先选择当地 5A/4A 成熟景区游览。' }];
  return {
    msg: `${name}：AI 服务暂时繁忙，以下为通用建议，稍后重试可获取完整攻略。`,
    bestSeason: '', foodList: [], list,
    travelTip: '出行前关注当地天气与景区公告；山区活动注意防雨保暖，量力而行。',
    ai: false
  };
}

const router = express.Router();

router.get('/health', (req, res) => res.json({ ok: true, engine: process.env.LLM_API_KEY ? process.env.LLM_MODEL : 'none' }));

/* ---------- GeoJSON：本地优先，缺失时从 DataV 拉取并落盘（懒加载 + 并发去重） ---------- */
const inflight = new Map();
async function ensureGeo(adcode, full) {
  const file = path.join(GEO_DIR, `${adcode}${full ? '_full' : ''}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!inflight.has(file)) {
    inflight.set(file, (async () => {
      const r = await fetch(`${DATAV}/${adcode}${full ? '_full' : ''}.json`);
      if (!r.ok) throw new Error('DataV HTTP ' + r.status);
      const text = await r.text();
      JSON.parse(text); // 校验合法性
      fs.mkdirSync(GEO_DIR, { recursive: true });
      fs.writeFileSync(file, text);
      return JSON.parse(text);
    })().finally(() => inflight.delete(file)));
  }
  return inflight.get(file);
}

router.get('/geo/:adcode', async (req, res) => {
  const { adcode } = req.params;
  const full = req.query.full === '1';
  if (!/^\d{1,6}$/.test(adcode)) return res.status(400).json({ error: 'bad adcode' });
  try {
    const j = await ensureGeo(adcode, full);
    res.type('application/json').send(JSON.stringify(j));
  } catch (e) {
    res.status(502).json({ error: '地图数据获取失败: ' + e.message });
  }
});

/* ---------- AI 攻略：市级为原子单元，省级 = 下辖所有市结果的聚合（省 = 所有市之和，严格一致） ---------- */
function cacheFileOf(adcode, topic) { return path.join(CACHE_DIR, `v${CACHE_VER}_${adcode}_${topic}.json`); }

function readCache(adcode, topic) {
  const f = cacheFileOf(adcode, topic);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; }
}

/* 单市生成（含缓存 + 并发去重）：市级直查与省级聚合后台队列共用同一份结果 */
const inflightGen = new Map();
function genCity(name, adcode, topic, parent) {
  const key = `${adcode}_${topic}`;
  const cached = readCache(adcode, topic);
  if (cached) return Promise.resolve({ data: cached, cached: true });
  if (inflightGen.has(key)) return inflightGen.get(key);
  const p = (async () => {
    const refs = retrieve(name, topic, parent);
    console.log(`[map-ai] ${name} / ${TOPICS[topic]} / 参考资料 ${refs ? refs.length : 0} 字`);
    let data = await askAI(name, 'city', topic, refs);
    if (!data) data = await askAI(name, 'city', topic, refs, true); // 全链路第 2 次也是最后一次请求
    data = classifyGuard(data, topic);
    if (data) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheFileOf(adcode, topic), JSON.stringify(data, null, 2));
    }
    return { data, cached: false };
  })().finally(() => inflightGen.delete(key));
  inflightGen.set(key, p);
  return p;
}

/* 后台生成队列：省级聚合时未生成的市入队，3 路并行逐个补全（不打扰当前请求） */
const genQueue = [];
const queuedSet = new Set();
let genRunning = 0;
function pump() {
  while (genRunning < 3 && genQueue.length) {
    genRunning++;
    genQueue.shift()().catch((e) => console.error('[map-queue]', e.message)).finally(() => { genRunning--; pump(); });
  }
}
function enqueueCity(name, adcode, topic, parent) {
  const key = `${adcode}_${topic}`;
  if (queuedSet.has(key) || inflightGen.has(key) || readCache(adcode, topic)) return;
  queuedSet.add(key);
  genQueue.push(() => genCity(name, adcode, topic, parent).finally(() => queuedSet.delete(key)));
  pump();
}

/* 下辖市列表：从 _full.geojson 读取（地图下钻时通常已落盘） */
function cityChildren(adcode) {
  try {
    const f = path.join(GEO_DIR, adcode + '_full.json');
    if (!fs.existsSync(f)) return null;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!j || !Array.isArray(j.features)) return null;
    const kids = j.features
      .map((x) => ({ adcode: String((x.properties && x.properties.adcode) || ''), name: String((x.properties && x.properties.name) || '') }))
      .filter((x) => /^\d{6}$/.test(x.adcode) && x.name && x.adcode !== adcode);
    return kids.length ? kids : null;
  } catch (e) { return null; }
}

router.post('/travel', (req, res) => {
  // 这一步会调 DeepSeek 生成攻略，是要花钱的，先确认请求来自本站页面
  if (!isSameOrigin(req)) return res.status(403).json({ error: '仅允许本站页面调用' });
  const { adcode = '', level = 'province', topic = 'tourism' } = req.body || {};
  const name = String((req.body || {}).name || '').trim().slice(0, 20);
  const parent = String((req.body || {}).parent || '').trim().slice(0, 20);
  if (tooMany(req)) return res.status(429).json({ error: '请求过于频繁，请稍后再试' });
  if (!name || !/^\d{6}$/.test(String(adcode)) || !TOPICS[topic]) {
    return res.status(400).json({ error: '参数不完整（需 name + 6 位 adcode + 合法 topic）' });
  }

  (async () => {
    /* 市级 / 直辖市 / 港澳：单市文档直出（8~12 条） */
    if (level !== 'province') {
      const { data, cached } = await genCity(name, adcode, topic, parent);
      return res.json({ ...(data || fallback(name, topic)), fromCache: cached });
    }

    /* 省级：聚合下辖所有市的攻略；无子级（台湾等）单文档直出（12~16 条） */
    let kids = cityChildren(adcode);
    if (!kids) {
      try { await ensureGeo(adcode, true); kids = cityChildren(adcode); } catch (e) { /* 无子级 */ }
    }
    if (!kids) {
      let data = readCache(adcode, topic);
      if (!data) {
        const refs = retrieve(name, topic);
        data = await askAI(name, 'province', topic, refs);
        if (!data) data = await askAI(name, 'province', topic, refs, true);
        data = classifyGuard(data, topic);
        if (data) {
          fs.mkdirSync(CACHE_DIR, { recursive: true });
          fs.writeFileSync(cacheFileOf(adcode, topic), JSON.stringify(data, null, 2));
        }
      }
      return res.json({ ...(data || fallback(name, topic)), fromCache: !!data });
    }

    /* 聚合：已生成的市直接并入，未生成的入后台队列补全 */
    const groups = [];
    let missing = 0;
    for (const k of kids) {
      const c = readCache(k.adcode, topic);
      if (c && Array.isArray(c.list) && c.list.length) {
        groups.push({ city: k.name, adcode: k.adcode, list: c.list });
      } else {
        missing++;
        enqueueCity(k.name, k.adcode, topic, name);
      }
    }
    const total = groups.reduce((a, g) => a + g.list.length, 0);
    res.json({
      mode: 'province',
      msg: `${name}下辖 ${kids.length} 个市州，已就绪 ${groups.length} 个 / 共 ${total} 条`,
      bestSeason: '', foodList: [],
      groups,
      pending: missing,
      travelTip: missing
        ? '未生成的市州正在后台排队生成（3 路并行），稍后自动补全；点击任意市可查看与省级列表完全一致的详情。'
        : '全部市州攻略已生成完毕，点击任意市可查看与省级列表完全一致的详情。',
      ai: true,
      fromCache: missing === 0
    });
  })().catch((e) => {
    console.error('[map-travel]', e.message);
    res.json(fallback(name, topic));
  });
});

/* ---------- 单条目详情：左侧详情栏用，缓存文件带 d 标记 ---------- */
router.post('/detail', (req, res) => {
  // 同 /travel：这里也会调 DeepSeek，必须确认来自本站页面
  if (!isSameOrigin(req)) return res.status(403).json({ error: '仅允许本站页面调用' });
  const { adcode = '', topic = 'tourism' } = req.body || {};
  const name = String((req.body || {}).name || '').trim().slice(0, 30);
  const region = String((req.body || {}).region || '').trim().slice(0, 20);
  if (tooMany(req)) return res.status(429).json({ error: '请求过于频繁，请稍后再试' });
  if (!name || !TOPICS[topic]) return res.status(400).json({ error: '参数不完整（需 name + 合法 topic）' });
  const safe = name.replace(/[\\/:*?"<>|]/g, '').slice(0, 24) || 'x';
  const file = path.join(CACHE_DIR, `v${CACHE_VER}d_${adcode || 'x'}_${topic}_${safe}.json`);
  (async () => {
    if (fs.existsSync(file)) {
      return res.json({ ...JSON.parse(fs.readFileSync(file, 'utf8')), fromCache: true });
    }
    const refs = retrieve(name, topic, region);
    console.log(`[map-detail] ${name} / ${TOPICS[topic]} / 参考资料 ${refs ? refs.length : 0} 字`);
    let data = await askDetail(name, region, topic, refs);
    if (data) {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    } else {
      data = { name, region, intro: `${name} 的详细介绍暂时生成失败，稍后重试即可。`, highlights: [], plan: '', transport: '', ticket: '', season: '', tips: '出行前请核实景区开放时间、天气与路况。', ai: false }; // 失败不写缓存
    }
    res.json({ ...data, fromCache: false });
  })().catch((e) => {
    console.error('[map-detail]', e.message);
    res.json({ name, region, intro: '详情生成失败：' + e.message, highlights: [], plan: '', transport: '', ticket: '', season: '', tips: '', ai: false });
  });
});

/* 启动清理：删除非当前版本的旧缓存（旧结果不得绕过新提示词/新守门员） */
if (fs.existsSync(CACHE_DIR)) {
  for (const f of fs.readdirSync(CACHE_DIR)) {
    const m1 = f.match(/^(?:(\d+)_)?(\d{4,6}_(?:tourism|hiking|mountain))\.json$/);
    if (m1) {
      if (Number(m1[1] || 1) !== CACHE_VER) { try { fs.unlinkSync(path.join(CACHE_DIR, f)); } catch (e) { /* 忽略 */ } }
      continue;
    }
    const m2 = f.match(/^v(\d+)d_/); // 详情缓存：v{N}d_ 前缀
    if (m2 && Number(m2[1]) !== CACHE_VER) { try { fs.unlinkSync(path.join(CACHE_DIR, f)); } catch (e) { /* 忽略 */ } }
  }
}

module.exports = router;
