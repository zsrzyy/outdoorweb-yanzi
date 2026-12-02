// 地图下钻：全国 -> 省 -> 市，面包屑栈驱动，空白点击 / Esc 返回上一级
let chart;
const stack = [{ adcode: '100000', name: '全国', level: 'country' }];
const geoCache = {};
const LEVEL_CN = { country: '国家级', province: '省级', city: '市级' };
const LEVEL_EN = { country: 'NATIONAL', province: 'PROVINCE', city: 'CITY' };
// 直辖市 / 港澳台：省级点击即到末级（地图照常显示区县，但不再对"东城区"这类区发起 AI 查询）
const TERMINAL = /^(11|12|31|50|71|81|82)0000$/;

function hashValue(adcode) { // 稳定伪随机值，制造地图区域明暗层次
  return String(adcode).split('').reduce((a, c) => a + (+c || 0), 0) % 6;
}

function layoutCenter() {
  // 桌面端：全国视图（面板隐藏）居中偏下更有仪式感；下钻后地图移向页面正中，面板以玻璃悬浮其上
  if (window.innerWidth <= 1100) return ['50%', '32%'];
  const lvl = stack[stack.length - 1].level;
  return ['50%', lvl === 'country' ? '54%' : '50%'];
}

function layoutSize(level) {
  return level === 'city' ? '52%' : level === 'province' ? '92%' : '98%';
}

/* 布局缓动：下钻/切市时地图中心与缩放都平滑过渡，与面板滑入同步（面板让位、地图跟随） */
let curLayout = null; // 当前展示中的布局 { cx, cy, s }（百分比数值）

function layoutSizeNum(level) {
  return level === 'city' ? 52 : level === 'province' ? 92 : 98;
}

/* --- 区域真实起点计算：让新地图从"该区域在上级视图中的位置和大小"开始放大 --- */
function coordBbox(coords) { // 递归遍历 Polygon/MultiPolygon 坐标，返回 [minLon,minLat,maxLon,maxLat]
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  (function walk(c) {
    if (typeof c[0] === 'number') {
      if (c[0] < b[0]) b[0] = c[0];
      if (c[1] < b[1]) b[1] = c[1];
      if (c[0] > b[2]) b[2] = c[0];
      if (c[1] > b[3]) b[3] = c[1];
    } else for (let i = 0; i < c.length; i++) walk(c[i]);
  })(coords);
  return b;
}

function regionStartLayout(parentGeo, adcode, fromLayout, reverse) {
  // reverse=false（下钻）：返回该区域在上级地图当前布局中的中心/尺寸（视口百分比）
  // reverse=true（返回）：从"当前区域占满视口"的放大态缩回，保持反向视觉连续
  try {
    if (!parentGeo || !parentGeo.features || !chart) return null;
    const AS = 0.75; // ECharts geo 默认 aspectScale（经度视觉压缩）
    const pct = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const f = parentGeo.features.find((x) => x.properties && String(x.properties.adcode) === String(adcode));
    if (!f || !f.geometry) return null;
    const rb = coordBbox(f.geometry.coordinates);
    const pb = [Infinity, Infinity, -Infinity, -Infinity];
    parentGeo.features.forEach((x) => {
      if (!x.geometry) return;
      const b = coordBbox(x.geometry.coordinates);
      if (b[0] < pb[0]) pb[0] = b[0];
      if (b[1] < pb[1]) pb[1] = b[1];
      if (b[2] > pb[2]) pb[2] = b[2];
      if (b[3] > pb[3]) pb[3] = b[3];
    });
    const pW = Math.max((pb[2] - pb[0]) * AS, 1e-6), pH = Math.max(pb[3] - pb[1], 1e-6);
    const pMax = Math.max(pW, pH);
    const rMax = Math.max((rb[2] - rb[0]) * AS, rb[3] - rb[1]);
    if (!(rMax > 0)) return null;
    const frac = rMax / pMax;
    if (reverse) {
      return { cx: fromLayout.cx, cy: fromLayout.cy, s: pct(fromLayout.s / frac, 100, 340) };
    }
    const minDim = Math.min(chart.getWidth(), chart.getHeight()) || 800;
    const px = fromLayout.s / 100 * minDim; // 上级地图最大维的像素长度
    const drawnW = pW >= pH ? px : px * pW / pH;
    const drawnH = pW >= pH ? px * pH / pW : px;
    const dxPx = ((rb[0] + rb[2]) / 2 - (pb[0] + pb[2]) / 2) * AS / pW * drawnW;
    const dyPx = -((rb[1] + rb[3]) / 2 - (pb[1] + pb[3]) / 2) / pH * drawnH;
    return {
      cx: pct(fromLayout.cx + dxPx / chart.getWidth() * 100, 8, 92),
      cy: pct(fromLayout.cy + dyPx / chart.getHeight() * 100, 8, 92),
      s: pct(frac * fromLayout.s, 12, 78)
    };
  } catch (e) { return null; }
}

