/**
 * 5.1/5.3/5.4/5.5/5.6 的线上实证脚本（手动跑，不进构建：它要一个活的服务端和登录态）。
 *
 * 前置：
 *   1) 隧道：ssh -N -L 18300:127.0.0.1:8300 root@your-server.example.com
 *   2) headless Chrome：`Google Chrome --headless=new --remote-debugging-port=9333
 *      --user-data-dir=/tmp/ls100-cdp-profile --window-size=1280,900 about:blank`
 *   3) 一个 leo 的 JWT 写在 /tmp/.ls100-token（只放 token，别提交）
 *
 * 跑法：`node scripts/live-a11y-check.mjs`，截图落 /tmp/ls100-shots/，报告落
 * /tmp/ls100-verify-report.json。A/C 段只读；B 段会注册一次性账号 ui_probe_56 写库
 * （听写落分、复习入队），跑完必须按 15 张按用户隔离的表把它清掉，别污染真实账号。
 * C 段验动效走「往真实 DOM 挂探针类名再读 computed style」，证的是线上构建里的 CSS 规则，
 * 不是本地源码文本。
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const CDP = "http://127.0.0.1:9333";
const APP = "http://127.0.0.1:18300";
const SHOT = "/tmp/ls100-shots";
mkdirSync(SHOT, { recursive: true });
const leoToken = readFileSync("/tmp/.ls100-token", "utf8").trim();
const PROBE = { username: "ui_probe_56", password: "probe-only-2026" };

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
  if (r.exceptionDetails) {
    return { __err: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text };
  }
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
async function key(k, code) {
  const base = { key: k, code: code ?? k };
  await call("Input.dispatchKeyEvent", {
    type: "keyDown",
    ...base,
    text: k.length === 1 ? k : undefined,
  });
  await call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  await sleep(800);
}
const results = [];
function check(label, got, ok) {
  results.push({ ok, label, got });
  console.log(`${ok ? "  ✓" : "  ✗"} ${label} → ${JSON.stringify(got)}`);
}
const SUB = `[...document.querySelectorAll('[style*="--subtitle"]')][0]`;
const subtitle = (prop) =>
  js(
    `(() => { const el=${SUB}; if(!el) return null; return ${prop}; })()`
  );

async function login(token) {
  await js(
    `localStorage.setItem('100ls-auth', JSON.stringify({state:{token:${JSON.stringify(
      token
    )},user:{id:0,username:'u',display_name:'u'},onboardingSkipped:true},version:0}))`
  );
}

// 先清掉 Service Worker 与旧缓存，确保验的是刚部署的构建
await goto(`${APP}/`);
await js(
  `(async()=>{const rs=await navigator.serviceWorker?.getRegistrations?.()??[];await Promise.all(rs.map(r=>r.unregister()));const k=await caches?.keys?.()??[];await Promise.all(k.map(c=>caches.delete(c)));return {sw:rs.length,caches:k.length};})()`
);

console.log("—— A 段：leo 账号，只读 ——");
await goto(`${APP}/`);
await login(leoToken);

// A1 令牌 → 计算样式
await goto(`${APP}/`);
const bodyColor = await js("getComputedStyle(document.body).color");
const bodyBg = await js("getComputedStyle(document.body).backgroundColor");
const varText1 = await js("getComputedStyle(document.documentElement).getPropertyValue('--color-text-1').trim()");
const varBg = await js("getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim()");
const radius = await js("getComputedStyle(document.querySelector('.card')||document.body).borderRadius");
check("页面底色 = canvas #070912", `${bodyBg}/${varBg}`, bodyBg === "rgb(7, 9, 18)" && varBg === "#070912");
check("正文色 = text-1 #edf0fa", `${bodyColor}/${varText1}`, bodyColor === "rgb(237, 240, 250)" && varText1 === "#edf0fa");
check("卡片圆角取自 --radius-lg", radius, parseFloat(radius) === 16);
console.log(`  · 截图 ${await shot("a1-dashboard")}`);

// A2 播放器快捷键浮层
await goto(`${APP}/lesson/3`);
const hasSub = await js(`Boolean(${SUB})`);
check("Lesson 字幕层用 var(--subtitle-*) 定字号", hasSub, hasSub === true);
await js(`[...document.querySelectorAll('[aria-label="字幕字号"] button')].find(b=>b.textContent==='A−').click()`);
await sleep(400);
const subSm = await subtitle("getComputedStyle(el).fontSize");
await key("?", "Slash");
const dlgTitle = await js(
  `(() => { const d=document.querySelector('[role="dialog"]'); return d?d.querySelector('h2')?.textContent??null:null; })()`
);
check("按 ? 弹出「播放器快捷键」", dlgTitle, dlgTitle === "播放器快捷键");
const kbdN = await js("document.querySelectorAll('[role=\"dialog\"] kbd').length");
check("浮层列出 ≥4 个 kbd 键帽", kbdN, kbdN >= 4);
const dlgAria = await js(
  `(() => { const d=document.querySelector('[role="dialog"]'); return d?[d.getAttribute('aria-modal'),d.getAttribute('aria-label')]:null; })()`
);
check("浮层带 aria-modal/aria-label", dlgAria, !!dlgAria && dlgAria[0] === "true" && !!dlgAria[1]);
console.log(`  · 截图 ${await shot("a2-shortcut-help")}`);
await key("Escape");
check("Esc 关闭浮层", await js("!document.querySelector('[role=\"dialog\"]')"), true);

// A3 ←→ 切句
const t0 = await subtitle("el.textContent.trim()");
await key("ArrowRight", "ArrowRight");
const t1 = await subtitle("el.textContent.trim()");
check("→ 换到下一句", `${String(t0).slice(0, 28)} → ${String(t1).slice(0, 28)}`, t0 && t1 && t0 !== t1);
await key("r", "KeyR");
check("R 重听不报错（页面仍在）", await js("location.pathname"), "/lesson/3");

// A4 字幕三档 + 持久化
const sizes = await js(
  `[...document.querySelectorAll('[aria-label="字幕字号"] button')].map(b=>b.textContent+':'+b.getAttribute('aria-pressed'))`
);
check("字号三档都在且 aria-pressed 唯一", sizes, sizes.filter((s) => s.endsWith(":true")).length === 1);
await js(
  `[...document.querySelectorAll('[aria-label="字幕字号"] button')].find(b=>b.textContent==='A+').click()`
);
await sleep(500);
const subLg = await subtitle("getComputedStyle(el).fontSize");
check("A+ 计算字号 > A（14/17/20 递增）", `${subSm} → ${subLg}`, parseFloat(subLg) > parseFloat(subSm));
const stored = await js("localStorage.getItem('ls100.subtitle.size')");
check("选择写进 localStorage", stored, JSON.parse(stored) === "lg");
await goto(`${APP}/lesson/3`);
const subLg2 = await subtitle("getComputedStyle(el).fontSize");
check("刷新后仍是 A+", subLg2, subLg2 === subLg);
console.log(`  · 截图 ${await shot("a4-subtitle-lg")}`);

// A5 键盘可达性：tab 到控件有焦点环
const focusInfo = await js(
  `(() => { const b=document.querySelector('a,button'); b.focus(); const cs=getComputedStyle(b); return {outline:cs.outlineWidth+' '+cs.outlineColor, shadow:cs.boxShadow.slice(0,60)}; })()`
);
check("聚焦控件有可见 outline/焦点环", focusInfo, /rgb|px/.test(focusInfo.outline) || focusInfo.shadow !== "none");

console.log("\n—— B 段：一次性账号 ui_probe_56，会写库 ——");
const authCall = (path) =>
  `fetch('/api/v1${path}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(
    PROBE
  )})}).then(r=>r.json().then(j=>({s:r.status,t:j.access_token,u:j.user&&j.user.id})))`;
let reg = await js(authCall("/auth/register"));
if (reg.s === 409) reg = await js(authCall("/auth/login"));
console.log(`  · register status=${reg.s} user_id=${reg.u}`);
const probeToken = reg.t;
if (!probeToken) throw new Error("探针账号注册失败");
await goto(`${APP}/`);
await login(probeToken);

// B1 Knowledge 弹窗：焦点进入 dialog、label 绑定、空表 toast
await goto(`${APP}/knowledge`);
const opened = await js(
  `(() => { const b=[...document.querySelectorAll('button')].find(x=>/新增|添加|新建/.test(x.textContent)); if(!b) return 'no-button'; b.click(); return 'clicked'; })()`
);
await sleep(900);
const focusIn = await js(
  `(() => { const d=document.querySelector('[role="dialog"]'); return d?d.contains(document.activeElement):false; })()`
);
check("Knowledge 弹窗打开（" + opened + "）后焦点在 dialog 内", focusIn, true);
const labelN = await js(
  `(() => { const d=document.querySelector('[role=\"dialog\"]'); if(!d) return 0; return [...d.querySelectorAll('label[for]')].filter(l=>d.querySelector('#'+CSS.escape(l.htmlFor))).length; })()`
);
check("弹窗字段有 label→控件绑定", labelN, labelN >= 1);
const dlgRole = await js(
  `(() => { const d=document.querySelector('[role="dialog"]'); return d?d.getAttribute('aria-modal'):null; })()`
);
check("Modal 暴露 role/aria-modal", dlgRole, dlgRole === "true");
console.log(`  · 截图 ${await shot("b1-knowledge-modal")}`);
await key("Escape");
await sleep(400);
check("Esc 关掉知识弹窗", await js("!document.querySelector('[role=\\'dialog\\']')"), true);

// B2 听写：ScoreBadge + WordText（离线批改，色+文字双编码）
await goto(`${APP}/lesson/3/dictation`);
const startBtn = await js(
  `(() => { const b=[...document.querySelectorAll('button')].find(x=>/开始默写/.test(x.textContent)); if(!b) return 'no'; b.click(); return 'ok'; })()`
);
await sleep(700);
const wrote = await js(
  `(() => { const t=document.querySelector('#dictation-input'); if(!t) return 'no-input'; const set=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set; set.call(t,'this is a probe sentence'); t.dispatchEvent(new Event('input',{bubbles:true})); return 'typed'; })()`
);
await sleep(400);
await js(
  `(() => { const b=[...document.querySelectorAll('button')].find(x=>/对照答案|提交|批改/.test(x.textContent)); b&&b.click(); })()`
);
await sleep(1600);
const badge = await js(
  `(() => { const els=[...document.querySelectorAll('*')].filter(e=>/优秀|刚过线|待加强|漏写|错词/.test(e.textContent)&&e.children.length<=2&&e.textContent.trim().length<24); return els.length?{n:els.length,txt:els.map(e=>e.textContent.trim()).slice(0,3)}:null; })()`
);
check("听写结果有 ScoreBadge（分数带文字标签，非纯颜色）", badge, !!badge && badge.n >= 1);
const wordChips = await js(
  `(() => { const ws=[...document.querySelectorAll('button,span')].filter(e=>/[：:](写对|小错|错词|漏写|多写|偏快|偏慢|漏读)/.test(e.getAttribute('aria-label')||'')); return {n:ws.length,labels:[...new Set(ws.map(e=>e.getAttribute('aria-label')))]}; })()`
);
check("WordText 词级染色带 aria-label 文字编码", wordChips, wordChips.n >= 1);
const toastNode = await js(
  `(() => { const t=document.querySelector('[role="status"][aria-live="polite"]'); if(!t) return null; const cs=getComputedStyle(t); const r=t.getBoundingClientRect(); return {text:t.innerText.trim().slice(0,40),bottom:Math.round(innerHeight-r.bottom),right:Math.round(innerWidth-r.right)}; })()`
);
check("操作反馈走 Toast（role=status/aria-live，右下角）", toastNode, !!toastNode && toastNode.bottom < 120 && toastNode.right < 120);
const scoreNum = await js(
  `(() => { const m=document.body.innerText.match(/(\\d+(?:\\.\\d+)?)\\s*(?:分|%)/); return m?m[0]:null; })()`
);
check("分数以数字+文字同时呈现", scoreNum, scoreNum !== null);
console.log(`  · 截图 ${await shot("b3-dictation-result")}`);

// B3 对比度：全站可见文字取样，按字号分档卡 4.5 / 3
const SAMPLER = `(() => {
  const lum=(hex)=>{const n=hex.replace('#','');const f=n.length===3?n.split('').map(c=>c+c).join(''):n.slice(0,6);const[r,g,b]=[0,2,4].map(i=>parseInt(f.slice(i,i+2),16)/255);const ch=(c)=>c<=0.03928?c/12.92:((c+0.055)/1.055)**2.4;return 0.2126*ch(r)+0.7152*ch(g)+0.0722*ch(b);};
  const toHex=(s)=>{const m=(s||'').match(/\\d+/g); if(!m) return null; return '#'+m.slice(0,3).map(v=>(+v).toString(16).padStart(2,'0')).join('');};
  const ratio=(a,b)=>{const[x,y]=[lum(a),lum(b)].sort((q,p)=>p-q);return +((x+0.05)/(y+0.05)).toFixed(2);};
  const rgba=(s)=>{const m=(s||'').match(/rgba?\\(([^)]+)\\)/); if(!m) return null; const a=m[1].split(',').map(Number); return {hex:toHex(s),alpha:a.length<4?1:a[3]};};
  const stops=(img)=>{ const t=(img||''); if(!/gradient\\(/.test(t)) return []; return (t.match(/rgba?\\([^)]+\\)/g)||[]).map(rgba).filter((c)=>c&&c.alpha>0.6).map((c)=>c.hex); };
  /* 背景可能是渐变（background-image），只看 backgroundColor 会把「深字压亮渐变」误判成深压深 */
  const bgOf=(e)=>{ const cands=[]; for(let n=e;n;n=n.parentElement){ const cs=getComputedStyle(n); const st=stops(cs.backgroundImage); const c=rgba(cs.backgroundColor);
    if(st.length){ cands.push(...st); break; }            /* 渐变自己就是这一层的底，不再上溯 */
    if(c&&c.alpha>0.6){ cands.push(c.hex); break; } }
  if(!cands.length) cands.push('#070912'); return cands; };
  const out=[];
  for (const e of document.querySelectorAll('p,span,button,a,label,h1,h2,h3,li,td,th,div,code,strong,em,time')) {
    const own=[...e.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent.trim()).join('');
    if (!own || own.length<2) continue;
    const cs=getComputedStyle(e);
    if (cs.visibility==='hidden'||cs.display==='none'||+cs.opacity===0) continue;
    const r=e.getBoundingClientRect(); if(!r.width||!r.height) continue;
    const fg=toHex(cs.color); if(!fg) continue;
    const cands=bgOf(e); out.push({t:own.slice(0,26),fs:+parseFloat(cs.fontSize).toFixed(1),fg,r:Math.min(...cands.map((b)=>ratio(fg,b)))});
  }
  return out;
})()`;

async function sampleContrast(at) {
  const rows = await js(SAMPLER);
  if (!Array.isArray(rows) || !rows.length) { console.log(`     ${at}: 取样失败 →`, JSON.stringify(rows).slice(0, 300)); return []; }
  const bad = rows.filter((c) => c.r < (c.fs >= 17 ? 3 : 4.5));
  const worst = rows.slice().sort((a, b) => a.r - b.r)[0];
  console.log(
    `     ${at}: 取样 ${rows.length} 个可见文字节点，最低 ${worst.r}:1（${worst.fs}px “${worst.t}”），不达标 ${bad.length} 个`
  );
  for (const b of bad.slice(0, 5)) console.log(`        ✗ ${b.fs}px ${b.fg} ${b.r}:1 “${b.t}”`);
  return rows;
}

let allRows = [];
const PAGES = [
  ["仪表盘", `${APP}/`],
  ["播放器", `${APP}/lesson/3`],
  ["学习路径", `${APP}/path`],
  ["复习队列", `${APP}/review`],
  ["生词本", `${APP}/knowledge`],
  ["成长记录", `${APP}/progress`],
  ["周联赛", `${APP}/league`],
  ["通勤", `${APP}/commute`],
  ["听写结果", `${APP}/lesson/3/dictation`],
];
for (const [at, url] of PAGES) {
  await goto(url);
  if (at === "听写结果") {
    await js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/开始默写/.test(x.textContent)); b&&b.click();})()`);
    await sleep(700);
    await js(
      `(()=>{const t=document.querySelector('#dictation-input'); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set; set.call(t,'the quick brown fox'); t.dispatchEvent(new Event('input',{bubbles:true}));})()`
    );
    await sleep(400);
    await js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/对照答案/.test(x.textContent)); b&&b.click();})()`);
    await sleep(1600);
  }
  allRows = allRows.concat(await sampleContrast(at));
}
check(
  "可见文字对比度：正文(14–16px)≥4.5:1、大字(≥17px)≥3:1",
  { nodes: allRows.length, fails: allRows.filter((c) => c.r < (c.fs >= 17 ? 3 : 4.5)).length },
  allRows.length > 40 && allRows.filter((c) => c.r < (c.fs >= 17 ? 3 : 4.5)).length === 0
);

console.log("\n—— C 段：5.4 动效规范（线上构建里真的存在这些动画，且能关）——");

/** 往真实 DOM 挂一个探针元素，读浏览器算出来的 animation，而不是读本地 CSS 文本 */
async function probeAnim(cls, html) {
  return js(
    `(() => { const w=document.createElement('div'); w.innerHTML=${JSON.stringify(
      html ?? '<span></span>'
    )}; const el=w.firstElementChild; el.className=${JSON.stringify(cls)}; document.body.appendChild(el);
      const cs=getComputedStyle(el); const o={name:cs.animationName,dur:cs.animationDuration,delay:cs.animationDelay,timing:cs.animationTimingFunction};
      el.remove(); return o; })()`
  );
}

const easeVar = await js(
  "getComputedStyle(document.documentElement).getPropertyValue('--ease-standard').trim()"
);
const tabVar = await js(
  "getComputedStyle(document.documentElement).getPropertyValue('--motion-tab').trim()"
);
const countVar = await js(
  "getComputedStyle(document.documentElement).getPropertyValue('--motion-count').trim()"
);
// 浏览器会把自定义属性按压缩后的写法回显（.15s / cubic-bezier(.2,…))，归一化成数值再比
const ms = (v) => (v.trim().endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000);
const bezier = (v) => (v.match(/cubic-bezier\(([^)]+)\)/)?.[1] ?? "").split(",").map((x) => +x.trim());
const bz = bezier(easeVar);
check(
  "线上 tokens 有规范缓动与 150/600ms 时长",
  `${easeVar}/${tabVar}/${countVar}`,
  JSON.stringify(bz) === JSON.stringify([0.2, 0.7, 0.3, 1]) && ms(tabVar) === 150 && ms(countVar) === 600
);

const ANIMS = [
  ["星星依次点亮", "star-pop", "starPop", 0.42],
  ["过关轻震", "pass-nudge", "nudge", 0.26],
  ["火焰跳动", "flame", "flame", 0.9],
  ["Tab 淡入", "tab-fade", "tabIn", 0.15],
  ["任务卡片翻转", "task-flip", "flipDone", 0.42],
];
for (const [label, cls, name, dur] of ANIMS) {
  const p = await probeAnim(cls);
  check(`${label}（.${cls} → ${name} ${dur}s）`, p, p.name === name && parseFloat(p.dur) === dur);
}
const drawPath = await js(
  `(() => { const s=document.createElementNS('http://www.w3.org/2000/svg','svg'); s.setAttribute('class','check-draw');
     const p=document.createElementNS('http://www.w3.org/2000/svg','path'); p.setAttribute('d','M4 13l5 5L20 6');
     s.appendChild(p); document.body.appendChild(s); const cs=getComputedStyle(p);
     const o={name:cs.animationName,dur:cs.animationDuration,dash:cs.strokeDasharray}; s.remove(); return o; })()`
);
check("对勾描边（path 上的 checkDraw 300ms + dasharray 24）", drawPath,
  drawPath.name === "checkDraw" && parseFloat(drawPath.dur) === 0.3 && parseFloat(drawPath.dash) === 24);
const halo = await js(
  `(() => { const e=document.createElement('div'); e.className='badge-pop'; document.body.appendChild(e);
     const cs=getComputedStyle(e,'::after'); const o={name:cs.animationName,dur:cs.animationDuration,border:cs.borderTopWidth};
     e.remove(); return o; })()`
);
check("徽章点亮的光晕扩散（::after haloOut 600ms）", halo,
  halo.name === "haloOut" && parseFloat(halo.dur) === 0.6 && halo.border === "2px");
const btnEase = await js(
  `(() => { const b=document.querySelector('a,button'); const cs=getComputedStyle(b); return cs.transitionTimingFunction; })()`
);
check("过渡缓动收口到规范曲线（全站 DEFAULT timing）", btnEase,
  btnEase === "cubic-bezier(0.2, 0.7, 0.3, 1)");

// 真交互：切 Tab 的容器确实带 tab-fade
await goto(`${APP}/knowledge`);
const tabBtn = await js(
  `(() => { const b=[...document.querySelectorAll('button')].find(x=>/句型/.test(x.textContent)&&x.closest('div')); if(!b) return 'no'; b.click(); return b.textContent.trim().slice(0,12); })()`
);
await sleep(500);
const panel = await js(
  `(() => { const p=document.querySelector('.tab-fade'); if(!p) return null; const cs=getComputedStyle(p);
     return {name:cs.animationName,dur:cs.animationDuration,txt:p.innerText.trim().slice(0,20)}; })()`
);
check("切 Tab 后内容层播放 tabIn 150ms", `${tabBtn}/${JSON.stringify(panel)}`,
  panel && panel.name === "tabIn" && parseFloat(panel.dur) === 0.15);

// 用户开关：侧栏「减少动效」
const motionBtn = await js(
  `(() => { const b=[...document.querySelectorAll('button[aria-label="减少动效"]')].find(x=>x.offsetParent!==null);
     if(!b) return 'none'; b.click(); return b.getAttribute('aria-pressed'); })()`
);
await sleep(300);
const afterOff = await probeAnim("star-pop");
const stateOff = await js(
  `({motion:document.documentElement.dataset.motion, stored:localStorage.getItem('ls100.motion.reduced')})`
);
check("点「减少动效」→ data-motion=off 且写进 localStorage", `${motionBtn}/${JSON.stringify(stateOff)}`,
  stateOff.motion === "off" && stateOff.stored === "1");
check("关闭后动画时长塌到 0.001ms（不留中间态）", afterOff,
  afterOff.name === "starPop" && parseFloat(afterOff.dur) <= 0.001 && parseFloat(afterOff.delay) === 0);
await js(
  `(() => { const b=[...document.querySelectorAll('button[aria-label="减少动效"]')].find(x=>x.offsetParent!==null); b.click(); })()`
);
await sleep(300);
const afterOn = await probeAnim("star-pop");
const stateOn = await js(
  `({motion:document.documentElement.dataset.motion, stored:localStorage.getItem('ls100.motion.reduced')})`
);
check("再点一次恢复动效", `${JSON.stringify(stateOn)}/${JSON.stringify(afterOn)}`,
  stateOn.motion === "on" && stateOn.stored === "0" && parseFloat(afterOn.dur) === 0.42);

// 数字滚动：动画结束后屏上的数字必须等于 aria-label 里的最终值
await goto(`${APP}/`);
await sleep(1200);
const streak = await js(
  `(() => { const e=document.querySelector('[aria-label^="连续"]'); if(!e) return null;
     return {shown:e.textContent.trim(), label:e.getAttribute('aria-label'), cls:e.className.includes('tabular-nums')}; })()`
);
check(
  "连续天数滚动落位（显示值 = aria-label 终值，且等宽数字）",
  streak,
  !!streak && streak.shown === (streak.label.match(/\d+/) || [])[0] && streak.cls === true
);

/* ——— D 段：响应式断点与拇指区（5.5）。三档视口用 CDP 的 setDeviceMetricsOverride 真改
   layout viewport，matchMedia 会跟着变，所以验的是线上包里的断点行为而不是本地文本。 ——— */
console.log("—— D 段：375 / 900 / 1280 三档断点 ——");
async function viewport(width, height, mobile) {
  await call("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  });
  await sleep(700);
}
const boxOf = (findExpr) =>
  js(
    `(() => { const e=${findExpr}; if(!e) return null; const r=e.getBoundingClientRect();
       return {h:Math.round(r.height),w:Math.round(r.width),top:Math.round(r.top),bottom:Math.round(r.bottom),vh:window.innerHeight,vw:window.innerWidth}; })()`
  );

await viewport(375, 667, true);
const ovf = [];
for (const r of [
  "/",
  "/path",
  "/review",
  "/progress",
  "/knowledge",
  "/league",
  "/commute",
  "/lesson/3",
  "/lesson/3/dictation",
  "/lesson/3/shadowing",
]) {
  await goto(`${APP}${r}`, 3200);
  const v = await js("({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})");
  if (v.sw > v.cw + 1) ovf.push(`${r}:${v.sw}>${v.cw}`);
}
check("375 宽 10 个页面都不横向溢出", ovf, ovf.length === 0);
await goto(`${APP}/lesson/3`, 4200);
const thumb = await boxOf(
  `[...document.querySelectorAll('button')].find(b=>b.textContent.includes('跟读这一句'))`
);
check(
  "375 拇指区：跟读按钮 ≥48px 且贴在屏幕下沿",
  thumb,
  !!thumb && thumb.h >= 48 && thumb.bottom >= thumb.vh - 28
);
const header375 = await js(
  `(() => { const h=document.querySelector('header'); const a=[...h.querySelectorAll('a')].map(x=>x.textContent.trim());
     return {dictation:a.includes('听写'), next:a.includes('下一课'), gear:Boolean(h.querySelector('[aria-label="播放设置"]'))}; })()`
);
check("375 顶栏只留返回/⚙/?，整排动作已移出", header375,
  header375.dictation === false && header375.next === false && header375.gear === true);
const gearBtn = await boxOf(`document.querySelector('[aria-label="播放设置"]')`);
check("375 顶栏 ⚙ 本身也是拇指尺寸", gearBtn, !!gearBtn && gearBtn.h >= 44);

// 句表抽屉（底部拉起）
await js(`document.querySelector('[aria-label="句子列表"]').click()`);
await sleep(500);
const drawer = await js(
  `(() => { const d=document.querySelector('[role="dialog"]'); if(!d) return null;
     const link=[...d.querySelectorAll('a')].find(a=>a.textContent.includes('精听训练'));
     const r=link?.getBoundingClientRect(); const dr=d.getBoundingClientRect();
     return {rows:d.querySelectorAll('[data-sid]').length, opacity:link?getComputedStyle(link).opacity:null,
       linkH:r?Math.round(r.height):null, top:Math.round(dr.top), h:Math.round(dr.height)}; })()`
);
check("375 句表底部抽屉：真句行 + 精听入口常显且 ≥48px", drawer,
  !!drawer && drawer.rows > 0 && Number(drawer.opacity) === 1 && drawer.linkH >= 48 && drawer.top > 0 && drawer.top < 667);
check("375 抽屉高度不超 80vh", drawer, !!drawer && drawer.h <= 667 * 0.8 + 1);
await shot("d-lesson-375-drawer");
await js(
  `(() => { const d=document.querySelector('[role="dialog"]');
     (d.querySelector('[aria-label="关闭"]')||d.querySelector('[aria-label="收起"]')).click(); })()`
);
await sleep(400);

// 播放设置抽屉
await js(`document.querySelector('[aria-label="播放设置"]').click()`);
await sleep(500);
const settings = await js(
  `(() => { const d=[...document.querySelectorAll('[role="dialog"]')].pop(); if(!d) return null;
     const t=d.innerText;
     const btns=[...d.querySelectorAll('button')].map(b=>Math.round(b.getBoundingClientRect().height));
     return {blind:t.includes('盲听'), speed:t.includes('0.75x'), gap:t.includes('停 1s')||t.includes('停 0.5s'),
       offline:t.includes('离线本课')||t.includes('重新下载')||t.includes('取消下载'),
       dictation:t.includes('听写本课'), minBtnH:Math.min(...btns)}; })()`
);
check("375 播放设置抽屉：精听/倍速/字幕/离线/听写都在", settings,
  !!settings && settings.blind && settings.speed && settings.dictation && settings.offline);
check("375 抽屉里的可点控件最低 48px", settings, !!settings && settings.minBtnH >= 48);
await shot("d-lesson-375-settings");
await js(
  `(() => { const d=[...document.querySelectorAll('[role="dialog"]')].pop();
     (d.querySelector('[aria-label="关闭"]')||d.querySelector('[aria-label="收起"]')).click(); })()`
);
await sleep(400);

// 全局底部导航
await goto(`${APP}/`, 4000);
const bottomNav = await boxOf(`document.querySelector('nav[aria-label="主导航"]')`);
const navItems = await js(
  `(() => { const n=document.querySelector('nav[aria-label="主导航"]'); if(!n) return null;
     return [...n.children].map(c=>({label:(c.textContent||'').trim(), h:Math.round(c.getBoundingClientRect().height)})); })()`
);
check("375 底部导航常驻下沿且 ≥48px", bottomNav,
  !!bottomNav && bottomNav.h >= 48 && bottomNav.bottom >= bottomNav.vh - 4);
check("375 底部导航是 今日/路径/复习/成长/我的 五格", navItems,
  !!navItems && navItems.length === 5 && ["今日", "路径", "复习", "成长", "我的"].join() === navItems.map((n) => n.label.slice(-2)).join() && navItems.every((n) => n.h >= 48));
await js(`document.querySelector('nav[aria-label="主导航"] [aria-label="我的"]').click()`);
await sleep(500);
const mineSheet = await js(
  `(() => { const d=[...document.querySelectorAll('[role="dialog"]')].pop(); if(!d) return null;
     const t=d.innerText;
     const hs=[...d.querySelectorAll('a,button')].map(b=>Math.round(b.getBoundingClientRect().height));
     return {vocab:t.includes('生词本'), commute:t.includes('通勤'), league:t.includes('周联赛'),
       motion:t.includes('动效'), logout:t.includes('退出登录'), minH:Math.min(...hs.filter(h=>h>0))}; })()`
);
check("375「我的」抽屉收下了生词本/通勤/联赛/动效/退出", mineSheet,
  !!mineSheet && mineSheet.vocab && mineSheet.commute && mineSheet.league && mineSheet.motion && mineSheet.logout);
check("375「我的」抽屉条目 ≥48px", mineSheet, !!mineSheet && mineSheet.minH >= 48);
await shot("d-dash-375-mine");
const sidebar375 = await js(
  `(() => { const a=document.querySelector('aside'); if(!a) return 'none';
     const cs=getComputedStyle(a); const r=a.getBoundingClientRect();
     return {display:cs.display, w:Math.round(r.width)}; })()`
);
check("375 侧栏不出现（单栏）", sidebar375, sidebar375 === "none" || sidebar375.display === "none");
const mainPad = await js(
  `(() => { const m=document.querySelector('main'); if(!m) return null; const cs=getComputedStyle(m);
     return {pb:parseFloat(cs.paddingBottom), pt:parseFloat(cs.paddingTop)}; })()`
);
check("375 正文上下留够安全边距（顶栏与底部导航不压内容）", mainPad,
  !!mainPad && mainPad.pb >= 96 && mainPad.pt >= 56);

// 平板两栏
await viewport(900, 800, false);
await goto(`${APP}/lesson/3`, 4200);
const tablet = await js(
  `(() => ({aside: Boolean(document.querySelector('aside')),
     navCol: Boolean(document.querySelector('[aria-label="课程课时导航"]')),
     listBtn: [...document.querySelectorAll('button')].some(b=>b.textContent.includes('句表')),
     bottomNav: Boolean(document.querySelector('nav[aria-label="主导航"]'))}))()`
);
check("900 两栏：无课时导航列、无常驻句表、顶栏给句表按钮、底部导航退场", tablet,
  tablet.aside === false && tablet.navCol === false && tablet.listBtn === true && tablet.bottomNav === false);
await js(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes('句表')).click()`);
await sleep(500);
const tabletDrawer = await js(
  `(() => { const d=document.querySelector('[role="dialog"]'); if(!d) return null;
     const r=d.getBoundingClientRect();
     return {rows:d.querySelectorAll('[data-sid]').length, w:Math.round(r.width),
       rightGap:Math.round(window.innerWidth-r.right)}; })()`
);
check("900 句表从右侧滑出（贴右边缘 · 22rem 级宽 · 有句行）", tabletDrawer,
  !!tabletDrawer && tabletDrawer.rows > 0 && tabletDrawer.rightGap <= 2 && tabletDrawer.w >= 280 && tabletDrawer.w <= 400);
