# AGENTS.md · public/map/（山河舆图子站）

独立小应用，和主站**不是**同一套代码风格。

---

## 访问路径

实际文件是 `public/map/index.html`，但对外地址是 **`/map.html`**（`server/index.js` 里做了 sendFile 映射）。

所以在主站导航里写 `href="map.html"`，在子站内部跳转也用它，**不要写成 `map/index.html`**。

---

## 与主站的区别（重要）

| | 主站 `public/*.html` | 子站 `public/map/` |
|---|---|---|
| JS 语法 | ES5：`var` + `function` | **现代语法**：`let` / `const` / `async` / 模板字符串 |
| 样式 | 共用 `assets/css/style.css` | 自带 `map/css/style.css` |
| 字体 | 共用 `assets/fonts/` | 自带 `map/fonts/` |
| 依赖 | 零依赖 | echarts（本地 `lib/echarts.min.js`） |
| 导航 | `YzLayout.nav()` 注入 | 自己一套 |

**不要把主站的 ES5 规范套到这里，也不要把这里的现代语法带回主站。**

---

## 脚本加载有顺序

```html
<script src="lib/echarts.min.js?v=1019"></script>
<script src="js/api.js?v=1019"></script>
<script src="js/docx.js?v=1028"></script>
<script src="js/map.js?v=1023"></script>
<script src="js/panel.js?v=1028"></script>
<script src="js/poster.js?v=1022"></script>
```

后一个依赖前一个的全局对象，**顺序不能调**。加了新文件接在最后。

改任何一个都要升对应的 `?v=`。

---

## 模块职责

| 文件 | 职责 |
|---|---|
| `api.js` | 所有 `fetch` 封装，统一错误处理；AI 请求带 `AbortController` |
| `map.js` | echarts 实例、地图渲染、下钻交互 |
| `panel.js` | 右侧信息面板、tab 切换 |
| `poster.js` | 生成分享海报 |
| `docx.js` | 导出文档 |

---

## 后端接口

```
GET  /map-api/geo/:adcode?full=1     行政区边界（GeoJSON）
GET  /map-api/health
POST /map-api/travel                  AI 生成攻略
```

数据来源：

| 目录 | 内容 | 入库 |
|---|---|---|
| `server/map/geo/` | 行政边界 GeoJSON（18MB，必需） | ✅ |
| `server/map/cache/` | 上游 API 结果缓存，**运行时按需生成** | ❌ 已忽略 |
| `server/map/knowledge/` | 景区知识库 markdown，供 RAG 检索 | ✅ |

`router.js` 里第一次请求上游后会 `fs.writeFileSync` 写进 `cache/`，所以这个目录会自己长出来，不用管它有没有。

---

## 省额度

`api.js` 里每个 AI 请求都带 `AbortController`：

```js
let _travelCtl = null;   // 当前进行中的攻略请求
if (_travelCtl) _travelCtl.abort();   // 切换 tab / 地区时先掐掉旧的
```

这是**必须保留**的行为——用户快速切地区时，不掐旧请求等于白烧额度。新加 AI 请求照这个模式写。

---

## 踩过的坑

- 直接双击 `index.html` 打开会白屏，文件顶部有 `file://` 跳转脚本，指向 `localhost:3000/map.html`
- 行政区 `adcode` 用的是国标六位码，`100000` 是全国
- echarts 必须在地图数据之前注册，否则 `setOption` 静默失败
- 海报和 docx 导出依赖 canvas 的 `toBlob`，跨域图片必须 `crossOrigin="anonymous"`
