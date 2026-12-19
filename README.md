# 100LS Studio

[![CI](https://github.com/maxiaoleking/100ls-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/maxiaoleking/100ls-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Backend: FastAPI](https://img.shields.io/badge/Backend-FastAPI-009688.svg)](backend/)
[![Frontend: React + PWA](https://img.shields.io/badge/Frontend-React%20%2B%20PWA-61dafb.svg)](frontend/)
[![SRS: py-fsrs](https://img.shields.io/badge/SRS-FSRS-533afd.svg)](backend/app/services/srs.py)

**自托管的一体化 100LS 语言学习工作台** —— 把 **精听 → 跟读 / 静音逐词拼打 → 一键查词 & AI 拆解 → FSRS 间隔复习 → 技术文档划词采集** 串成一条跨设备实时同步（Mac / iPad / 手机 PWA）的学习闭环。

设计初衷是解决传统语言工具「功能割裂、只看不说、难以坚持」三大痛点，并以**可插拔多语种底座（`LanguagePlugin`）**面向长期学习（当前内置英语插件，预留日语/西语扩展协议）。

---

## 核心特性

- **北极星驾驶舱（One-Screen Bento Dashboard）**
  - 核心指标：**每周闭环掌握句数**（听懂 → 开口跟读或静音拼打 → 至少 1 次 FSRS 复习），拒绝挂机刷时长。
  - 三项护栏指标：本周开口跟读句数、今日 FSRS 复习清零率、本周生词沉淀数。
  - 每日自动生成 **「今日 5 句闭环任务」**，一键进入锁定目标句的单句循环模式。
- **单屏沉浸视频/音频工作台（Lesson）**
  - 原生支持 Video + SRT 与 **Audio-only + 文本**（如《新概念英语》等纯音频教材）。
  - **硬锁定单句循环（Loop）**、A-B 复读、逐句停顿、变速（0.5x–1.25x）、盲听遮罩、点击任意单词即查即收。
  - 响应式三端布局：桌面宽屏三栏、iPad 横屏自动折叠剧集栏释放画面空间、手机底部拇指操控。
- **双轨主动输出（解决“环境不方便开口”）**
  - **开口跟读（Shadowing）**：录音回放对比 + 可选本机 `faster-whisper` 按需加载服务（CPU `int8`，空闲 5 分钟自动卸载）输出词级漏读/错读标红。
  - **静音逐词拼打（Earthworm 风格）**：隐藏目标语显示下划线词槽与中文提示，空格/回车即时判定，进度直存 PostgreSQL，Mac 与 iPad 实时同步。
- **统一 FSRS 记忆中枢（替代外部独立背词工具）**
  - 官方 `py-fsrs` 调度（目标保持率 `0.9`），查词弹窗支持 **「⚡ 一键收藏并加入 FSRS 复习」**。
  - 复习页内置 **Qwerty-learner 风格拼写跟写开关**，同时保留 **Anki TSV 导出** 作为数据主权逃生通道。
- **AI 语境解析 + 技术文档划词采集**
  - 接入任意 **OpenAI 兼容 LLM 端点**（`LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`），查词弹窗内置 **「✨ AI 句法拆解」** 与 **「🧠 AI 技术语境」**。
  - 内置 **Tampermonkey 油猴脚本**（`/100ls-clipper.user.js`）+ `POST /api/v1/ingest/clip`，阅读英文技术文档时划词一键入 FSRS 并自动标记 `[tech-core]` 词汇。
- **渐进式多语种底座（`LanguagePlugin`）**
  - 数据表已兼容 `language_code` / `native_lang` / `reading_hint`（假名/拼音/音标），词典、分词、Diff 标准化与 ASR 语种均抽离为插件协议。

---

## 系统架构

```mermaid
flowchart TB
    subgraph Clients["多端访问（Mac / iPad / 手机 PWA）"]
        Web["100LS Frontend (React + Vite + Tailwind PWA)"]
        Clipper["100LS Web Clipper (Userscript)"]
    end

    subgraph Stack["Docker Compose Stack"]
        NGX["Nginx (SPA + Range 流式媒体 + 反代)"]
        API["FastAPI Backend (REST /api/v1)"]
        DB["PostgreSQL 16 (单一事实来源)"]
    end

    subgraph Optional["可选本地/外部增强服务"]
        Whisper["whisper-worker (faster-whisper CPU int8, 空闲自动卸载)"]
        LLM["OpenAI 兼容 LLM API (句法/技术语境解释)"]
    end

    Web --> NGX --> API --> DB
    Clipper --> NGX
    API --> Whisper
    API --> LLM
```

---

## 快速开始（Docker Compose）

### 1. 克隆并配置环境变量

```bash
git clone https://github.com/maxiaoleking/100ls-studio.git
cd 100ls-studio
cp .env.example .env
# 编辑 .env，设置 DB_PASSWORD / SECRET_KEY / BOOTSTRAP_PASSWORD
```

### 2. 准备离线词典与媒体目录（可选）

- 离线英汉词典：运行 `scripts/build_dictionary.py` 生成 `backend/app/data/dict/ecdict.sqlite`（仓库不含大体积 sqlite 与任何受版权保护的视频/字幕文件）。
- 媒体素材目录按「级 → 课程 → 课时」放置：
  ```text
  media-source/
  ├── Level 03 - 新概念英语/
  │   └── NCE 1/
  │       ├── lesson01.mp3
  │       └── lesson01.srt
  └── Level 09 - 真实影视/
      └── Example Movie/
          ├── clip01.mp4
          └── clip01.srt
  ```

### 3. 启动服务

```bash
docker compose up -d --build
```

后端容器启动时会自动执行 `alembic upgrade head` 完成数据库迁移。登录后点击扫描或调用 `POST /api/v1/admin/scan-media` 即可导入素材。

### 4. 可选：启用按需加载 Whisper 跟读服务

```bash
# 使用已安装 faster-whisper 的 Python 虚拟环境运行：
WHISPER_BIND=127.0.0.1 WHISPER_PORT=8302 WHISPER_MODEL=small WHISPER_IDLE_SECONDS=300 \
  python whisper-worker/server.py
```

默认首次请求才懒加载模型，**连续 5 分钟无请求自动卸载并回收内存**。

### 5. 可选：启用技术文档 Web Clipper

浏览器安装 Tampermonkey 后访问 `https://<your-host>/100ls-clipper.user.js` 安装脚本，在油猴菜单填入登录后的 JWT Token 即可划词一键入 FSRS。

---

## 项目结构

```text
100ls-studio/
├── backend/
│   ├── app/
│   │   ├── api/            # auth, content, knowledge, progress, review, statistics, ingest, ai, languages
│   │   ├── models/         # SQLAlchemy 2.0 ORM（已含 language_code / reading_hint）
│   │   ├── plugins/        # 多语种插件协议 (base.py / en.py / registry.py)
│   │   └── services/       # FSRS 调度, 离线词典, 媒体导入, 播放预处理
│   ├── alembic/            # 数据库迁移脚本
│   └── tests/              # pytest 单元测试与接口回归测试
├── frontend/
│   ├── public/             # PWA manifest, Service Worker, 100ls-clipper.user.js
│   └── src/                # React + TypeScript + Tailwind 单屏工作台与 Bento 驾驶舱
├── whisper-worker/         # 轻量零依赖 HTTP + faster-whisper 按需加载词级 Diff 服务
├── nginx/                  # 宿主反代参考配置
├── scripts/                # 部署、备份、恢复、词典构建脚本
├── docker-compose.yml
├── CONTRIBUTING.md
└── LICENSE
```

---

## 路线图

- [x] **P0**：北极星驾驶舱（35 句/周闭环 + 3 项护栏）、单句循环目标锁定、一键收词入 FSRS
- [x] **P1**：Earthworm 风格静音逐词拼打、FSRS 内联拼写跟写、Anki TSV 导出、Audio+Text 形态支持
- [x] **P2**：技术文档 Web Clipper（`/ingest/clip` + 油猴脚本）、按需加载 Whisper 词级 Diff、OpenAI 兼容 LLM 句法/技术语境解释
- [x] **P3**：`LanguagePlugin` 多语种插件底座与向后兼容数据库迁移
- [ ] **Next**：日语插件（`ja`：JMdict + fugashi + 假名注音）、长音频/杂志自动断句导入管道

---

## 致谢与灵感来源

本项目在设计与迭代中吸收了以下优秀开源项目的理念：
- [ankitects/anki](https://github.com/ankitects/anki) & `py-fsrs` — 间隔重复调度
- [solidSpoon/DashPlayer](https://github.com/solidSpoon/DashPlayer) — 单屏视频精听交互
- [cuixueshe/earthworm](https://github.com/cuixueshe/earthworm) — 句子级打字练习
- [RealKai42/qwerty-learner](https://github.com/RealKai42/qwerty-learner) — 词形肌肉记忆
- [mengxi-ream/read-frog](https://github.com/mengxi-ream/read-frog) — 划词采集与 AI 语境学习

## License

[MIT](LICENSE)