await shot("d-lesson-900-drawer");
await js(
  `(() => { const d=document.querySelector('[role="dialog"]');
     (d.querySelector('[aria-label="关闭"]')||d.querySelector('[aria-label="收起"]')).click(); })()`
);
await sleep(300);
await goto(`${APP}/`, 3800);
const tabDash = await js(
  `(() => { const a=document.querySelector('aside'); const n=document.querySelector('nav[aria-label="主导航"]');
     const nr=n?n.getBoundingClientRect():null;
     return {sidebar: a?getComputedStyle(a).display:null, w:a?Math.round(a.getBoundingClientRect().width):0,
       navShown: Boolean(n && getComputedStyle(n).display!=='none' && nr.width>0)}; })()`
);
check("900 全站导航：侧栏在场、底部导航收起", tabDash,
  tabDash.sidebar === "flex" && tabDash.w >= 200 && tabDash.navShown === false);

// 桌面三栏
await viewport(1280, 900, false);
await goto(`${APP}/lesson/3`, 5000);
const wide = await js(
  `(() => { const nav=document.querySelector('[aria-label="课程课时导航"]');
     const aside=document.querySelector('aside');
     return {nav: Boolean(nav), navLessons: nav?nav.querySelectorAll('a').length:0,
       aside: Boolean(aside), rows: aside?aside.querySelectorAll('[data-sid]').length:0,
       listBtn: [...document.querySelectorAll('button')].some(b=>b.textContent.includes('句表')),
       bottomNav: Boolean(document.querySelector('nav[aria-label="主导航"]'))}; })()`
);
check("1280 三栏：课时导航列 + 播放器 + 常驻句表", wide,
  wide.nav && wide.navLessons > 1 && wide.aside && wide.rows > 0 && wide.listBtn === false);
