/**
 * 5.2 跟读页③「录音波形实时显示」的线上实证：需要真麦克风信号，所以单独起一个
 * 带 fake media device 的 headless Chrome（9334），用假音频流把整条链路跑通。
 *
 * 前置：
 *   1) 隧道：ssh -N -L 18300:127.0.0.1:8300 root@your-server.example.com
 *   2) Chrome：--headless=new --remote-debugging-port=9334 --user-data-dir=/tmp/ls100-cdp-mic
 *      --use-fake-ui-for-media-stream --use-fake-device-for-media-stream about:blank
 *
 * 跑法：node scripts/live-recording-check.mjs
 * 账号：一次性探针 ui_probe_52（录到一半按「停止」→ recorder.cancel()，不落库、不上传文件）。
 */
import { mkdirSync, writeFileSync } from "node:fs";

const CDP = "http://127.0.0.1:9334";
const APP = "http://127.0.0.1:18300";
const SHOT = "/tmp/ls100-shots";
mkdirSync(SHOT, { recursive: true });
const PROBE = { username: "ui_probe_52", password: "probe-only-2026" };

const list = await (await fetch(`${CDP}/json/list`)).json();
const page = list.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id !== undefined) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
  }
};
const send = (method, params = {}, sessionId) => {
  const i = ++id;
  ws.send(JSON.stringify({ id: i, sessionId, method, params }));
  return new Promise((res, rej) => pending.set(i, { resolve: res, reject: rej }));
};
const { sessionId } = await send("Target.attachToTarget", { targetId: page.id, flatten: true });
const call = (m, p = {}) => send(m, p, sessionId);
await call("Runtime.enable");
await call("Page.enable");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function js(expression) {
  const r = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { __err: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text };
  return r.result.value;
}
async function goto(url, wait = 3500) {
  await call("Page.navigate", { url });
  await sleep(wait);
}
async function shot(name) {
  const { data } = await call("Page.captureScreenshot", { format: "png" });
  const buf = Buffer.from(data, "base64");
  writeFileSync(`${SHOT}/${name}.png`, buf);
  return `${name}.png ${(buf.length / 1024) ** 0.5 | 0}kB`;
}
const results = [];
function check(label, got, ok) {
  results.push({ ok, label, got });
  console.log(`${ok ? "  ✓" : "  ✗"} ${label} → ${JSON.stringify(got)}`);
}

/** 波形盒子：数柱子、读每根的百分比高度 */
const SCOPE = `(() => {
  const cap=[...document.querySelectorAll('p')].find(x=>/实时电平/.test(x.textContent));
  const box=cap?cap.previousElementSibling:null;
  if(!box) return null;
  const bars=[...box.querySelectorAll('span')];
  const hs=bars.map(s=>parseFloat(s.style.height)||0);
  return {bars:bars.length, max:+Math.max(...hs).toFixed(1), nonzero:hs.filter(h=>h>4).length,
    sig:hs.map(h=>Math.round(h)).join(','), fakeBars:document.querySelectorAll('.wave-bar').length};
})()`;

await goto(`${APP}/`);
await js(
  `(async()=>{const rs=await navigator.serviceWorker?.getRegistrations?.()??[];await Promise.all(rs.map(r=>r.unregister()));const k=await caches?.keys?.()??[];await Promise.all(k.map(c=>caches.delete(c)));return {sw:rs.length,caches:k.length};})()`
);
const authCall = (path) =>
  `fetch('/api/v1${path}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(
    PROBE
  )})}).then(r=>r.json().then(j=>({s:r.status,t:j.access_token,u:j.user&&j.user.id})))`;
let reg = await js(authCall("/auth/register"));
if (reg.s === 409) reg = await js(authCall("/auth/login"));
console.log(`  · probe register status=${reg.s} user_id=${reg.u}`);
if (!reg.t) throw new Error("探针账号登录失败");
await goto(`${APP}/`);
await js(
  `localStorage.setItem('100ls-auth', JSON.stringify({state:{token:${JSON.stringify(
    reg.t
  )},user:{id:${reg.u},username:'${PROBE.username}',display_name:'probe'},onboardingSkipped:true},version:0}))`
);

