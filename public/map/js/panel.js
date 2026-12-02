// 右侧攻略面板：三类查询 tab + 渲染 AI JSON
const TOPICS = ['tourism', 'hiking', 'mountain'];
let curTopic = 'tourism';
let curRegion = null;
let askSeq = 0;

const $body = () => document.getElementById('panelBody');
const $panel = () => document.getElementById('panel');
let autoTmr = null; // 省级后台补全的静默刷新定时器
let autoCount = 0;  // 连续自动刷新次数上限，防无限轮询

function setTopic(topic, ask = true) {
  curTopic = topic;
  $panel().dataset.topic = topic;
  document.querySelectorAll('#tabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.topic === topic);
  });
  if (ask && curRegion) askAI(curRegion);
  if (typeof updateHash === 'function') updateHash();
}

function setRegion(item) {
  curRegion = item;
  clearTimeout(autoTmr);
  autoCount = 0;
  document.getElementById('regionName').textContent = item.name;
  document.getElementById('regionLvl').textContent =
    item.level === 'country' ? 'NATIONAL' : item.level === 'province' ? 'PROVINCE' : 'CITY';
}

function setStatus(text, busy) {
  document.getElementById('statusText').textContent = text;
  document.getElementById('status').classList.toggle('busy', !!busy);
}

// ---------- 请求 ----------
async function askAI(item) {
  if (item.level === 'country') { renderIntro(); return; }
  const seq = ++askSeq;
  clearTimeout(autoTmr);
  renderSkeleton(`AI 正在撰写「${topicName(curTopic)}」攻略`);
  setStatus(`AI 生成「${topicName(curTopic)}」攻略 …`, true);
  try {
    // 父级地名：市级生成时把所属省文档加入 RAG 参考（省级列表 = 所有市之和）
    const parent = (typeof stack !== 'undefined' && stack.length > 1 && item.level !== 'province')
      ? stack[stack.length - 2].name : '';
    const data = await API.travel({
      name: item.name, adcode: item.adcode,
      level: item.terminal ? 'city' : item.level, topic: curTopic, parent
    });
    if (seq !== askSeq) return; // 已切换到别的区域/类别，丢弃过期结果
    render(data);
    setStatus(`${item.name} · ${topicName(curTopic)}${data.fromCache ? ' · 缓存命中' : ' · AI 生成'}${data.ai === false ? ' · 兜底' : ''}`);
  } catch (e) {
    if (seq !== askSeq) return;
    renderError(e.message);
    setStatus('AI 请求失败');
  }
}

// 省级后台补全：30s 后静默拉一次最新聚合结果（不打断浏览，最多连刷 5 次）
function scheduleRefresh(pending) {
  clearTimeout(autoTmr);
  if (!pending || autoCount >= 5) return;
  autoCount++;
  autoTmr = setTimeout(async () => {
    if (!curRegion || curRegion.level !== 'province' || curRegion.terminal) return;
    if (API.busy()) { scheduleRefresh(1); return; } // 用户请求进行中，推迟而不打断
    try {
      const d = await API.travel({ name: curRegion.name, adcode: curRegion.adcode, level: 'province', topic: curTopic });
      if (d && d.mode === 'province') {
        render(d);
        setStatus(`${curRegion.name} · ${topicName(curTopic)}${d.pending ? ' · 后台生成中' : ' · 全部就绪'}`);
        if (d.pending) scheduleRefresh(d.pending);
      }
    } catch (e) { /* 静默失败，等用户手动刷新 */ }
  }, 30_000);
}

function topicName(t) { return t === 'hiking' ? '徒步路线' : t === 'mountain' ? '爬山登峰' : '城市旅游'; }

// ---------- 渲染 ----------
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderSkeleton(text) {
  document.getElementById('seasonChip').hidden = true;
  $body().innerHTML = `
    <div class="loading">
      <span class="ld-ring"></span>
      <p class="ld-t">${esc(text || 'AI 正在撰写攻略')}</p>
      <span class="ld-bar"></span>
    </div>`;
}

function card(it) {
  const tags = [it.tag, it.days, it.km].filter(Boolean)
    .map((t, i) => `<span class="${i === 0 ? '' : 'n'}">${esc(t)}</span>`).join('');
  return `<article class="card" data-n="${esc(it.name)}">
    <h3>${esc(it.name)}</h3>
    ${tags ? `<div class="tags">${tags}</div>` : ''}
    ${it.tip ? `<p>${esc(it.tip)}</p>` : ''}
  </article>`;
}