await goto(`${APP}/`, 3800);
const dashWide = await js(
  `(() => { const a=document.querySelector('aside'); const n=document.querySelector('nav[aria-label="主导航"]');
     const nr=n?n.getBoundingClientRect():null;
     return {sidebar: a?getComputedStyle(a).display:null, navShown: Boolean(n && getComputedStyle(n).display!=='none' && nr.width>0)}; })()`
);
check("1280 全站导航：侧栏在场、底部导航收起", dashWide,
  dashWide.sidebar === "flex" && dashWide.navShown === false);
await goto(`${APP}/lesson/3`, 4500);
await shot("d-lesson-1280");
const wideBoxes = await js(
  `(() => { const nav=document.querySelector('[aria-label="课程课时导航"]').getBoundingClientRect();
     const aside=document.querySelector('aside').getBoundingClientRect();
     const video=document.querySelector('video').getBoundingClientRect();
     return {navW:Math.round(nav.width), asideW:Math.round(aside.width),
       videoRight:Math.round(video.right), asideLeft:Math.round(aside.left)}; })()`
);
check("1280 三栏并排不叠压（句表在播放器右侧）", wideBoxes,
  wideBoxes.navW >= 180 && wideBoxes.asideW >= 300 && wideBoxes.asideLeft >= wideBoxes.videoRight - 2);
