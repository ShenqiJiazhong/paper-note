// 传纸条 · 一键公网版
// 运行：node public.js
// 同一个窗口里：启动纸条服务器 + 打通 localhost.run 公网通道（免注册）。
// 通道断了会自动重连；公网地址变了会重新打印，网页里的「复制邀请链接」也会自动用新地址。
// 关掉这个窗口 = 网站下线。
const { spawn } = require('child_process');
const fs = require('fs');
// Windows 自带的 ssh 在后台管道模式下会卡住，优先用 Git 自带的 ssh
const SSH = [
  'C:\\Program Files\\Git\\usr\\bin\\ssh.exe',
  'C:\\Program Files (x86)\\Git\\usr\\bin\\ssh.exe',
].find((p) => fs.existsSync(p)) || 'ssh';
const app = require('./server.js');

const PORT = Number(process.env.PORT) || 3000;
const URL_RE = /https:\/\/[a-z0-9-]+(?:\.app)?\.lhr\.life/i;

let ssh = null;
let failures = 0;
let restarting = false;

function banner(url) {
  const line = '═'.repeat(56);
  console.log(`\n\x1b[33m${line}\x1b[0m`);
  console.log(`  \x1b[1m公网地址（发给任何地方的同学都能打开）：\x1b[0m`);
  console.log(`\n      \x1b[1;32m${url}\x1b[0m\n`);
  console.log(`  地址偶尔会变，变了这里会重新显示，记得发新的。`);
  console.log(`\x1b[33m${line}\x1b[0m\n`);
}

function startTunnel() {
  restarting = false;
  console.log('正在连接公网通道 localhost.run ...');
  ssh = spawn(
    SSH,
    [
      '-T',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ServerAliveInterval=20',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ExitOnForwardFailure=yes',
      '-R', `80:127.0.0.1:${PORT}`,
      'nokey@localhost.run',
      '--',
      '--output',
      'json',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );
  let buf = '';
  const onData = (d) => {
    const text = buf + d.toString();
    buf = text.slice(-200); // 只留一点尾巴，防止地址被切成两半
    const m = text.match(new RegExp(URL_RE.source, 'gi'));
    if (!m) return;
    const url = m[m.length - 1];
    if (url !== app.publicUrl) {
      app.publicUrl = url;
      failures = 0;
      banner(url);
    }
  };
  ssh.stdout.on('data', onData);
  ssh.stderr.on('data', onData);
  ssh.on('exit', (code) => {
    app.publicUrl = '';
    if (restarting) return;
    console.log(`公网通道断开了（${code}），5 秒后重连...`);
    setTimeout(startTunnel, 5000);
  });
  ssh.on('error', (e) => {
    console.log('找不到 ssh 命令：', e.message);
  });
}

function restartTunnel(reason) {
  console.log(`${reason}，重新建立公网通道...`);
  restarting = true;
  app.publicUrl = '';
  try { ssh.kill(); } catch {}
  setTimeout(startTunnel, 2000);
}

// 每 45 秒从外面绕一圈访问自己，打不开就重连
setInterval(async () => {
  const url = app.publicUrl;
  if (!url || restarting) return;
  try {
    const r = await fetch(url + '/info', { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    failures = 0;
  } catch (e) {
    failures++;
    console.log(`公网地址检查失败 ${failures}/2：${e.message}`);
    if (failures >= 2) restartTunnel('公网地址打不开了');
  }
}, 45000);

app.server.on('listening', startTunnel);

process.on('SIGINT', () => {
  try { ssh && ssh.kill(); } catch {}
  process.exit(0);
});
