/* 短信发送：console（开发调试，验证码打印到后台）/ 阿里云短信（正式） */
const crypto = require('crypto');
const config = require('./config.json');

function pct(str) {
  return encodeURIComponent(str)
    .replace(/\+/g, '%20')
    .replace(/\*/g, '%2A')
    .replace(/%7E/g, '~');
}

/* 阿里云短信 RPC 签名（HMAC-SHA1） */
function aliyunSend(phone, code) {
  const a = config.aliyun;
  const params = {
    AccessKeyId: a.accessKeyId,
    Action: 'SendSms',
    Format: 'JSON',
    PhoneNumbers: phone,
    RegionId: 'cn-hangzhou',
    SignName: a.signName,
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: crypto.randomUUID(),
    SignatureVersion: '1.0',
    TemplateCode: a.templateCode,
    TemplateParam: JSON.stringify({ code }),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    Version: '2017-05-25'
  };
  const sorted = Object.keys(params).sort()
    .map(k => pct(k) + '=' + pct(params[k])).join('&');
  const stringToSign = 'GET&' + pct('/') + '&' + pct(sorted);
  const signature = crypto
    .createHmac('sha1', a.accessKeySecret + '&')
    .update(stringToSign).digest('base64');
  const url = 'https://dysmsapi.aliyuncs.com/?Signature=' + pct(signature) + '&' + sorted;

  return fetch(url).then(r => r.json()).then(body => {
    if (body.Code === 'OK') return { ok: true };
    return { ok: false, error: '短信发送失败：' + (body.Message || body.Code) };
  }).catch(() => ({ ok: false, error: '短信服务网络错误' }));
}

function consoleSend(phone, code) {
  console.log('========================================');
  console.log('[开发短信] ' + phone + ' 的验证码: ' + code);
  console.log('========================================');
  return Promise.resolve({ ok: true });
}

function sendSms(phone, code) {
  if (config.smsProvider === 'aliyun' && config.aliyun.accessKeyId) {
    return aliyunSend(phone, code);
  }
  return consoleSend(phone, code);
}

function usingConsole() {
  return !(config.smsProvider === 'aliyun' && config.aliyun.accessKeyId);
}

module.exports = { sendSms, usingConsole };