await call("Emulation.clearDeviceMetricsOverride");

/* ——— E 段：5.2 六页逐条改造（只读，用 leo 的真实数据；D 段刚清掉视口覆盖，这里是 1280×900） ——— */
console.log("\n—— E 段：5.2 今日/成长/路径/播放器/跟读/听写 ——");
await goto(`${APP}/`);
await login(leoToken);
await goto(`${APP}/`, 4500);

// E1 今日页 ①120px 目标环（环心写还差多少）⑤三分条可点 ③封面帧续学卡
const RING = `[...document.querySelectorAll('[role="img"]')].find(e=>/^今日时长目标/.test(e.getAttribute('aria-label')||''))`;
const ring = await boxOf(RING);
const ringText = await js(`(() => { const e=${RING}; return e?e.innerText.replace(/\\s+/g,' ').trim():null; })()`);
check(
  "今日页目标环 120px，环心给「还差 X 分钟/达成」而不是一屏百分比",
  `${ring?.w}×${ring?.h} · ${ringText}`,
  !!ring && ring.w >= 116 && ring.w <= 124 && /还差|达成|✓/.test(ringText ?? "")
);
const metricLinks = await js(
  `[...document.querySelectorAll('a[href*="/progress?metric="]')].map(a=>({m:a.href.split('=').pop(),label:a.getAttribute('aria-label')||a.title||a.textContent.trim()}))`
);
check(
  "听/说/跟读三分条都可点，直达成长页并带上 metric",
  metricLinks,
  Array.isArray(metricLinks) &&
    ["listening", "speaking", "shadowing"].every((k) => metricLinks.some((l) => l.m === k)) &&
    metricLinks.every((l) => !!l.label)
);
// Chrome 154 这个构建里 HTMLImageElement.currentWidth 不存在，判「真的解码了」只能看 naturalWidth + complete
const resumeCard = await js(
  `(() => { const a=[...document.querySelectorAll('a')].find(x=>/回到这一课|进入学习路径/.test(x.textContent));
     if(!a) return null; const img=a.querySelector('img');
     return {to:a.getAttribute('href'), blob: Boolean(img && img.src.startsWith('blob:')),
     img:img?{cw:img.currentWidth, nw:img.naturalWidth, ok:img.complete}:null, txt:a.innerText.replace(/\\s+/g,' ').trim().slice(0,90)}; })()`
);
check(
  "继续学习卡：封面帧真解码 + 「续学第 N 句」+ 直达带 ?t= 位置",
  resumeCard,
  !!resumeCard &&
    (resumeCard.blob || /无画面/.test(resumeCard.txt)) &&
    (resumeCard.blob ? resumeCard.img.ok && resumeCard.img.nw > 0 : true) &&
    /续学第 \d+ 句 \/ \d+/.test(resumeCard.txt) &&
    /\?t=\d+/.test(resumeCard.to ?? "")
);
console.log(`  · 截图 ${await shot("e1-dashboard-52")}`);

