/**
 * 算法级回归：AI 中继「跨页续答缓存」状态机
 *
 * 说明：aiMemo / aiMemoSweep / aiMemoReplay 三段逻辑内联在 server/index.js 的
 * /api/ai/chat 处理函数里，未导出为模块。本脚本按源码逐行复刻同一实现，
 * 用可控时钟与假上游在隔离环境中验证状态迁移、挂起唤醒、失败清理、
 * TTL 过期与容量淘汰，不产生任何真实模型调用。
 *
 * 运行：node tests/aimemo.js
 */
'use strict';

let now = 1_700_000_000_000;            // 可控时钟
const realNow = Date.now;
Date.now = () => now;

/* ---------- 以下三段与 server/index.js 保持一致 ---------- */
const AI_MEMO_TTL = 10 * 60 * 1000;
const aiMemo = new Map();

function aiMemoSweep() {
  const t = Date.now();
  for (const [k, v] of aiMemo) {
    if (v.status === 'pending') {
      if (t - v.ts > 3 * 60 * 1000) {
        aiMemo.delete(k);
        v.waiters.splice(0).forEach(w => { try { w(); } catch (e) { /* 忽略 */ } });
      }
      continue;
    }
    if (t - v.ts > AI_MEMO_TTL) aiMemo.delete(k);
  }
  if (aiMemo.size > 60) {
    const dones = Array.from(aiMemo.entries())
      .filter(([, v]) => v.status === 'done')
      .sort((a, b) => a[1].ts - b[1].ts);
    for (let i = 0; i < dones.length - 30; i++) aiMemo.delete(dones[i][0]);
  }
}

