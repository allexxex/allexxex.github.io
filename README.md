# AllExxex Personal Site

独立个人网站，使用 GitHub Pages 发布；管理后台运行在 Cloudflare Workers。

- 网站：https://allexxex.github.io/
- 管理后台：https://allexxex-site-admin.jiaruige27.workers.dev/

使用自己的 GitHub 账号登录后台，即可修改资料、项目展示和同步规则。保存后自动触发网站发布；新公开仓库和 Release 默认每 30 分钟检查一次，也可以点击“立即同步”。Fork、归档及排除名单中的仓库按后台规则过滤。

`worker/wrangler.toml` 是当前部署配置，只含公开标识；密钥已保存在 Cloudflare Secrets。修改后台代码后，在仓库根目录执行 `npx wrangler@4.173.1 deploy --config worker/wrangler.toml` 单独发布。前台和内容配置由 GitHub Actions 发布。

## 已实现

- 终端风格首页、精选项目、分类和搜索。
- GitHub 账号登录，仅允许配置中的数字用户 ID 管理。
- 编辑个人介绍、头像与链接、主题色、项目文案与封面链接。
- 项目按仓库创建时间从新到旧排列；支持精选、隐藏和自动展示规则，同一创建时间内可手动排序。
- Cloudflare 定时触发或后台立即同步，再由 GitHub Actions 发布。
- 同步公开仓库及最新正式 Release；保留人工配置。
- 配置版本冲突时拒绝覆盖，并保留浏览器草稿。

## 项目结构

```text
web/                 公开网站静态界面
admin/               管理后台静态界面
worker/              登录、配置保存、同步调度接口
content/site.json    个人介绍和项目展示配置
scripts/             公开仓库同步与构建
tests/               同步与构建测试
.github/workflows/    GitHub Pages 发布工作流
```

Node.js 24。静态网站与后台代码无第三方运行时依赖。

```sh
npm test
npm run build
```

构建产物在 `dist/`。构建默认读取公开 GitHub API；`GITHUB_TOKEN` 可选，用于提高服务端 API 配额。浏览器不接触此令牌。

## 一次性部署

1. 创建公开仓库 `allexxex/allexxex.github.io`，默认分支使用 `main`，提交此目录的源码。
2. 在仓库 Settings → Pages 中把 Source 设为 GitHub Actions。
3. 在 Cloudflare 中创建 Worker `allexxex-site-admin`，得到它的 HTTPS 地址。
4. 创建仅供本人安装的 GitHub App：主页填个人站地址，回调填 Worker 地址加 `/auth/callback`，Webhook 关闭；Repository permissions 仅需 Contents 读写、Actions 只读和默认 Metadata 只读。只安装到上述网站仓库。
5. 复制 `worker/wrangler.example.toml` 为 `worker/wrangler.toml`，填写 App ID、Client ID、Installation ID 和 Worker 地址。`APP_ORIGIN` 必须是 HTTPS 源地址，不带路径或末尾斜杠。管理员数字 ID 为 `90551365`。保留配置中的 `ASSETS` 绑定和 `/api/*`、`/auth/*` 优先运行 Worker 的规则，后台静态资源来自 `admin/`。
6. 将 `GITHUB_CLIENT_SECRET`、`GITHUB_PRIVATE_KEY` 和至少 32 字节的加密安全随机 `SESSION_SECRET` 配为 Cloudflare Worker Secrets。GitHub 下载的 PKCS#1 PEM 私钥可直接使用。不能提交密钥文件或填入前台源码。
7. 发布 Worker，在同一个 Worker 地址使用后台页面、登录回调和 API；然后在 GitHub 仓库 Settings → Secrets and variables → Actions → Variables 中设置 `ADMIN_URL` 为 Worker 的 HTTPS 地址。
8. 手动运行一次 `Synchronize and publish site`。验证网站、登录、配置保存和一次立即同步，最后验证定时任务。

Worker 部署资源与完整环境说明见 [worker/README.md](worker/README.md)。

## 自动更新规则

Cloudflare 每 30 分钟触发调度；后台可选每 30 分钟、每小时或每 6 小时同步。检测新公开仓库后，按展示规则合并并重新发布，实际生效还需要工作流运行时间。

- 默认排除 fork、归档、网站自身及配置的排除名单。
- `autoPublish=true` 时自动展示符合条件的新仓库；关闭后需手动选为显示。
- 人工内容按 GitHub 仓库数字 ID 关联，仓库改名不会丢失配置。
- 仓库删除或转为私有后，在下一次成功同步发布时撤下。
- 完整仓库列表读取失败时停止部署，保留旧站。
- Release 暂时获取失败时标记未知，不把仓库误判为已删除。

## 发布与回退

后台只修改 `content/site.json`，不会修改项目源码或工作流。每次保存产生 Git 提交，历史内容可以通过 Git 回退，再重新发布。

`dist/deployment.json` 记录实际构建提交 `commitSha`、版本构建时间 `builtAt` 和数据同步时间 `syncedAt`；`builtAt` 不表示完成上线。后台从线上读取该文件并比较提交 SHA，结合 GitHub Pages 工作流确认发布状态。

## 官方说明

- [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)
- [GitHub App 身份验证](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/about-authentication-with-a-github-app)
- [Cloudflare Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Cloudflare Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