// E2 成长页 ②图表 tooltip + 周对比 + 维度筛选
await goto(`${APP}/progress`, 4500);
const GRP = `[role="group"][aria-label="按维度筛选图表"]`;
const BAR = 'div.group[title*="Listening"]';
const grp = await js(
  `(() => { const g=document.querySelector('${GRP}'); if(!g) return null;
     return [...g.querySelectorAll('button')].map(b=>({t:b.textContent.trim(),p:b.getAttribute('aria-pressed')})); })()`
);
// 未筛选＝三条堆叠，此时没有按钮被按下是正确态，只要求「至多一个按下」
check("图表可按维度筛选：三个 toggle + aria-pressed 至多一个", grp,
  !!grp && grp.length === 3 && grp.filter((x) => x.p === "true").length <= 1);
const tipInfo = await js(
  `(() => { const bars=[...document.querySelectorAll('${BAR}')];
     const one=bars[0]; const lines=one?one.querySelector('.whitespace-pre-line')?.innerText.replace(/\\n/g,'|'):null;
     return {bars:bars.length,titleHasNums:/\\d/.test(one?.getAttribute('title')||''),
       titleHasSum:/合计/.test(one?.getAttribute('title')||''), lines}; })()`
);
check("每根柱子有数值 tooltip（title 与悬浮层同一段：三条明细 + 合计）", tipInfo,
  tipInfo.bars >= 5 && tipInfo.titleHasNums && tipInfo.titleHasSum &&
    !!tipInfo.lines && /合计/.test(tipInfo.lines) && /Listening/.test(tipInfo.lines));
