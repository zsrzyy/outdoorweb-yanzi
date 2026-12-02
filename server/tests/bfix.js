/* B1–B14 功能缺陷修复回归：取消报名/名单/倒挂校验/分页/举报敏感词频控/真回声/昵称盖戳/统计/AI中继参数校验 */
const BASE = 'http://localhost:3000';
async function j(method, path, body, token) {
  const r = await fetch(BASE + path, {
    method,
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { 'Authorization': 'Bearer ' + token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await r.json(); } catch (e) {}
  return { status: r.status, data };
}
async function login(phone) {
  let r = await j('POST', '/api/auth/send-code', { phone });
  if (r.data && r.data.error && String(r.data.error).indexOf('频繁') > -1) {
    await new Promise(s => setTimeout(s, 61000));
    r = await j('POST', '/api/auth/send-code', { phone });
  }
  const code = r.data && r.data.devCode;
  if (!code) throw new Error('login failed: ' + JSON.stringify(r.data));
  return (await j('POST', '/api/auth/login', { phone, code })).data.token;
}
(async () => {
  const out = [];
  const ok = (name, cond, extra) => out.push((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : ''));

  const tokenA = await login('13900139002');
  const tokenB = await login('13900139003');
  const tokenC = await login('13900139004');
  ok('登录 A/B/C', !!tokenA && !!tokenB && !!tokenC);

  // ===== B14 昵称服务端盖戳 =====
  let r = await j('PATCH', '/api/me', { nick: '山鹰' }, tokenA);
  ok('B14 PATCH 昵称成功', r.status === 200 && r.data.nick_name === '山鹰', JSON.stringify(r.data));
  r = await j('GET', '/api/me', null, tokenA);
  ok('B14 GET /api/me 带昵称', r.data && r.data.nick_name === '山鹰', JSON.stringify(r.data && r.data.nick_name));
  r = await j('POST', '/api/posts', { route: 'B系列回归线', need: 3, contact: 'wx-bfix', note: 'B14测试', nick: '冒充大V' }, tokenA);
  const postId = r.data && r.data.id;
  ok('B14 发帖时客户端假昵称被忽略', r.status === 200 && r.data.nick === '山鹰', 'got nick=' + JSON.stringify(r.data && r.data.nick));
  r = await j('POST', '/api/messages', { text: 'B14 留言署名测试', nick: '冒充者' }, tokenB);
  const msgId = r.data && r.data.id;
  const bStamp = r.data && r.data.nick;
  ok('B14 留言客户端假昵称被忽略', r.status === 200 && typeof bStamp === 'string' && bStamp !== '冒充者' && bStamp.indexOf('旅人') === 0, 'got nick=' + JSON.stringify(bStamp));
  r = await j('PATCH', '/api/me', { nick: '鹰' }, tokenA);
  ok('B14 昵称太短 → 400', r.status === 400);
  r = await j('PATCH', '/api/me', { nick: '一二三四五六七八九十一二三四五六七' }, tokenA);
  ok('B14 昵称太长 → 400', r.status === 400);
  r = await j('PATCH', '/api/me', { nick: '刷单接单' }, tokenA);
  ok('B14 昵称敏感词 → 400', r.status === 400);

  // ===== B1 取消报名 =====
  r = await j('POST', '/api/posts/' + postId + '/join', null, tokenB);
  ok('B1 报名成功 joined=1', r.data && r.data.joined === 1, JSON.stringify(r.data));
  r = await j('DELETE', '/api/posts/' + postId + '/join', null, tokenB);
  ok('B1 取消报名 joined 回 0', r.status === 200 && r.data.joined === 0, JSON.stringify(r.data));
  r = await j('DELETE', '/api/posts/' + postId + '/join', null, tokenB);
  ok('B1 未报名再取消 → 400', r.status === 400, 'got ' + r.status);
  r = await j('DELETE', '/api/posts/' + postId + '/join', null, tokenA);
  ok('B1 楼主取消自己的报名 → 400', r.status === 400, 'got ' + r.status);
  r = await j('DELETE', '/api/posts/999999/join', null, tokenB);
  ok('B1 帖子不存在 → 404', r.status === 404, 'got ' + r.status);

  // ===== B3 编辑人数倒挂（B、C 都报名 joined=2，把 need 改成 1 应被拦）=====
  r = await j('POST', '/api/posts/' + postId + '/join', null, tokenB);
  ok('B3 前置：B 重新报名', r.data && r.data.joined === 1);
  r = await j('POST', '/api/posts/' + postId + '/join', null, tokenC);
  ok('B3 前置：C 报名 joined=2', r.data && r.data.joined === 2);
  r = await j('PUT', '/api/posts/' + postId, { route: 'B系列回归线', need: 1, contact: 'wx-bfix', note: '倒挂测试' }, tokenA);
  ok('B3 还缺人数 < 已报名 → 400', r.status === 400, 'got ' + r.status + ' ' + JSON.stringify(r.data));
  r = await j('PUT', '/api/posts/' + postId, { route: 'B系列回归线改', need: 3, contact: 'wx-bfix', note: '正常编辑' }, tokenA);
  ok('B3 正常编辑仍可用', r.status === 200 && r.data.route === 'B系列回归线改');

  // ===== B2 报名名单（帖主可见）=====
  r = await j('GET', '/api/posts/' + postId + '/joins', null, tokenA);
  ok('B2 帖主看名单 → 200', r.status === 200 && r.data.total >= 1 && Array.isArray(r.data.rows) && r.data.rows.length >= 1, JSON.stringify(r.data && r.data.total));
  ok('B2 名单手机号已掩码', (r.data.rows[0].phone || '').indexOf('*') > -1, r.data.rows[0].phone);
  r = await j('GET', '/api/posts/' + postId + '/joins', null, tokenB);
  ok('B2 非帖主看名单 → 403', r.status === 403, 'got ' + r.status);
  r = await j('GET', '/api/posts/' + postId + '/joins');
  ok('B2 未登录看名单 → 401', r.status === 401, 'got ' + r.status);

  // ===== B5 敏感词 =====
  r = await j('POST', '/api/posts', { route: '敏感词线', need: 2, contact: 'x', note: '加VX刷单立赚' }, tokenB);
  ok('B5 发帖敏感词 → 400', r.status === 400, JSON.stringify(r.data));
  r = await j('POST', '/api/messages', { text: '赌博博彩速来' }, tokenA);
  ok('B5 留言敏感词 → 400', r.status === 400, 'got ' + r.status);
  //（注意：该请求在频控计数前被拒，不影响后续）

  // ===== B6 回声真计数 =====
  r = await j('GET', '/api/messages');
  const list = Array.isArray(r.data) ? r.data : (r.data && r.data.rows) || [];
  const target = list.find(m => m.id && m.id !== msgId) || list[0];
  ok('B6 前置：拿到留言 id', !!target && target.echo !== undefined, 'id=' + target.id + ' echo=' + target.echo);
  const device = 'e2e' + Date.now().toString(36) + 'dev1';
  r = await j('POST', '/api/messages/' + target.id + '/echo', { device, on: true });
  const c1 = r.data && r.data.count;
  ok('B6 点心心 count+1', r.status === 200 && c1 === target.echo + 1, 'before=' + target.echo + ' after=' + c1);
  r = await j('POST', '/api/messages/' + target.id + '/echo', { device, on: true });
  ok('B6 同设备重复点计数不变', r.data && r.data.count === c1, 'got ' + (r.data && r.data.count));
  r = await j('POST', '/api/messages/' + target.id + '/echo', { device, on: false });
  ok('B6 取消回声 count-1', r.data && r.data.count === c1 - 1, 'got ' + (r.data && r.data.count));
  r = await j('POST', '/api/messages/' + target.id + '/echo', { device: 'bad dev!!', on: true });
  ok('B6 非法 device → 400', r.status === 400, 'got ' + r.status);

  // ===== B5 举报 =====
  r = await j('POST', '/api/report', { type: 'post', id: postId }, tokenB);
  ok('B5 举报成功', r.status === 200 && r.data.ok, JSON.stringify(r.data));
  await new Promise(s => setTimeout(s, 5100)); /* 举报最小间隔 5s */
  r = await j('POST', '/api/report', { type: 'post', id: postId }, tokenB);
  ok('B5 重复举报 → dup', r.status === 200 && r.data.dup === true, JSON.stringify(r.data));
  r = await j('POST', '/api/report', { type: 'hack', id: postId }, tokenB);
  ok('B5 非法举报类型 → 400', r.status === 400, 'got ' + r.status);
  r = await j('POST', '/api/report', { type: 'post', id: postId });
  ok('B5 未登录举报 → 401', r.status === 401, 'got ' + r.status);

  // ===== B4 分页 =====
  r = await j('GET', '/api/posts?offset=0&limit=2');
  ok('B4 帖子分页结构 {rows,total,offset,limit}', r.data && Array.isArray(r.data.rows) && typeof r.data.total === 'number' && r.data.limit === 2, 'total=' + (r.data && r.data.total));
  ok('B4 rows 长度受 limit 限制', r.data.rows.length <= 2, 'len=' + r.data.rows.length);
  r = await j('GET', '/api/posts');
  ok('B4 不带参数仍返回全量数组（兼容旧调用）', Array.isArray(r.data), 'len=' + (r.data && r.data.length));
  r = await j('GET', '/api/messages?offset=0&limit=3');
  ok('B4 留言分页结构', r.data && Array.isArray(r.data.rows) && typeof r.data.total === 'number', 'total=' + (r.data && r.data.total));
  r = await j('GET', '/api/posts?offset=0&limit=500');
  ok('B4 limit 超上限被钳到 100', r.data && r.data.limit === 100, 'limit=' + (r.data && r.data.limit));

  // ===== /api/me/stats =====
  r = await j('GET', '/api/me/stats', null, tokenA);
  ok('统计 stats 数字齐全', r.status === 200 && typeof r.data.notes === 'number' && typeof r.data.posts === 'number' && typeof r.data.joins === 'number', JSON.stringify(r.data));

  // ===== B10 AI 中继参数校验（200 连通已单独验证）=====
  r = await j('POST', '/api/ai/chat', { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] });
  ok('B10 不支持的模型 → 400', r.status === 400, 'got ' + r.status + ' ' + JSON.stringify(r.data));
  await new Promise(s => setTimeout(s, 3100)); /* AI 每 IP 最小间隔 3s */
  r = await j('POST', '/api/ai/chat', { model: 'deepseek-flash', messages: [] });
  ok('B10 空 messages → 400', r.status === 400, 'got ' + r.status);

  // ===== B5 留言频控（放最后，等待冷却后验证）=====
  await new Promise(s => setTimeout(s, 15200)); /* B 上次留言在 15s 窗口内，先等冷却 */
  r = await j('POST', '/api/messages', { text: '频控第一条' }, tokenB);
  const firstOk = r.status === 200;
  r = await j('POST', '/api/messages', { text: '频控第二条' }, tokenB);
  ok('B5 留言 15s 频控 → 429', firstOk && r.status === 429, 'first=' + firstOk + ' second=' + r.status);

  console.log(out.join('\n'));
  const fails = out.filter(s => s.startsWith('FAIL'));
  console.log('\n' + (fails.length ? 'FAILED: ' + fails.length : 'ALL PASS (' + out.length + ')'));
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