function tweenLayout(from, to, dur) {
  const t0 = performance.now();
  function step(t) {
    const k = Math.min(1, (t - t0) / dur);
    // easeInOutCubic：起步缓、中途加速、落位缓，电影感推近
    const e = k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    curLayout = {
      cx: from.cx + (to.cx - from.cx) * e,
      cy: from.cy + (to.cy - from.cy) * e,
      s: from.s + (to.s - from.s) * e
    };
    // merge 更新：不重置 roam
    chart.setOption({
      series: [{
        layoutCenter: [curLayout.cx.toFixed(2) + '%', curLayout.cy.toFixed(2) + '%'],
        layoutSize: curLayout.s.toFixed(2) + '%'
      }]
    });
    if (k < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// 从 geojson 特征里反查地名（用于 hash 深链还原层级）
function findName(geo, adcode) {
  if (!geo || !geo.features) return '';
  const f = geo.features.find((x) => x.properties && String(x.properties.adcode) === String(adcode));
  return f ? f.properties.name : '';
}

function updateHash() {
  const parts = stack.slice(1).map((s) => s.adcode);
  if (stack.length > 1) parts.push(curTopic);
  /* 注意：本页有 <base href="/map/">，相对路径 '#xxx' 会按 base 解析成
     '/map/#xxx'，把整条路径重写（原来 landing 后 URL 变成 /map/#）。
     这里用绝对路径 + 保留原 pathname，确保 URL 形态与其它页面一致。
     全国视图（无下钻层级）时不留空 '#'，避免出现 /map/# 这种空壳 URL。 */
  const url = parts.length ? location.pathname + '#' + parts.join('/') : location.pathname;
  history.replaceState(null, '', url);
}

// 启动：先全国，若有 hash 深链则逐级还原（可分享指定省/市/攻略类别）
// 面包屑只在地图加载成功后压栈，坏链接（如 #999999）不残留脏面包屑
async function boot() {
  const initial = decodeURIComponent(location.hash || ''); // 先保存，show() 会重写 hash
  await show(stack[0], false);
  const parts = (initial.replace(/^#\/?/, '') || '')
    .split('/').filter((x) => /^\d{1,6}$/.test(x) || TOPICS.includes(x));
  if (parts[0] && /^\d+$/.test(parts[0])) {
    // 名称兜底：市级 adcode 不在全国表里，向所属省的 full 表反查（否则面包屑/标题显示成数字）
    let nm = findName(geoCache['100000_f'], parts[0]);
    if (!nm && /^\d{6}$/.test(parts[0]) && !/0000$/.test(parts[0])) {
      try {
        const parentKey = parts[0].slice(0, 2) + '0000_f';
        if (!geoCache[parentKey]) geoCache[parentKey] = await API.geo(parts[0].slice(0, 2) + '0000', true);
        nm = findName(geoCache[parentKey], parts[0]);
      } catch (e) { /* 反查失败就用 adcode 兜底 */ }
    }
    const p = { adcode: parts[0], name: nm || parts[0], level: 'province' };
    if (TERMINAL.test(p.adcode)) p.terminal = true;
    if (await show(p, false)) {
      stack.push(p);
      if (parts[1] && /^\d+$/.test(parts[1]) && !p.terminal) {
        const c = { adcode: parts[1], name: findName(geoCache[parts[0] + '_f'], parts[1]) || parts[1], level: 'city' };
        if (await show(c, false)) stack.push(c);
      }
    }
  }
  if (TOPICS.includes(parts[parts.length - 1])) setTopic(parts[parts.length - 1], false);
  updateHash(); // 依据实际压栈结果重写 hash，清掉无效深链
  askAI(stack[stack.length - 1]);
}

// 渲染某一级地图；ask=false 时只切图不重新请求 AI（用于 resize）；返回是否成功
async function show(item, ask = true) {
  const { adcode, name, level } = item;
  setStatus(`加载地图 · ${name}`, true);
  try {
    // DataV 无台湾县级边界（710000_full 不存在），台湾作为末级用省轮廓即可
    const full = level !== 'city' && adcode !== '710000';
    const key = adcode + (full ? '_f' : '');
    if (!geoCache[key]) geoCache[key] = await API.geo(adcode, full);
    const geo = geoCache[key];

    echarts.registerMap('m_' + key, geo);
    const regions = geo.features
      .filter((f) => f.properties && f.properties.name && f.properties.adcode)
      .map((f) => ({ name: f.properties.name, adcode: String(f.properties.adcode), value: hashValue(f.properties.adcode) }));

    chart.setOption({
      series: [{
        type: 'map', map: 'm_' + key, roam: true, selectedMode: false,
        layoutCenter: [curLayout ? curLayout.cx + '%' : layoutCenter()[0], curLayout ? curLayout.cy + '%' : layoutCenter()[1]],
        layoutSize: (curLayout ? curLayout.s : layoutSizeNum(level)) + '%',
        scaleLimit: { min: 0.7, max: 6 },
        data: regions,
        label: {
          show: true, color: level === 'country' ? 'rgba(236,229,214,.52)' : 'rgba(236,229,214,.58)',
          fontSize: level === 'country' ? 11 : 10.5,
          fontFamily: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif'
        },
        labelLayout: { hideOverlap: true },
        itemStyle: { borderColor: 'rgba(233,226,210,.17)', borderWidth: 0.7 },
        emphasis: {
          label: { color: '#FFF4E8', fontWeight: 700 },
          itemStyle: {
            areaColor: '#E8703A', borderColor: '#FFD3B3', borderWidth: 1.2,
            shadowColor: 'rgba(232,112,58,.5)', shadowBlur: 22
          }
        }
      }],
      visualMap: {
        show: false, min: 0, max: 5, seriesIndex: 0,
        inRange: { color: ['#0E120D', '#121810', '#151D12', '#182315', '#1B2916', '#1F2F19'] }
      },
      tooltip: {
        trigger: 'item', className: 'maptip', borderWidth: 1, transitionDuration: .15,
        backgroundColor: 'rgba(10,13,10,.95)', borderColor: 'rgba(232,112,58,.45)',
        borderRadius: 12, padding: [10, 15],
        textStyle: { color: '#EFE8DC', fontSize: 12 },
        extraCssText: 'box-shadow: 0 14px 38px rgba(0,0,0,.55);',
        formatter: (p) => {
          if (!p.data) return '';
          const deepest = stack.length >= 3 || stack[stack.length - 1].terminal;
          return `${p.name}<span class="t2">ADCODE ${p.data.adcode} · ${deepest ? '已是最深层级' : '点击下钻'}</span>`;
        }
      }
    }, true); // notMerge：全量替换，重置 roam 拖拽/缩放残留，防止地图被平移出视野

    // 布局缓动：新地图从"该区域在上级视图中的真实位置与大小"起步，逐渐放大并滑向页面中心
    const lc = layoutCenter();
    const target = { cx: parseFloat(lc[0]), cy: parseFloat(lc[1]), s: layoutSizeNum(level) };
    const prev = curLayout || target;
    let start = null;
    if (curLayout) {
      if (level === 'province' || level === 'city') {
        // 上级地图：省的上级是全国，市的上级是所在省
        const pk = level === 'province' ? '100000_f' : stack[stack.length - 2].adcode + '_f';
        if (geoCache[pk]) start = regionStartLayout(geoCache[pk], adcode, prev, false);
      } else if (level === 'country' && stack.length >= 2) {
        // 返回全国：从"当前省占满视口"的放大态缩回（反向连续）
        start = regionStartLayout(geoCache['100000_f'], stack[stack.length - 2].adcode, prev, true);
      }
    }
    if (!start) start = { cx: prev.cx, cy: prev.cy, s: level === 'province' ? 34 : level === 'city' ? 22 : 148 };
    const changed = start.cx !== target.cx || start.cy !== target.cy || start.s !== target.s;
    if (changed) {
      // 首帧以起步布局渲染 + 画布快速淡入，掩盖换图瞬间的突变
      const dom = chart.getDom();
      dom.style.transition = 'none';
      dom.style.opacity = '0';
      void dom.offsetWidth; // 提交起点样式，确保淡入真的发生
      curLayout = { cx: start.cx, cy: start.cy, s: start.s };
      chart.setOption({
        series: [{
          layoutCenter: [curLayout.cx + '%', curLayout.cy + '%'],
          layoutSize: curLayout.s + '%'
        }]
      });
      requestAnimationFrame(() => {
        dom.style.transition = 'opacity .45s ease';
        dom.style.opacity = '1';
      });
      tweenLayout(curLayout, target, 1250);
    } else {
      curLayout = target;
    }

    renderCrumbs();
    setRegion(item);
    updateHash();
    // 面板跟随层级：点击省份下钻才滑入，回到全国视图自动收起
    document.getElementById('panel').classList.toggle('on', level !== 'country');
    setStatus(`${LEVEL_CN[level]} · ADCODE ${adcode}`);
    if (ask) askAI(item);
    return true;
  } catch (e) {
    setStatus('地图加载失败 · ' + e.message);
    return false;
  }
}

let mapBusy = false; // 地图切换进行中锁：忽略新点击/返回，防快速连点导致层级错乱（如 全国/四川/云南）

async function drillDown(item) {
  if (mapBusy || stack.length >= 3) return;
  if (stack.length > 1 && stack[stack.length - 1].terminal) return; // 直辖市/港澳台已是末级
  const node = { adcode: item.adcode, name: item.name, level: stack.length === 1 ? 'province' : 'city' };
  if (node.level === 'province' && TERMINAL.test(node.adcode)) node.terminal = true;
  stack.push(node);
  mapBusy = true;
  const ok = await show(node);
  mapBusy = false;
  if (!ok) { stack.pop(); renderCrumbs(); } // 加载失败回退，面包屑不留脏项
}

function jumpTo(i) {
  if (mapBusy || i === stack.length - 1) return;
  stack.length = i + 1;
  mapBusy = true;
  show(stack[stack.length - 1]).finally(() => { mapBusy = false; renderCrumbs(); });
}

function goBack() {
  if (stack.length > 1) jumpTo(stack.length - 2);
}

function renderCrumbs() {
  const el = document.getElementById('crumbs');
  el.innerHTML = '';
  stack.forEach((s, i) => {
    if (i > 0) {
      const sep = document.createElement('span');
      sep.className = 'sep'; sep.textContent = '›';
      el.appendChild(sep);
    }
    const b = document.createElement('button');
    b.textContent = s.name;
    if (i === stack.length - 1) b.className = 'cur';
    b.onclick = () => jumpTo(i);
    el.appendChild(b);
  });
}

function bindMapEvents() {
  // 拖拽地图后松手不应误触"点击"：记录按下位置，移动超过 6px 视为拖拽
  let downXY = null;
  const dragged = (e) => downXY && Math.hypot(e.offsetX - downXY[0], e.offsetY - downXY[1]) > 6;
  chart.getZr().on('mousedown', (e) => { downXY = [e.offsetX, e.offsetY]; });
  chart.on('click', (params) => {
    if (params.componentType !== 'series' || !params.data || !params.data.adcode) return;
    document.getElementById('hint').classList.add('hide');
    drillDown(params.data);
  });
  chart.getZr().on('click', (e) => {
    if (e.target || dragged(e)) return; // 点在系列上或拖拽地图，都不算"点空白"
    // 空白点击只收起左侧详情抽屉，绝不改变地图层级（返回走 Esc / 面包屑）
    const dr = document.getElementById('drawer');
    if (dr && dr.classList.contains('on')) dr.classList.remove('on');
  });
}

/* ---------- 滚轮温和缩放 ----------
   内置 roam 滚轮缩放步幅太大，一滚地图就跑远。这里在捕获阶段截走 wheel
   事件，改为每档约 ±4.5% 的缓步缩放，并以光标为锚点（指哪缩哪）；
   roam 保持 true，拖拽平移与触屏双指捏合不受影响。 */
function bindGentleWheel() {
  const mapDom = chart.getDom();
  mapDom.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (mapBusy) return;
    const opt = chart.getOption();
    const s = opt && opt.series && opt.series[0];
    if (!s) return;
    const z0 = s.zoom || 1;
    const lim = s.scaleLimit || {};
    const zmin = lim.min || 0.7, zmax = lim.max || 6;
    const d = ev.deltaY || 0;
    if (!d) return;
    // 指数映射：鼠标一档 deltaY≈100 → 约 4.5%，触控板小步长同样自然
    const step = Math.min(1.10, Math.max(0.91, Math.exp(Math.abs(d) * 0.00045)));
    const z1 = d < 0 ? Math.min(zmax, z0 * step) : Math.max(zmin, z0 / step);
    if (Math.abs(z1 - z0) < 1e-9) return;
    const patch = { zoom: z1 };
    try {
      // 像素 → 地理坐标：map 系列用自身坐标系取（内部 geo 不在组件表里，geoIndex 会抛错）
      const px2geo = (p) => {
        try {
          const g = chart.convertFromPixel({ seriesIndex: 0 }, p);
          if (g && isFinite(g[0]) && isFinite(g[1])) return g;
        } catch (err) {}
        try {
          const g = chart.convertFromPixel({ geoIndex: 0 }, p);
          if (g && isFinite(g[0]) && isFinite(g[1])) return g;
        } catch (err) {}
        return null;
      };
      const rect = mapDom.getBoundingClientRect();
      const px = [ev.clientX - rect.left, ev.clientY - rect.top];
      const g0 = px2geo(px);
      if (g0) {
        const c0 = (Array.isArray(s.center) && isFinite(s.center[0])) ? s.center
          : px2geo([
            chart.getWidth() * parseFloat(s.layoutCenter[0]) / 100,
            chart.getHeight() * parseFloat(s.layoutCenter[1]) / 100
          ]);
        if (c0) {
          // 缩放后光标下的地理坐标不动：c1 = g0 - (g0 - c0)·z0/z1
          patch.center = [g0[0] - (g0[0] - c0[0]) * z0 / z1, g0[1] - (g0[1] - c0[1]) * z0 / z1];
        }
      }
    } catch (err) { /* 锚点取不到就围绕当前中心缩放 */ }
    chart.setOption({ series: [patch] });
  }, { passive: false, capture: true });
}

function initMap() {
  chart = echarts.init(document.getElementById('map'), null, { renderer: 'canvas' });
  bindMapEvents();
  bindGentleWheel();
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const dr = document.getElementById('drawer');
    if (dr && dr.classList.contains('on')) { dr.classList.remove('on'); return; } // Esc 先关详情抽屉
    goBack();
  });

  let t;
  let wide = window.innerWidth > 1100; // 记录布局模式，仅跨断点才重建地图
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      chart.resize(); // 普通缩放窗口只重排，保留当前缩放/平移视图
      const w = window.innerWidth > 1100;
      if (w !== wide) { wide = w; show(stack[stack.length - 1], false); }
    }, 250);
  });

  boot();
}

// 等全部脚本就绪再初始化（setStatus/setRegion 定义在 panel.js）
if (document.readyState === 'complete') initMap();
else window.addEventListener('load', initMap);