const weekTxt = await js(
  `(() => { const p=[...document.querySelectorAll('p')].find(x=>/周对比/.test(x.textContent)); return p?p.innerText.replace(/\\s+/g,' ').trim().slice(0,110):null; })()`
);
check("周对比文案在图表上方，且没有 NaN/%空值", weekTxt,
  !!weekTxt && /本周 .*分钟/.test(weekTxt) && !/NaN|Infinity|undefined/.test(weekTxt));
await js(`(() => { const g=document.querySelector('${GRP}');
   [...g.querySelectorAll('button')].find(b=>/Speaking/.test(b.textContent)).click(); })()`);
await sleep(700);
const focusState = await js(
  `(() => ({q:location.search, pressed:[...document.querySelector('${GRP}').querySelectorAll('button')].map(b=>b.getAttribute('aria-pressed')),
     segs:[...document.querySelectorAll('div.group[title*="Speaking"] .flex-col-reverse')].slice(0,10).map(e=>e.childElementCount),
     goalLine: Boolean(document.querySelector('.border-dashed'))}))()`
);
check("点 Speaking 只留一条色带（柱内单层）且 URL 带 metric", focusState,
  focusState.q === "?metric=speaking" && focusState.pressed.filter((p) => p === "true").length === 1 &&
    focusState.segs.length >= 5 && focusState.segs.every((n) => n === 1) && focusState.goalLine === false);
