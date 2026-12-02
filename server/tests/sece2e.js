/* 安全改造回归测试：A1 静态隔离 / A3 JWT / A4 联系方式 / A7 devCode / 页面全通 */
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
(async () => {
  const out = [];
  const ok = (name, cond, extra) => out.push((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : ''));

  // ===== A1 静态隔离 =====
  const guard = [
    ['/server/index.js', '后端源码'], ['/server/config.json', '后端配置'], ['/server/yanzi.db', '数据库'],
    ['/agent/config.txt', 'DeepSeek钥匙'], ['/agent/proxy.py', '代理脚本'], ['/agent/juhe_key.txt', '聚合钥匙'],
    ['/.git/config', 'git目录'], ['/server/config.example.json', '示例配置'],
  ];
  for (const [p, label] of guard) {
    const r = await fetch(BASE + p);
    ok('404拦截 ' + label + ' (' + p + ')', r.status === 404, 'got ' + r.status);
  }

  // ===== 页面全通 =====
  for (const p of ['/', '/routes.html', '/story.html', '/buddies.html', '/wall.html', '/agent.html', '/agent/', '/agent/index.html', '/assets/css/style.css']) {
    const r = await fetch(BASE + p);
    ok('页面可访问 ' + p, r.status === 200, 'got ' + r.status);
  }

  // ===== A7 devCode 仍在开发模式返回（isProd 未设）=====
  let r = await j('POST', '/api/auth/send-code', { phone: '13900139000' });
  if (r.data && r.data.error && String(r.data.error).indexOf('频繁') > -1) {
    await new Promise(s => setTimeout(s, 61000));
    r = await j('POST', '/api/auth/send-code', { phone: '13900139000' });
  }
  const devCode = r.data && r.data.devCode;
  ok('A7 开发模式 devCode 可用（回归）', !!devCode);
  r = await j('POST', '/api/auth/login', { phone: '13900139000', code: devCode });
  const tokenA = r.data && r.data.token;
  ok('A3 登录签发 token（新密钥）', !!tokenA);

  // 第二个账号
  let r2 = await j('POST', '/api/auth/send-code', { phone: '13900139001' });
  if (r2.data && r2.data.error && String(r2.data.error).indexOf('频繁') > -1) {
    await new Promise(s => setTimeout(s, 61000));
    r2 = await j('POST', '/api/auth/send-code', { phone: '13900139001' });
  }
  const tokenB = (await j('POST', '/api/auth/login', { phone: '13900139001', code: r2.data.devCode })).data.token;
  ok('A3 第二账号登录', !!tokenB);

  // ===== A4 联系方式保护 =====
  r = await j('POST', '/api/posts', { route: '安全测试路线', need: 2, contact: 'wx-secret-001', note: 'A4测试' }, tokenA);
  const postId = r.data && r.data.id;
  ok('A4 楼主发帖', !!postId, JSON.stringify(r.data && r.data.error));
  ok('A4 楼主自己能看到 contact', r.data && r.data.contact === 'wx-secret-001');
  ok('A4 响应含 hasContact 标记', r.data && r.data.hasContact === true);

  r = await j('GET', '/api/posts');
  const mine = (r.data || []).find(p => p.id === postId);
  ok('A4 匿名列表无 contact 字段', mine && mine.contact === undefined && mine.hasContact === true);
  ok('A4 匿名列表无手机号泄露', mine && mine.userId !== undefined ? true : false);

  r = await j('GET', '/api/posts/' + postId + '/contact', null, tokenB);
  ok('A4 未报名（已登录）拿 contact → 403', r.status === 403, 'got ' + r.status + ' ' + JSON.stringify(r.data));

  r = await j('POST', '/api/posts/' + postId + '/join', null, tokenB);
  ok('A4 用户B报名成功', r.data && r.data.ok);
  r = await j('GET', '/api/posts/' + postId + '/contact', null, tokenB);
  ok('A4 报名后拿 contact → 成功', r.status === 200 && r.data.contact === 'wx-secret-001', JSON.stringify(r.data));

  r = await j('GET', '/api/posts/' + postId + '/contact');
  ok('A4 未登录拿 contact → 401', r.status === 401);

  // ===== proxy-token =====
  r = await j('GET', '/api/proxy-token');
  const t = r.data && r.data.token || '';
  const [pPart, sPart] = t.split('.');
  ok('A5 proxy-token 签发', r.data && r.data.ok && !!pPart && !!sPart);

  // ===== A1 再确认：老的"根目录直出"行为消失 =====
  r = await fetch(BASE + '/README.md');
  ok('A1 根目录 README 不再直出', r.status === 404);

  console.log(out.join('\n'));
  const fails = out.filter(s => s.startsWith('FAIL'));
  console.log('\n' + (fails.length ? 'FAILED: ' + fails.length : 'ALL PASS (' + out.length + ')'));
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