function render(d) {
  if (d.mode === 'province') return renderProvince(d);

  const season = document.getElementById('seasonChip');
  if (d.bestSeason) { season.textContent = d.bestSeason; season.title = d.bestSeason; season.hidden = false; }
  else season.hidden = true;

  const cards = d.list.map(card).join('');

  const foods = (d.foodList || []).length
    ? `<div class="foods"><span class="chip"><b>美食</b></span>${d.foodList.map((f) => `<span class="chip">${esc(f)}</span>`).join('')}</div>`
    : '';

  $body().innerHTML = `
    <p class="msg">${esc(d.msg)}</p>
    ${foods}
    <div class="cards">${cards || '<div class="err">暂无数据</div>'}</div>
    ${d.travelTip ? `<div class="tipline"><b>出行提示</b>${esc(d.travelTip)}</div>` : ''}
  `;
}

/* 省级视图：按市分组展示全部下辖市的攻略（与点击单个市看到的内容严格一致） */
function renderProvince(d) {
  document.getElementById('seasonChip').hidden = true;
  const groups = (d.groups || []).map((g) => `
    <section class="citygroup" data-c="${esc(g.city)}" data-a="${esc(g.adcode)}">
      <div class="cg-head"><b>${esc(g.city)}</b><span>${(g.list || []).length} 条</span></div>
      ${(g.list || []).map(card).join('')}
    </section>`).join('');
  const total = (d.groups || []).reduce((a, g) => a + (g.list || []).length, 0);
  const pend = d.pending
    ? `<div class="pendnote">还有 <b>${d.pending}</b> 个市州的攻略正在后台生成（3 路并行），稍后自动补全。<button onclick="askAI(curRegion)">立即刷新</button></div>`
    : '';
  $body().innerHTML = `
    <p class="msg">${esc(d.msg || '')}${total ? ` · 全省共 <b>${total}</b> 条` : ''}</p>
    ${pend}
    ${groups || '<div class="err">各市州攻略正在首批生成，约半分钟后点击上方"立即刷新"。</div>'}
    ${d.travelTip ? `<div class="tipline"><b>出行提示</b>${esc(d.travelTip)}</div>` : ''}
  `;
  if (d.pending) scheduleRefresh(d.pending);
}

function renderError(msg) {
  document.getElementById('seasonChip').hidden = true;
  $body().innerHTML = `<div class="err">攻略生成失败：${esc(msg)}<br><button onclick="askAI(curRegion)">重新生成</button></div>`;
}

function renderIntro() {
  document.getElementById('seasonChip').hidden = true;
  $body().innerHTML = `
    <div class="intro">
      <p class="eyebrow">EXPEDITION · INTELLIGENT ATLAS</p>
      <h2>一眼<em>山</em>河，<br>一步旷<em>野</em>。</h2>
      <p class="lead">点击地图任意省份下钻至地市，右侧切换三类攻略：城市旅游、徒步路线、爬山登峰。内容由本地旅游知识库（RAG）与大模型共同生成，徒步数据来自真实线路记录。</p>
      <ul class="feat">
        <li><b>34 省域</b><span>全国 → 省 → 市，两级下钻自由往返</span></li>
        <li><b>RAG 知识库</b><span>长穿毕 / 冈仁波齐 / 武功山等真实路线</span></li>
        <li><b>三类攻略</b><span>城市旅游 · 徒步路线 · 爬山登峰</span></li>
      </ul>
      <p class="go">← 点击左侧地图任意省份开始探索</p>
    </div>`;
}

// tab 事件
document.querySelectorAll('#tabs button').forEach((b) => {
  b.addEventListener('click', () => setTopic(b.dataset.topic));
});

// ---------- 左侧详情抽屉 ----------
let curDetail = null;   // 当前详情数据（导出用）
let lastDetailQ = null; // 最近一次详情查询（重试用）

// 事件委托：点击右侧任意攻略卡片 → 左侧滑出详情（省级分组视图取该市的归属）
$body().addEventListener('click', (e) => {
  const el = e.target.closest('.card[data-n]');
  if (!el) return;
  const g = el.closest('.citygroup');
  openDetail(el.dataset.n, g ? g.dataset.c : curRegion.name, g ? g.dataset.a : curRegion.adcode);
});

/* 抽屉顶部对齐到品牌区/面包屑下方，避免遮住站点标题；窗口尺寸变化时重算 */
function syncDrawerTop() {
  const dr = document.getElementById('drawer');
  if (!dr) return;
  const brand = document.querySelector('.brand');
  const crumbs = document.getElementById('crumbs');
  const b = brand && brand.getBoundingClientRect();
  const c = crumbs && crumbs.getBoundingClientRect();
  let top = 96;
  if (b) top = Math.max(top, b.bottom + 14);
  if (c && c.height > 2) top = Math.max(top, c.bottom + 14);
  else if (c) top = Math.max(top, c.top + 40); /* 面包屑尚未渲染时，预留一行的高度 */
  top = Math.min(top, Math.round(window.innerHeight * 0.42)); /* 极窄横屏时兜底，避免抽屉过矮 */
  dr.style.setProperty('--drawer-top', Math.round(top) + 'px');
}
window.addEventListener('resize', syncDrawerTop);
syncDrawerTop();