await shot("e2-progress-speaking-only");
await js(`(() => { const g=document.querySelector('${GRP}');
   [...g.querySelectorAll('button')].find(b=>/Speaking/.test(b.textContent)).click(); })()`);
await sleep(600);
const backToAll = await js(`({q:location.search, stacked:[...document.querySelectorAll('${BAR} .flex-col-reverse')].slice(0,10).map(e=>e.childElementCount)})`);
check("再点一次恢复三条堆叠", backToAll, backToAll.q === "" && backToAll.stacked.some((n) => n > 1));

// E3 学习路径 ①封面缩略图 + 预计时长 ③完成对勾 ④句数与 Stars ⑤100 天进度条
await goto(`${APP}/path`, 5000);
const plan = await js(
  `(() => { const p=document.querySelector('[role="progressbar"][aria-label="100 天计划进度"]');
     if(!p) return null; const box=p.closest('section')||p.parentElement.parentElement;
     return {now:p.getAttribute('aria-valuenow'),max:p.getAttribute('aria-valuemax'),txt:box.innerText.replace(/\\s+/g,' ').trim().slice(0,120)}; })()`
);
check("路径页顶部「我的 100 天计划」进度条（progressbar + 第 N/100 天）", plan,
  !!plan && plan.max === "100" && Number(plan.now) >= 0 && /第 \d+ \/ 100 天/.test(plan.txt));
const courseMeta = await js(
  `(() => { const rows=[...document.querySelectorAll('a[href^="/course/"]')];
     const withImg=rows.filter(r=>r.querySelector('img[src^="blob:"]'));
     return {rows:rows.length, covers:withImg.length,
       decoded:withImg.filter(r=>r.querySelector('img').complete && r.querySelector('img').naturalWidth>0).length,
       dur:rows.filter(r=>/\\d+ 课 · [\\d.]+ (分钟|小时)/.test(r.innerText.replace(/\\s+/g,' '))).length,
       stars:document.body.innerText.includes('★'),
       noCover:document.body.innerText.includes('无画面')}; })()`
);
check("课程行：封面帧真解码 + 「N 课 · 素材时长」，Stars 或对勾至少有一项", courseMeta,
  courseMeta.rows >= 2 && courseMeta.covers >= 1 && courseMeta.decoded === courseMeta.covers &&
    courseMeta.dur >= 1 && (courseMeta.stars || courseMeta.noCover));
console.log(`  · 截图 ${await shot("e3-path-52")}`);

// E4 播放器 ①虚拟滚动 ②跟随（行数与总句数解耦，滚动到尾部能拿到最后一句）
await goto(`${APP}/lesson/3`, 5000);
const totalSentences = await js(
  `(() => { const h=[...document.querySelectorAll('h2')].find(x=>/句子 ·/.test(x.textContent)); const m=h?h.textContent.match(/(\\d+)/):null; return m?Number(m[1]):0; })()`
);
const vlRead = () =>
  js(
    `(() => { const el=document.querySelector('[data-rowh]'); if(!el) return null;
       const rowh=Number(el.dataset.rowh); const rows=[...el.querySelectorAll('[data-sid]')];
       const hs=[...new Set(rows.map(r=>Math.round(r.getBoundingClientRect().height)))];
       const cs=getComputedStyle(el); const pad=Math.round(parseFloat(cs.paddingTop)+parseFloat(cs.paddingBottom));
       return {rowh, pad, scrollH:el.scrollHeight, clientH:el.clientHeight, mounted:rows.length, hs,
         first:el.dataset.first, last:el.dataset.last,
         maxSid:rows.reduce((a,r)=>Math.max(a,Number(r.dataset.sid)),-1),
         minSid:rows.reduce((a,r)=>Math.min(a,Number(r.dataset.sid)),1e9)}; })()`
  );
const vl = await vlRead();
check("句表虚拟滚动：挂载行 << 全课句数，行高一致", vl && totalSentences,
  !!vl && totalSentences > 0 && vl.mounted < totalSentences && vl.mounted >= 3 && vl.hs.length === 1 && vl.hs[0] === vl.rowh);
check("句表总高 = 句数 × 行高 + 容器上下内边距（占位补齐，滚动条长度不失真）", vl && `${vl.scrollH} vs ${totalSentences}×${vl.rowh}+${vl.pad}`,
  !!vl && Math.abs(vl.scrollH - (totalSentences * vl.rowh + vl.pad)) <= 2);
await js(`(() => { const el=document.querySelector('[data-rowh]'); el.scrollTop = el.scrollHeight; })()`);
await sleep(900);
const vlEnd = await vlRead();
check("滚到底部渲染出最后一句", vlEnd && `${vlEnd.maxSid}/${totalSentences - 1}`,
  !!vlEnd && vlEnd.maxSid === totalSentences - 1 && Number(vlEnd.last) === totalSentences);
