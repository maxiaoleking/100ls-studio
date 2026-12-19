// ==UserScript==
// @name         100LS Web Clipper（技术文档划词一键入 FSRS）
// @namespace    http://your-server.example.com:8443/
// @version      0.1.0
// @description  阅读 Aruba / FortiGate / F5 等英文技术文档时，划词一键存入 100LS 生词本并排入 FSRS 复习队列
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      your-server.example.com
// ==/UserScript==

(function () {
  "use strict";

  const API_BASE = "https://your-server.example.com:8443/api/v1";

  GM_registerMenuCommand("设置 100LS Token", () => {
    const cur = GM_getValue("ls100_token", "");
    const next = window.prompt("粘贴你的 100LS JWT Token（浏览器 LocalStorage ls100.auth 中获取）", cur);
    if (next !== null) GM_setValue("ls100_token", next.trim());
  });

  const btn = document.createElement("button");
  btn.textContent = "⚡ 存入 100LS";
  Object.assign(btn.style, {
    position: "fixed",
    zIndex: "2147483647",
    display: "none",
    padding: "6px 12px",
    borderRadius: "999px",
    border: "1px solid rgba(83,58,253,0.45)",
    background: "#533afd",
    color: "#ffffff",
    fontSize: "12px",
    fontWeight: "600",
    cursor: "pointer",
    boxShadow: "0 6px 18px rgba(0,0,0,0.22)",
  });
  document.body.appendChild(btn);

  let selectedWord = "";
  let selectedContext = "";

  function hideBtn() {
    btn.style.display = "none";
  }

  document.addEventListener("mouseup", (ev) => {
    if (ev.target === btn) return;
    const sel = window.getSelection();
    const raw = (sel ? sel.toString() : "").trim();
    if (!raw || raw.length > 60 || !/[A-Za-z]/.test(raw)) {
      hideBtn();
      return;
    }
    selectedWord = raw;
    const node = sel.anchorNode;
    const parentText = node && node.parentElement ? (node.parentElement.textContent || "").trim() : "";
    selectedContext = parentText.slice(0, 260);
    btn.style.left = `${Math.min(window.innerWidth - 130, Math.max(8, ev.clientX + 8))}px`;
    btn.style.top = `${Math.min(window.innerHeight - 44, Math.max(8, ev.clientY + 12))}px`;
    btn.textContent = "⚡ 存入 100LS";
    btn.style.display = "block";
  });

  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const token = GM_getValue("ls100_token", "");
    if (!token) {
      btn.textContent = "请先在油猴菜单设置 Token";
      setTimeout(hideBtn, 1800);
      return;
    }
    btn.textContent = "保存中…";
    GM_xmlhttpRequest({
      method: "POST",
      url: `${API_BASE}/ingest/clip`,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      data: JSON.stringify({
        word: selectedWord,
        context_sentence: selectedContext,
        source_url: location.href,
        auto_review: true,
      }),
      onload(resp) {
        if (resp.status >= 200 && resp.status < 300) {
          btn.textContent = "✓ 已入 FSRS";
        } else {
          btn.textContent = `失败 (${resp.status})`;
        }
        setTimeout(hideBtn, 1200);
      },
      onerror() {
        btn.textContent = "连接失败";
        setTimeout(hideBtn, 1400);
      },
    });
  });
})();
