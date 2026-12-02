/* 燕子户外 · 攻略导出 Word（.docx）
   纯前端生成：手写最小 OOXML + 未压缩 ZIP（store），不引第三方库、不联网。
   用法：YZDocx.build({ title, meta: [..], blocks: [{type:'h'|'p'|'ul'|'hr'|'note', ...}] }) -> Blob
   文件结构：[Content_Types].xml + _rels/.rels + word/document.xml */
(function () {
  "use strict";

  var MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  var FONT_CN = "微软雅黑";
  var FONT_EN = "Microsoft YaHei";
  var INK = "3C3830";      /* 正文深灰 */
  var INK_SOFT = "8A857B"; /* 辅助信息 */
  var ACCENT = "C0562A";   /* 标题橙（略深于站点橙，纸面上更稳重） */

  /* ---------- CRC32（ZIP 校验） ---------- */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /* ---------- 最小 ZIP（仅 store，无压缩；Word 完全接受） ---------- */
  function zipStore(entries) {
    var parts = [], central = [], offset = 0;
    entries.forEach(function (e) {
      var name = new TextEncoder().encode(e.name);
      var data = e.data;
      var crc = crc32(data);

      var lh = new Uint8Array(30 + name.length);
      var dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true); /* UTF-8 文件名 */
      dv.setUint16(8, 0, true);      /* store */
      dv.setUint16(10, 0, true);
      dv.setUint16(12, 0x21, true);  /* 1980-01-01 */
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, name.length, true);
      dv.setUint16(28, 0, true);
      lh.set(name, 30);

      var ch = new Uint8Array(46 + name.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0x21, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);
      ch.set(name, 46);

      parts.push(lh, data);
      central.push(ch);
      offset += lh.length + data.length;
    });

    var cdSize = central.reduce(function (s, c) { return s + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    return new Blob(parts.concat(central, [eocd]), { type: MIME });
  }

  /* ---------- WordprocessingML ---------- */
  function escXml(s) {
    return String(s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }

  function para(text, o) {
    o = o || {};
    var pp = "<w:pPr>";
    if (o.before || o.after !== undefined || o.line) {
      pp += "<w:spacing" +
        (o.before ? ' w:before="' + o.before + '"' : "") +
        (o.after !== undefined ? ' w:after="' + o.after + '"' : "") +
        (o.line ? ' w:line="' + o.line + '" w:lineRule="auto"' : "") +
        "/>";
    }
    if (o.indent) pp += '<w:ind w:left="' + o.indent + '" w:hanging="' + (o.hanging || 0) + '"/>';
    if (o.border) pp += '<w:pBdr><w:bottom w:val="single" w:sz="8" w:space="6" w:color="E8D9CB"/></w:pBdr>';
    pp += "</w:pPr>";
    var rp = "<w:rPr>" +
      '<w:rFonts w:ascii="' + FONT_EN + '" w:hAnsi="' + FONT_EN + '" w:eastAsia="' + FONT_CN + '"/>' +
      (o.bold ? "<w:b/><w:bCs/>" : "") +
      '<w:color w:val="' + (o.color || INK) + '"/>' +
      '<w:sz w:val="' + (o.size || 22) + '"/><w:szCs w:val="' + (o.size || 22) + '"/>' +
      "</w:rPr>";
    return "<w:p>" + pp + "<w:r>" + rp + '<w:t xml:space="preserve">' + escXml(text) + "</w:t></w:r></w:p>";
  }

  /* 多行文字拆成多段（Word 里比 <w:br/> 更好排版） */
  function paras(text, o) {
    return String(text).split(/\r?\n+/).filter(function (s) { return s.trim(); })
      .map(function (s) { return para(s, o); }).join("");
  }

  function build(model) {
    model = model || {};
    var body = "";

    if (model.title) body += para(model.title, { size: 40, bold: true, color: "241F18", after: 90, line: 300 });
    (model.meta || []).forEach(function (m) {
      body += para(m, { size: 18, color: INK_SOFT, after: 40, line: 260 });
    });
    body += para("", { after: 200, border: true });

    (model.blocks || []).forEach(function (b) {
      if (!b) return;
      if (b.type === "h") {
        body += para(b.text, { size: 26, bold: true, color: ACCENT, before: 340, after: 140, line: 300 });
      } else if (b.type === "ul") {
        (b.items || []).forEach(function (it) {
          body += para("· " + it, { indent: 280, hanging: 140, after: 60, line: 320 });
        });
      } else if (b.type === "hr") {
        body += para("", { before: 200, after: 160, border: true });
      } else if (b.type === "note") {
        body += para(b.text, { size: 18, color: INK_SOFT, before: 320, line: 280 });
      } else if (b.text) {
        body += paras(b.text, { after: 140, line: 340 }); /* 1.42 倍行距，读起来不挤 */
      }
    });

    var sect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';

    var doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      "<w:body>" + body + sect + "</w:body></w:document>";

    var types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      "</Types>";

    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      "</Relationships>";

    return zipStore([
      { name: "[Content_Types].xml", data: new TextEncoder().encode(types) },
      { name: "_rels/.rels", data: new TextEncoder().encode(rels) },
      { name: "word/document.xml", data: new TextEncoder().encode(doc) }
    ]);
  }

  window.YZDocx = { build: build, mime: MIME };
})();