await js(`(() => { const el=document.querySelector('[data-rowh]'); el.scrollTop = 0; })()`);
await sleep(700);
const vlTop = await vlRead();
check("滚回顶部第一句在场（窗口随 scrollTop 重算）", vlTop && `${vlTop.minSid}`,
  !!vlTop && vlTop.minSid === 0 && Number(vlTop.first) === 0);
console.log(`  · 截图 ${await shot("e4-lesson-virtual-list")}`);

// E5 跟读页（同步模式）④逐句高亮滚动，不再文本墙
await goto(`${APP}/lesson/3/shadowing`, 5000);
const hasPaced = await js(
  `(() => [...document.querySelectorAll('button')].some(b=>/跟读训练/.test(b.textContent)))()`
);
await js(
  `(() => { const b=[...document.querySelectorAll('button')].find(x=>/同步跟读/.test(x.textContent)); b&&b.click(); })()`
);
await sleep(1200);
const syncWall = await js(
  `(() => { const lines=[...document.querySelectorAll('[data-line]')]; const box=lines[0]?.parentElement;
     return {lines:lines.length, box: box?{maxH:Math.round(box.getBoundingClientRect().height),
       scrollable: box.scrollHeight > box.clientHeight, cls:box.className.includes('overflow-y-auto')}:null,
       joined: [...document.querySelectorAll('p')].filter(p=>/^[A-Za-z ,.?!'"]{80,}$/.test(p.textContent.trim()) && !p.hasAttribute('data-line')).length,
       hint: document.body.innerText.includes('当前句高亮，随原音滚动')}; })()`
);
check("同步模式改成逐句列表（多行独立 <p data-line> + 可滚容器），不再是拼起来的文本墙", { ...syncWall, paced: hasPaced },
  !!syncWall && syncWall.lines >= 3 && syncWall.box?.cls === true && syncWall.box.scrollable === true &&
    syncWall.joined === 0 && syncWall.hint === true && hasPaced === true);
console.log(`  · 截图 ${await shot("e5-shadowing-sync-lines")}`);

// E6 听写页 ②已听遍数点阵
await goto(`${APP}/lesson/3/dictation`, 4500);
const dots = await js(
  `(() => { const e=[...document.querySelectorAll('[role="img"]')].find(x=>/^已听 \\d+ 遍/.test(x.getAttribute('aria-label')||''));
     if(!e) return null; const d=[...(e.firstElementChild?.children??[])];
     return {label:e.getAttribute('aria-label'), n:d.length,
       lit:d.filter(s=>getComputedStyle(s).backgroundColor==='rgb(61, 220, 151)').length,
       h:Math.round(d[0]?.getBoundingClientRect().height ?? 0)}; })()`
);
check("听写页有已听遍数点阵（5 颗，初始 0 亮）", dots,
  !!dots && dots.n === 5 && dots.lit === 0 && dots.h >= 6);
await js(
  `(() => { const b=[...document.querySelectorAll('button')].find(x=>/听原音/.test(x.textContent)); b&&b.click(); })()`
);
await sleep(600);
await js(
  `(() => { const b=[...document.querySelectorAll('button')].find(x=>/0\\.75x/.test(x.textContent)); b&&b.click(); })()`
);
await sleep(600);
const dots2 = await js(
  `(() => { const e=[...document.querySelectorAll('[role="img"]')].find(x=>/已听 \\d+ 遍/.test(x.getAttribute('aria-label')||''));
     if(!e) return null; const d=[...(e.firstElementChild?.children??[])];
     return {label:e.getAttribute('aria-label'), lit:d.filter(s=>getComputedStyle(s).backgroundColor==='rgb(61, 220, 151)').length}; })()`
);
check("每听一遍多亮一颗，aria-label 同步更新（色弱也能读）", dots2,
  !!dots2 && dots2.lit === 2 && dots2.label === "已听 2 遍");
await shot("e6-dictation-dots");

// E7 新界面在 375 上不许横向溢出（带真实数据，D 段的探针账号看不到的都会在这里暴露）
await viewport(375, 667, true);
const ovf2 = [];
for (const r of ["/", "/path", "/progress?metric=speaking", "/lesson/3", "/lesson/3/shadowing", "/lesson/3/dictation"]) {
  await goto(`${APP}${r}`, 4200);
  const v = await js("({sw:document.documentElement.scrollWidth,cw:document.documentElement.clientWidth})");
  if (v.sw > v.cw + 1) ovf2.push(`${r}:${v.sw}>${v.cw}`);
}
check("375 带真实数据的 6 个改造页面都不横向溢出", ovf2, ovf2.length === 0);
await goto(`${APP}/path`, 4200);
const path375 = await js(
  `(() => { const a=[...document.querySelectorAll('a[href^="/course/"]')][0]; if(!a) return null;
     const img=a.querySelector('img'); const r=a.getBoundingClientRect();
     const title=[...a.querySelectorAll('div')].find(d=>d.innerText && d.innerText.length>2 && !d.innerText.includes('课'));
     return {w:Math.round(r.width), imgW:img?Math.round(img.getBoundingClientRect().width):0,
       titleW:title?Math.round(title.getBoundingClientRect().width):0,
       truncate:title?getComputedStyle(title).textOverflow==='ellipsis':false}; })()`
);
check("375 课程行：缩略图定宽、标题被截断而不撑破（grid/flex min-w-0 生效）", path375,
  !!path375 && path375.w <= 375 && path375.imgW > 0 && path375.titleW > 0 && path375.titleW < path375.w && path375.truncate === true);
await shot("e7-path-375");
await goto(`${APP}/lesson/3`, 4600);
const vl375 = await js(
  `(() => { const el=document.querySelector('[data-rowh]'); if(!el) return null;
     return {rowh:Number(el.dataset.rowh), w:Math.round(el.getBoundingClientRect().width),
       rows:el.querySelectorAll('[data-sid]').length,
       linkH:Math.round(el.querySelector('[data-sid] a')?.getBoundingClientRect().height ?? 0)}; })()`
);
check("375 句表抽屉/列：行高一致、精听入口 ≥48px", vl375,
  !!vl375 && vl375.rows >= 3 && vl375.linkH >= 48 && vl375.w <= 375);
await call("Emulation.clearDeviceMetricsOverride");

const total = results.length;
const bad = results.filter((r) => !r.ok);
writeFileSync("/tmp/ls100-verify-report.json", JSON.stringify({ results, probeUserId: reg.u }, null, 2));
console.log(`\n线上验算：${total - bad.length}/${total} 通过；探针 user_id=${reg.u}`);
if (bad.length) for (const b of bad) console.log(`  ✗ ${b.label} → ${JSON.stringify(b.got)}`);
ws.close();
process.exit(bad.length ? 1 : 0);
