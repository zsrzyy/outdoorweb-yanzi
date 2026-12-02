// 分享海报：纯前端 Canvas 绘制 + 隐藏 ECharts 地图快照，零后端依赖、零 AI 调用
// 入口：详情抽屉「生成海报」→ Poster.fromDetail()
// 桌面端直接下载 PNG；手机（含微信内置浏览器）弹大图层提示长按保存
window.Poster = (function () {
  'use strict';

  const W = 750, H = 1000; // 3:4 竖版，朋友圈友好
  const ACC = '#E8703A';          // 站点主橙
  const BRIGHT = '#FF9A5F';       // 亮橙（--acc-bright）
  const CREAM = '#F5EAD9';        // 米白正文
  const SERIF = '"Noto Serif SC","Source Han Serif SC","Songti SC","STSong","SimSun",serif';
  const SANS = '"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
  let busy = false;

  // ---------- 小工具 ----------
  function rr(ctx, x, y, w, h, r) { // 圆角矩形路径
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function ellipsis(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }

  // 与 map.js coordBbox 同一套包围盒数学（递归 Polygon/MultiPolygon）
  function geoBbox(coords) {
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

  function geoWholeBbox(geo) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    geo.features.forEach((f) => {
      if (!f.geometry) return;
      const x = geoBbox(f.geometry.coordinates);
      if (x[0] < b[0]) b[0] = x[0];
      if (x[1] < b[1]) b[1] = x[1];
      if (x[2] > b[2]) b[2] = x[2];
      if (x[3] > b[3]) b[3] = x[3];
    });
    return b;
  }

  function loadImg(src) {
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => res(null);
      img.src = src;
    });
  }

  function isTouch() {
    return (navigator.maxTouchPoints || 0) > 0 && Math.min(screen.width, screen.height) <= 860;
  }

  function topicLabel() {
    try { return topicName(curTopic); } catch (e) { return '旅行攻略'; }
  }

  // 标题里出现的区域短名做成橙色强调（如「稻城亚丁」里的「亚丁」）
  function accentOf(title, region) {
    const short = String(region || '').replace(/(省|市|自治区|自治州|特别行政区|地区|盟|旗)/g, '');
    if (short.length >= 2 && title.includes(short)) return short;
    return '';
  }

  // ---------- 地图快照：隐藏 ECharts 实例渲染线路所在省，高亮所属市 ----------
  async function snapshot(adcode, regionName, points) {
    let c = null, div = null;
    try {
      const ac = String(adcode || '').padStart(6, '0');
      if (!/^\d{6}$/.test(ac) || typeof echarts === 'undefined') return null;
      const pAdcode = /0000$/.test(ac) ? ac : ac.slice(0, 2) + '0000';
      const full = pAdcode !== '710000'; // 台湾无县级边界，用省轮廓
      const key = pAdcode + (full ? '_f' : '');
      let geo = (typeof geoCache !== 'undefined' && geoCache[key]) ? geoCache[key] : null;
      if (!geo) geo = await API.geo(pAdcode, full);
      if (typeof geoCache !== 'undefined') geoCache[key] = geo;
      const mapName = 'poster_' + key;
      echarts.registerMap(mapName, geo);

      const feats = geo.features.filter((f) => f.properties && f.properties.name);
      const feat = feats.find((f) => f.properties.name === regionName)
        || feats.find((f) => f.properties.name.includes(regionName) || regionName.includes(f.properties.name));

      // 点位：详情自带 points（供日后地图联动复用）→ 否则退化为区域质心（不画 pin，避免压住区域标签）
      let pts = [], external = false;
      if (Array.isArray(points) && points.length) {
        const wb = geoWholeBbox(geo);
        pts = points.filter((p) => p && Array.isArray(p.g)
          && p.g[0] >= wb[0] && p.g[0] <= wb[2] && p.g[1] >= wb[1] && p.g[1] <= wb[3]).slice(0, 8);
        external = pts.length > 0;
      }
      if (!pts.length) {
        const fb = (feat && feat.geometry) ? geoBbox(feat.geometry.coordinates) : geoWholeBbox(geo);
        if (fb[2] > fb[0] && fb[3] > fb[1]) {
          pts = [{ n: regionName, g: [(fb[0] + fb[2]) / 2, (fb[1] + fb[3]) / 2] }];
        }
      }

      div = document.createElement('div');
      div.style.cssText = 'position:fixed;left:-9999px;top:0;width:640px;height:340px;';
      document.body.appendChild(div);
      c = echarts.init(div, null, { renderer: 'canvas' });
      const opt = {
        geo: {
          map: mapName, roam: false,
          layoutCenter: ['50%', '50%'], layoutSize: '90%',
          itemStyle: { areaColor: '#232D20', borderColor: 'rgba(233,226,210,.22)', borderWidth: .6 },
          emphasis: { disabled: true },
          regions: feat ? [{
            name: feat.properties.name,
            itemStyle: {
              areaColor: ACC, borderColor: '#FFD3B3', borderWidth: 1.2,
              shadowColor: 'rgba(232,112,58,.55)', shadowBlur: 16
            },
            label: { show: true, color: '#FFF4E8', fontSize: 13, fontWeight: 600, fontFamily: 'Noto Sans SC' }
          }] : []
        },
        series: []
      };
      if (external && pts.length) {
        opt.series.push({
          type: 'effectScatter', coordinateSystem: 'geo',
          data: pts.map((p) => ({ name: p.n || '', value: p.g })),
          symbolSize: 9, rippleEffect: { scale: 3.6, brushType: 'stroke' },
          itemStyle: { color: BRIGHT }, label: { show: false }
        });
      }
      if (external && pts.length > 1) {
        opt.series.push({
          type: 'lines', coordinateSystem: 'geo',
          data: [{ coords: pts.map((p) => p.g) }],
          lineStyle: { color: BRIGHT, width: 2.4, type: 'dashed', curveness: 0 },
          effect: { show: true, symbol: 'arrow', symbolSize: 7, color: '#FFE2C4' }
        });
      }
      c.setOption(opt);
      await new Promise((r) => setTimeout(r, 480)); // 等涟漪动画铺开再截图
      return c.getDataURL({ pixelRatio: 2, backgroundColor: '#221810' });
    } catch (e) {
      return null; // 快照失败不致命，海报自动降级为纯版式
    } finally {
      try { if (c) c.dispose(); } catch (e) {}
      try { if (div) div.remove(); } catch (e) {}
    }
  }

  // ---------- 海报绘制 ----------
  function contour(ctx, d, alpha) {
    ctx.save();
    ctx.strokeStyle = '#FF7A2E'; ctx.globalAlpha = alpha; ctx.lineWidth = 1.5;
    ctx.stroke(new Path2D(d));
    ctx.restore();
  }

  function ring(ctx, cx, cy, rx, ry, alpha) {
    ctx.save();
    ctx.strokeStyle = '#FF7A2E'; ctx.globalAlpha = alpha; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  function chip(ctx, x, y, text, hot) {
    ctx.save();
    ctx.font = `500 13px ${SANS}`;
    const w = ctx.measureText(text).width + 30, h = 30;
    rr(ctx, x, y, w, h, 15);
    ctx.fillStyle = hot ? 'rgba(255,138,58,.14)' : 'rgba(255,255,255,.05)';
    ctx.fill();
    ctx.strokeStyle = hot ? 'rgba(255,138,58,.55)' : 'rgba(255,255,255,.18)';
    ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = hot ? BRIGHT : '#B7A48C';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 15, y + h / 2 + 1);
    ctx.restore();
    return x + w + 10;
  }

  function drawTitle(ctx, title, accent, x, y, maxW) {
    let size = 54;
    const setF = () => { ctx.font = `600 ${size}px ${SERIF}`; };
    setF();
    while (size > 30 && ctx.measureText(title).width > maxW) { size -= 2; setF(); }
    const i = accent ? title.indexOf(accent) : -1;
    if (i < 0) { ctx.fillStyle = CREAM; ctx.fillText(title, x, y); return; }
    const pre = title.slice(0, i), post = title.slice(i + accent.length);
    const wPre = ctx.measureText(pre).width, wMid = ctx.measureText(accent).width;
    ctx.fillStyle = CREAM; ctx.fillText(pre, x, y);
    ctx.fillStyle = BRIGHT; ctx.fillText(accent, x + wPre, y);
    ctx.fillStyle = CREAM; ctx.fillText(post, x + wPre + wMid, y);
  }

  function mapCard(ctx, img, x, y, w, h, region) {
    ctx.save();
    rr(ctx, x, y, w, h, 18);
    ctx.fillStyle = '#221810'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,150,70,.28)'; ctx.lineWidth = 1; ctx.stroke();
    rr(ctx, x, y, w, h, 18); ctx.clip();
    if (img) {
      const s = Math.max(w / img.width, h / img.height);
      const dw = img.width * s, dh = img.height * s;
      ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    } else {
      ctx.font = `400 13px ${SANS}`;
      ctx.fillStyle = '#8A7A64'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('地图快照未生成 · 可关闭重试', x + w / 2, y + h / 2);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    }
    ctx.font = `400 11px ${SANS}`;
    const label = `MAP · ${region}`;
    const lw = ctx.measureText(label).width + 20;
    rr(ctx, x + 14, y + h - 36, lw, 22, 11);
    ctx.fillStyle = 'rgba(26,18,11,.75)'; ctx.fill();
    ctx.fillStyle = '#C9B8A0'; ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 24, y + h - 25);
    ctx.restore();
  }

  function diamond(ctx, x, y) {
    ctx.save();
    ctx.translate(x, y); ctx.rotate(Math.PI / 4);
    ctx.fillStyle = ACC; ctx.fillRect(-3.5, -3.5, 7, 7);
    ctx.restore();
  }

  function wrapText(ctx, text, maxW, maxLines) {
    const out = [];
    let cur = '';
    const t = String(text || '').replace(/\s+/g, '');
    for (let i = 0; i < t.length; i++) {
      if (ctx.measureText(cur + t[i]).width > maxW) {
        out.push(cur); cur = t[i];
        if (out.length === maxLines) {
          out[maxLines - 1] = ellipsis(ctx, out[maxLines - 1], maxW - 24);
          return out;
        }
      } else cur += t[i];
    }
    if (cur) out.push(cur);
    return out;
  }

  function draw(d, snapImg) {
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';

    // 底色 + 等高线氛围（与全站 agent 同款母题）
    ctx.fillStyle = '#1A120B'; ctx.fillRect(0, 0, W, H);
    contour(ctx, 'M-40 130 C 150 62, 320 205, 510 122 S 810 62, 880 165', .10);
    contour(ctx, 'M-40 176 C 160 108, 330 250, 520 168 S 810 108, 880 210', .065);
    contour(ctx, 'M-40 930 C 165 862, 345 990, 545 908 S 810 866, 880 952', .10);
    ring(ctx, 665, 85, 95, 60, .12); ring(ctx, 665, 85, 62, 37, .08);
    ring(ctx, 72, 972, 105, 55, .10);

    // 头部
    ctx.font = `500 15px ${SANS}`; ctx.fillStyle = BRIGHT;
    ctx.fillText('山 河 舆 图', 48, 74);
    const now = new Date();
    const ds = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
    ctx.font = `400 13px ${SANS}`; ctx.fillStyle = '#8A7A64'; ctx.textAlign = 'right';
    ctx.fillText(ds, W - 48, 74); ctx.textAlign = 'left';

    // 标签 chips
    let cx = chip(ctx, 48, 98, topicLabel(), true);
    if ((d.highlights || []).length) chip(ctx, cx, 98, `${Math.min(d.highlights.length, 9)} 处亮点`, false);

    // 主标题（区域短名橙色强调，过长自动缩号）
    drawTitle(ctx, d.name, accentOf(d.name, d.region), 48, 208, W - 96);

    // 副标
    ctx.font = `400 15px ${SANS}`; ctx.fillStyle = '#B7A48C';
    ctx.fillText(ellipsis(ctx, `${d.region} · ${topicLabel()}`, W - 96), 48, 246);

    // 地图快照卡
    mapCard(ctx, snapImg, 48, 268, W - 96, 330, d.region);

    // 行程亮点 / 线路简介
    const hl = (d.highlights || []).slice(0, 4);
    const label = hl.length ? '行程亮点' : '线路简介';
    const lines = hl.length ? hl.map((h) => String(h)) : wrapText(ctx, d.intro, W - 126, 3);
    ctx.font = `500 14px ${SANS}`; ctx.fillStyle = BRIGHT;
    try { ctx.letterSpacing = '4px'; } catch (e) {}
    ctx.fillText(label, 48, 648);
    try { ctx.letterSpacing = '0px'; } catch (e) {}
    let y = 690;
    ctx.font = `400 18px ${SANS}`;
    lines.forEach((t) => {
      diamond(ctx, 56, y - 6);
      ctx.fillStyle = '#EFE3D0';
      ctx.fillText(ellipsis(ctx, t, W - 96 - 30), 78, y);
      y += 40;
    });

    // 底部
    ctx.strokeStyle = 'rgba(255,150,70,.22)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(48, 862); ctx.lineTo(W - 48, 862); ctx.stroke();
    ctx.font = `500 15px ${SANS}`; ctx.fillStyle = '#D9C9B2';
    ctx.fillText('燕子户外 · 山河舆图', 48, 906);
    ctx.font = `400 12px ${SANS}`; ctx.fillStyle = '#8A7A64'; ctx.textAlign = 'right';
    ctx.fillText('长按保存 · 分享路线', W - 48, 906); ctx.textAlign = 'left';

    return cv.toDataURL('image/png');
  }

  // ---------- 输出 ----------
  function download(url, filename) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.replace(/[\\/:*?"<>|]/g, '');
    document.body.appendChild(a); a.click(); a.remove();
  }

  function showOverlay(url) {
    const mask = document.createElement('div');
    mask.className = 'poster-mask';
    mask.innerHTML = `<img alt="路线分享海报" src="${url}">`
      + `<p class="poster-tip">长按图片保存到相册 · 电脑可右键另存为</p>`
      + `<button class="poster-x" aria-label="关闭海报">×</button>`;
    mask.addEventListener('click', (e) => {
      if (e.target === mask || e.target.classList.contains('poster-x')) mask.remove();
    });
    document.body.appendChild(mask);
  }

  // ---------- 入口 ----------
  async function fromDetail() {
    if (busy || typeof curDetail === 'undefined' || !curDetail) return;
    busy = true;
    const btn = document.getElementById('drawerPoster');
    const old = btn ? btn.textContent : '';
    if (btn) { btn.textContent = '✦ 生成中…'; btn.disabled = true; }
    try {
      const d = curDetail;
      const adcode = (typeof lastDetailQ !== 'undefined' && lastDetailQ) ? lastDetailQ.adcode : '';
      const snap = await snapshot(adcode, d.region, d.points);
      const snapImg = snap ? await loadImg(snap) : null; // dataURL 先转 Image 再上画布
      try {
        await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1600))]);
      } catch (e) { /* 字体超时就用系统字体兜底 */ }
      const url = draw(d, snapImg);
      if (isTouch()) showOverlay(url);
      else download(url, `${d.name}-${d.region}-海报.png`);
    } catch (e) {
      if (typeof setStatus === 'function') setStatus('海报生成失败 · ' + ((e && e.message) || '未知错误'));
    } finally {
      busy = false;
      if (btn) { btn.textContent = old; btn.disabled = false; }
    }
  }

  return { fromDetail };
})();