const crypto = require('crypto');
function fingerprint(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/* 单次请求的完整生命周期（复刻 /api/ai/chat 主流程，去掉 HTTP 层） */
let upstreamCalls = 0;
async function handle(payload, upstreamImpl) {
  const fp = fingerprint(payload);
  aiMemoSweep();

  for (;;) {
    const m = aiMemo.get(fp);
    if (!m) break;
    if (m.status === 'done') return { via: 'replay', body: m.body };
    await new Promise(r => m.waiters.push(r));
  }

  const memo = { status: 'pending', type: payload.stream ? 'sse' : 'json', body: '', waiters: [], ts: Date.now() };
  aiMemo.set(fp, memo);
  const settle = (ok) => {
    if (!ok) aiMemo.delete(fp);
    memo.status = 'done';
    memo.ts = Date.now();
    memo.waiters.splice(0).forEach(w => { try { w(); } catch (e) { /* 忽略 */ } });
  };

  upstreamCalls++;
  try {
    const text = await upstreamImpl(payload);
    memo.body = text;
    settle(true);
    return { via: 'upstream', body: text };
  } catch (e) {
    settle(false);
    throw e;
  }
}

/* ---------- 断言框架 ---------- */
const out = [];
const fails = [];
function ok(name, cond, extra) {
  const line = (cond ? 'PASS  ' : 'FAIL  ') + name + (extra ? '  [' + extra + ']' : '');
  out.push(line);
  if (!cond) fails.push(name);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 用例 ---------- */
(async function main() {
  const p1 = { model: 'deepseek-chat', messages: [{ role: 'user', content: '五台山明天下雨吗' }], stream: false };
  const p2 = { model: 'deepseek-chat', messages: [{ role: 'user', content: '贡嘎怎么去' }], stream: false };

  // C1 指纹：同内容稳定，异内容区分
  ok('C1 同 payload 指纹一致', fingerprint(p1) === fingerprint({ ...p1 }));
  ok('C1 不同 messages 指纹不同', fingerprint(p1) !== fingerprint(p2));

  // C2 首次请求走上游
  const r1 = await handle(p1, async () => 'answer-A');
  ok('C2 首次请求走上游', r1.via === 'upstream' && upstreamCalls === 1, r1.via);

  // C3 已完成 → 重放，不再调上游
  const r2 = await handle(p1, async () => { throw new Error('不应被调用'); });
  ok('C3 相同指纹命中重放', r2.via === 'replay' && r2.body === 'answer-A', r2.via);
  ok('C3 重放未产生第二次上游调用', upstreamCalls === 1, 'calls=' + upstreamCalls);

  // C4 生成中并发：后到者挂起，主人完成后被唤醒
  let resolveUpstream;
  const slow = new Promise(r => { resolveUpstream = r; });
  const ownerPromise = handle(p2, () => slow);
  await sleep(10);
  let waiterStarted = false;
  const waiterPromise = handle(p2, async () => { throw new Error('不应被调用'); })
    .then(r => { waiterStarted = true; return r; });
  await sleep(30);
  ok('C4 主人未完成时等待者处于挂起', waiterStarted === false);
  ok('C4 挂起期间未新增上游调用', upstreamCalls === 2, 'calls=' + upstreamCalls);
  resolveUpstream('answer-B');
  const [ownerRes, waiterRes] = await Promise.all([ownerPromise, waiterPromise]);
  ok('C4 主人拿到上游结果', ownerRes.via === 'upstream' && ownerRes.body === 'answer-B');
  ok('C4 等待者被唤醒并重放', waiterRes.via === 'replay' && waiterRes.body === 'answer-B', waiterRes.via);

  // C5 上游失败 → 缓存清除，下一次重新走上游
  const p3 = { model: 'deepseek-chat', messages: [{ role: 'user', content: '会失败的一题' }], stream: false };
  let threw = false;
  try { await handle(p3, async () => { throw new Error('upstream 502'); }); } catch (e) { threw = true; }
  ok('C5 上游失败向上抛出', threw === true);
  ok('C5 失败后指纹不残留', !aiMemo.has(fingerprint(p3)));
  const r3 = await handle(p3, async () => 'answer-C');
  ok('C5 重试走上游并成功', r3.via === 'upstream' && r3.body === 'answer-C', r3.via);

  // C6 done 记录 10 分钟后被清理
  now += AI_MEMO_TTL + 1000;
  aiMemoSweep();
  ok('C6 超过 10 分钟的 done 被清理', !aiMemo.has(fingerprint(p1)));

  // C7 pending 超过 3 分钟：waiters 被释放，不永久悬挂
  const p4 = { model: 'deepseek-chat', messages: [{ role: 'user', content: '长期挂起的一题' }], stream: false };
  let released = false;
  const hang = new Promise(r => { resolveUpstream = r; });
  handle(p4, () => hang).catch(() => {});
  await sleep(10);
  handle(p4, async () => 'never').then(() => { released = true; }).catch(() => { released = true; });
  await sleep(20);
  now += 3 * 60 * 1000 + 1000;
  aiMemoSweep();
  await sleep(20);
  ok('C7 pending 超 3 分钟释放等待者', released === true || !aiMemo.has(fingerprint(p4)));
  resolveUpstream('late');

  // C8 容量：done 超过 60 条时只保留最近 30 条
  aiMemo.clear();
  for (let i = 0; i < 80; i++) {
    aiMemo.set('k' + i, { status: 'done', type: 'json', body: 'b' + i, waiters: [], ts: now + i });
  }
  aiMemoSweep();
  const doneCount = Array.from(aiMemo.values()).filter(v => v.status === 'done').length;
  ok('C8 容量上限触发淘汰', doneCount <= 60, 'done=' + doneCount);
  ok('C8 保留的是最新的记录', aiMemo.has('k79') && !aiMemo.has('k0'));

  Date.now = realNow;
  console.log(out.join('\n'));
  console.log('\n' + (fails.length ? 'FAILED: ' + fails.length + ' / ' + out.length : 'ALL PASS (' + out.length + ')'));
  process.exit(fails.length ? 1 : 0);
})();
