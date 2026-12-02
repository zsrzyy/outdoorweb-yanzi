/* 邮件发送：console（开发调试，验证码打印到后台）/ SMTP（正式，默认 QQ 邮箱）
   配置来源：环境变量优先（可用 server/.env 注入），config.json 只放非敏感项。
     YZ_MAIL_PROVIDER=smtp  YZ_MAIL_USER=...  YZ_MAIL_PASS=...
     YZ_MAIL_HOST  YZ_MAIL_PORT  YZ_MAIL_SECURE  YZ_MAIL_FROM_NAME
   provider 为 smtp 且 user/pass 均非空才走真实发信，否则一律 console 模式。 */
const nodemailer = require('nodemailer');
require('./env').loadEnv();
const config = (() => { try { return require('./config.json'); } catch (e) { return {}; } })();

const ec = config.email || {};
const env = process.env;
const MAIL = {
  provider: String(env.YZ_MAIL_PROVIDER || ec.provider || 'console').trim(),
  host: String(env.YZ_MAIL_HOST || ec.host || 'smtp.qq.com'),
  port: Number(env.YZ_MAIL_PORT || ec.port || 465),
  secure: env.YZ_MAIL_SECURE !== undefined ? env.YZ_MAIL_SECURE !== 'false' : ec.secure !== false,
  user: String(env.YZ_MAIL_USER || ''),
  pass: String(env.YZ_MAIL_PASS || ''),
  fromName: String(env.YZ_MAIL_FROM_NAME || ec.fromName || '燕子户外')
};

let transporter = null;
if (MAIL.provider === 'smtp' && MAIL.user && MAIL.pass) {
  transporter = nodemailer.createTransport({
    host: MAIL.host,
    port: MAIL.port,
    secure: MAIL.secure, /* 465 端口走 SSL；如改用 587 需设 false */
    auth: { user: MAIL.user, pass: MAIL.pass }
  });
}

function consoleSend(email, code) {
  console.log('========================================');
  console.log('[开发邮件] ' + email + ' 的验证码: ' + code);
  console.log('========================================');
  return Promise.resolve({ ok: true });
}

function smtpSend(email, code) {
  const fromName = MAIL.fromName;
  return transporter.sendMail({
    from: '"' + fromName + '" <' + MAIL.user + '>',
    to: email,
    subject: '【' + fromName + '】登录验证码 ' + code,
    text: '你的登录验证码是 ' + code + '，5 分钟内有效。如非本人操作，请忽略本邮件。',
    html: '<div style="max-width:460px;margin:0 auto;padding:24px;font-family:-apple-system,\'PingFang SC\',\'Microsoft YaHei\',sans-serif;color:#2b2b2b">'
      + '<h2 style="margin:0 0 8px;font-size:18px;color:#E8703A">' + fromName + ' · 登录验证码</h2>'
      + '<p style="margin:0 0 16px;font-size:14px;color:#555">你好，请在 5 分钟内输入以下验证码完成登录：</p>'
      + '<div style="font-size:30px;font-weight:bold;letter-spacing:8px;background:#F7F3EC;border-radius:8px;padding:16px;text-align:center">' + code + '</div>'
      + '<p style="margin:16px 0 0;font-size:12px;color:#999">验证码 5 分钟内有效，如非本人操作请忽略本邮件。此邮件由系统自动发送，请勿回复。</p>'
      + '</div>'
  }).then(() => ({ ok: true }))
    .catch((e) => ({ ok: false, error: '邮件发送失败：' + ((e && e.message) || '未知错误') }));
}

function sendMail(email, code) {
  return transporter ? smtpSend(email, code) : consoleSend(email, code);
}

function mailUsingConsole() {
  return !transporter;
}

module.exports = { sendMail, mailUsingConsole };
