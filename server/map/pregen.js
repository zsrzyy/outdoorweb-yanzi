/* 全量预生成：跑一遍全部省 → 全部下级市 × 三类攻略，结果落盘缓存。
   之后用户浏览全部命中缓存，不再触发 DeepSeek。
   用法：node pregen.js   （多轮补漏，直到全覆盖或达最大轮数；进度实时打印） */
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const GEO_DIR = path.join(HERE, 'geo');
const CACHE_DIR = path.join(HERE, 'cache');
const BASE = 'http://localhost:3000/map-api';
const TOPICS = ['tourism', 'hiking', 'mountain'];
const TERMINAL = /^(11|12|31|50|71|81|82)0000$/; // 直辖市/港澳台：本级单文档
const MAX_ROUNDS = 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cacheCount() {
  return fs.existsSync(CACHE_DIR) ? fs.readdirSync(CACHE_DIR).filter((f) => /^v3_/.test(f)).length : 0;
}

async function post(body) {
  for (let i = 0; i < 3; i++) { // HTTP 层重试（429/瞬断），AI 失败由服务端自行处理
    try {
      const r = await fetch(BASE + '/travel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (r.status === 429) { await sleep(5000); continue; }
      return await r.json();
    } catch (e) { await sleep(3000); }
  }
  return null;
}

(async () => {
  const nat = JSON.parse(fs.readFileSync(path.join(GEO_DIR, '100000_full.json'), 'utf8'));
  const provs = nat.features
    .map((f) => ({ adcode: String(f.properties.adcode), name: f.properties.name }))
    .filter((p) => /^\d{6}$/.test(p.adcode) && p.name);
  console.log(`[pregen] 共 ${provs.length} 个省级行政区 × ${TOPICS.length} 类`);

  let expected = 0;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    expected = 0;
    const t0 = Date.now();
    for (const p of provs) {
      for (const topic of TOPICS) {
        const j = await post({
          name: p.name, adcode: p.adcode, topic,
          level: TERMINAL.test(p.adcode) ? 'city' : 'province'
        });
        if (!j) { console.log(`[pregen] ${p.name}/${topic} 请求失败（下轮重试）`); continue; }
        if (j.mode === 'province') {
          const kids = (j.groups || []).length + (j.pending || 0);
          expected += kids;
          if (j.pending > 0) console.log(`[pregen] ${p.name}/${topic}: 入队 ${j.pending}（已就绪 ${j.groups.length}）`);
        } else {
          expected += (j.ai === false && !j.fromCache) ? 0 : 1;
          if (j.ai === false && !j.fromCache) console.log(`[pregen] ${p.name}/${topic}: 生成失败（下轮重试）`);
        }
        await sleep(1200); // 限速避开 60/min HTTP 限流
      }
    }
    // 等后台队列消化（3 路并行），缓存数追平 expected 即本轮完成
    let stable = 0;
    while (Date.now() - t0 < 30 * 60_000) {
      const n = cacheCount();
      process.stdout.write(`\r[pregen] 轮 ${round}: 缓存 ${n} / 目标 ${expected}   `);
      if (expected > 0 && n >= expected) break;
      await sleep(10_000);
    }
    const done = cacheCount();
    console.log(`\n[pregen] 轮 ${round} 结束: ${done} / ${expected}${done >= expected ? ' ✅ 全覆盖' : '（有缺口，继续补）'}`);
    if (expected > 0 && done >= expected) { console.log('[pregen] ✅ 全部预生成完毕'); break; }
    if (round === MAX_ROUNDS) console.log(`[pregen] 达最大轮数，最终覆盖 ${done}/${expected}，缺口会在用户点击时按需补生成`);
  }
  console.log(`[pregen] 完成，缓存文件共 ${cacheCount()} 份`);
})();
