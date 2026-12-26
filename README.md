# Shjdshy · Blog、Life 与笔记

这是 `shjdness.github.io` 的实际源码仓库。网站基于开源项目 Rin 开发，提供公开阅读、私人日常安排和写作三个入口。

## 当前结构

```text
Home
├── Blog  /blog/articles
│   └── 最新 / 归档 / 影集 / 写文章 ↗
├── Life  /life/todos
│   └── 待办 / 日历 / 习惯 / 计划 / RSS / 数据
└── 笔记  /blog/notes
    └── 全部 / 日记 / 备忘录 / 文稿 / 云备份
```

访客和普通成员仅看到 Blog 的公开阅读入口。站长和受信任的账号可访问 Life，写作权限决定笔记、写文章和计划入口。云备份仅向站长开放。服务端独立校验身份与权限。

导航和 Pages 静态目录共用 [固定路径清单](client/src/site-routes.json)。新增或修改固定路径时同步更新 [应用路由](client/src/App.tsx)。构建后 `node scripts/pages-routes.cjs` 检查两者一致并为旧书签生成静态入口。动态文章和标签仍通过 `404.html` 打开，筛选、编辑与备份使用查询参数。

## 技术边界

- `client/`：React + Vite 静态前端，发布到 GitHub Pages。
- `server/`：Cloudflare Worker API 与 D1 数据层。
- `server/sql/`：按顺序执行的 D1 数据库迁移。
- `scripts/`：构建与部署迁移脚本。
- `.github/workflows/`：前端与后端部署任务。
- `docs/`：当前架构、环境变量和设计记录。

Life 数据采用 Local-first：界面优先读取 IndexedDB，本地操作立即生效，再通过统一同步队列写入 Worker/D1。RSS 仅使用 YouTube 官方频道 Feed，通过 WebSub 接收新视频通知，并以两小时一次的轻量 GitHub 同步作为补偿机制。

## 部署

- 前端：`.github/workflows/pages.yaml`
- Worker 与 D1：`.github/workflows/deploy.yaml`

部署所需变量见 [docs/ENV.md](docs/ENV.md)，系统设计见 [docs/architecture.md](docs/architecture.md)。密钥只保存在 GitHub Actions Secrets 与 Cloudflare Worker Secrets 中，不应提交到仓库。

## 本地验证

```bash
bun install --frozen-lockfile
bun scripts/audit-runtime.ts
node node_modules/vitest/vitest.mjs run
bun run check
bun run b
node scripts/pages-routes.cjs
node scripts/tests/asset-budget.cjs
```

浏览器回归使用本地构建与合成账号。按 [Pages 工作流](.github/workflows/pages.yaml) 设置 `API_URL`、`AVATAR` 和 `PAGE_SIZE` 后再构建，运行测试前将 `EDGE_BIN` 与 `PUPPETEER_EXECUTABLE_PATH` 指向本机 Chrome 或 Edge 可执行文件。

```bash
node scripts/tests/notes-editor.cjs
node scripts/tests/notes-recovery.cjs
node scripts/tests/session-recovery.cjs
node scripts/tests/stellar.cjs
node scripts/tests/offline-worker.cjs
```

在另一终端运行 `python3 -m http.server 4173 --bind 127.0.0.1 --directory client/dist`，再执行 `node scripts/tests/pages-refresh.cjs` 与 `node scripts/tests/rss-reader.cjs`。静态预览保留目录跳转和缺失页面的真实响应。

## 许可与来源

项目保留 Rin 的 MIT 许可与版权声明，详见 [LICENSE](LICENSE)。当前站点的私人内容、图片与部署凭据不因开源许可而获得额外授权。