const gm = await js(
  `navigator.mediaDevices?.getUserMedia({audio:true}).then(s=>'tracks:'+s.getAudioTracks().length).catch(e=>'err:'+e.name)`
);
check("假麦克风可用（getUserMedia 直接给到音轨）", gm, gm === "tracks:1");

console.log("\n—— 同步跟读：录音中的实时波形 ——");
await goto(`${APP}/lesson/3/shadowing`, 5000);
await js(`(() => { const b=[...document.querySelectorAll('button')].find(x=>/同步跟读/.test(x.textContent)); b&&b.click(); })()`);
await sleep(1200);
// 只跟读第一句：句段两个 select 都指到 #1
await js(`(() => { const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;
  const sels=[...document.querySelectorAll('select')];
  for (const s of sels) { set.call(s,'0'); s.dispatchEvent(new Event('change',{bubbles:true})); }
  return sels.length; })()`);
await sleep(500);
const before = await js(SCOPE);
check("录音前没有实时波形（也没有第二条假波形）", before, before === null);

await js(`(() => { const b=[...document.querySelectorAll('button')].find(x=>/开始 Shadowing/.test(x.textContent)); b&&b.click(); })()`);
await sleep(2600);
const s1 = await js(SCOPE);
await sleep(800);
const s2 = await js(SCOPE);
check("录音中实时波形出现（48 根柱子 + 说明文案）", s1 && `${s1.bars}bars/${s1.max}%`,
  !!s1 && s1.bars === 48 && s1.max > 4 && s1.nonzero >= 3);
check("柱子随时间滚动，不是 CSS 假动画（两帧签名不同、无 .wave-bar）", `${s1?.sig?.slice(0, 28)} → ${s2?.sig?.slice(0, 28)}`,
  !!s1 && !!s2 && s1.fakeBars === 0 && s1.sig !== s2.sig);
console.log(`  · 截图 ${await shot("f1-shadowing-live-waveform")}`);

// 停止 = 取消录音，不落库不上传
await js(`(() => { const b=[...document.querySelectorAll('button')].find(x=>/■ 停止/.test(x.textContent)); b&&b.click(); })()`);
await sleep(1200);
const after = await js(SCOPE);
check("点停止后实时波形撤走", after, after === null);

console.log("\n—— 跟读训练（PacedTrainer）：录音阶段同一组件 ——");
await goto(`${APP}/lesson/3/shadowing`, 5000);
const phaseBtn = await js(
  `(() => { const b=[...document.querySelectorAll('button')].find(x=>/开始（听原音）/.test(x.textContent)); if(!b) return 'no'; b.click(); return 'clicked'; })()`
);
await sleep(1500);
// 原音播完 → 停顿 → 自动进入录音，等到出现实时波形为止
let paced = null;
for (let i = 0; i < 12; i++) {
  await sleep(1000);
  paced = await js(SCOPE);
  if (paced) break;
}
check("跟读训练录音阶段也出实时波形（同一组件复用）", `${phaseBtn}/${paced && paced.bars}bars/${paced?.max}%`,
  !!paced && paced.bars === 48 && paced.max > 4);
console.log(`  · 截图 ${await shot("f2-paced-live-waveform")}`);
await js(`(() => { const b=[...document.querySelectorAll('button')].find(x=>/■ 停止/.test(x.textContent)); b&&b.click(); })()`);

const bad = results.filter((r) => !r.ok);
writeFileSync("/tmp/ls100-recording-report.json", JSON.stringify({ results, probeUserId: reg.u }, null, 2));
console.log(`\n录音链路验算：${results.length - bad.length}/${results.length} 通过；探针 user_id=${reg.u}`);
if (bad.length) for (const b of bad) console.log(`  ✗ ${b.label} → ${JSON.stringify(b.got)}`);
ws.close();
process.exit(bad.length ? 1 : 0);