async function openDetail(name, regionName, adcode) {
  lastDetailQ = { name, region: regionName, adcode };
  const dr = document.getElementById('drawer');
  syncDrawerTop();
  dr.classList.add('on');
  document.getElementById('drawerTitle').textContent = name;
  document.getElementById('drawerTag').textContent = `${topicName(curTopic)} · ${regionName}`;
  document.getElementById('drawerBody').innerHTML = `
    <div class="loading">
      <span class="ld-ring"></span>
      <p class="ld-t">AI 正在撰写该线路详情</p>
      <span class="ld-bar"></span>
    </div>`;
  curDetail = null;
  try {
    const d = await API.detail({ name, region: regionName, adcode, topic: curTopic });
    curDetail = { ...d, name, region: regionName };
    renderDetail(d);
  } catch (e) {
    document.getElementById('drawerBody').innerHTML =
      `<div class="err">详情生成失败：${esc(e.message)}<br><button onclick="retryDetail()">重新生成</button></div>`;
  }
}

function retryDetail() {
  if (lastDetailQ) openDetail(lastDetailQ.name, lastDetailQ.region, lastDetailQ.adcode);
}

function closeDrawer() {
  document.getElementById('drawer').classList.remove('on');
}

function renderDetail(d) {
  const hl = (d.highlights || []).length
    ? `<div class="d-hl">${d.highlights.map((h) => `<span class="chip">${esc(h)}</span>`).join('')}</div>`
    : '';
  const sec = (t, v) => v ? `<div class="d-sec"><h4>${t}</h4><p>${esc(v)}</p></div>` : '';
  document.getElementById('drawerBody').innerHTML = `
    ${d.intro ? `<p class="d-intro">${esc(d.intro)}</p>` : ''}
    ${hl}
    ${sec('推荐玩法 / 行程', d.plan)}
    ${sec('交通参考', d.transport)}
    ${sec('门票参考', d.ticket)}
    ${sec('最佳时间', d.season)}
    ${sec('注意事项', d.tips)}
    ${d.ai === false ? '<div class="err">以上为通用提示，点"重新生成"可获取 AI 详情。</div>' : ''}
  `;
}

/* 导出 Word 攻略（.docx）：纯前端生成，排版面向阅读（标题层级 / 1.4 倍行距 / 项目符号） */
function exportDetail() {
  if (!curDetail) return;
  const d = curDetail;
  const topic = topicName(curTopic);
  if (!window.YZDocx) { setStatus('导出模块没加载，请刷新页面再试'); return; }

  const blocks = [];
  if (d.intro) blocks.push({ type: 'h', text: '简介' }, { type: 'p', text: d.intro });
  if ((d.highlights || []).length) blocks.push({ type: 'h', text: '不可错过' }, { type: 'ul', items: d.highlights });
  const sec = (t, v) => { if (v) blocks.push({ type: 'h', text: t }, { type: 'p', text: v }); };
  sec('推荐玩法 / 行程', d.plan);
  sec('交通参考', d.transport);
  sec('门票参考', d.ticket);
  sec('最佳时间', d.season);
  sec('注意事项', d.tips);
  blocks.push({ type: 'hr' }, { type: 'note', text: '获取更多线路：燕子户外 · 山河舆图（yangzioutdoor）' });

  const blob = YZDocx.build({
    title: `${d.name} · ${topic}攻略`,
    meta: [`${d.region} · 燕子户外 · 山河舆图`, '由本地旅游知识库（RAG）与大模型共同生成 · 仅供参考'],
    blocks
  });

  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${d.name}-${d.region}-${topic}攻略.docx`.replace(/[\\/:*?"<>|]/g, '');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  setStatus('已导出 Word 攻略');
}

document.getElementById('drawerClose').addEventListener('click', closeDrawer);
document.getElementById('drawerExport').addEventListener('click', exportDetail);
document.getElementById('drawerPoster').addEventListener('click', () => {
  if (window.Poster) Poster.fromDetail();
});

// 移动端折叠面板
const foldBtn = document.getElementById('foldBtn');
if (foldBtn) foldBtn.addEventListener('click', () => {
  const folded = $panel().classList.toggle('folded');
  foldBtn.textContent = folded ? '▴' : '▾';
});

// 页脚引擎名跟随 /map-api/health 实际配置，换模型不再名实不符
fetch('/map-api/health').then((r) => r.json()).then((d) => {
  if (d && d.engine && d.engine !== 'none') {
    document.getElementById('footEngine').textContent = String(d.engine).toUpperCase();
  }
}).catch(() => {});

renderIntro();

