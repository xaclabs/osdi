# OSDI 架构设计文档

> **OSDI (Open-Source Developer Infrastructure)** 是一个面向开源生态的、可自部署的**联邦式组织管理与观测中枢**。
> 它将开源组织的治理结构代码化（YAML + JSON Schema + Git），将跨平台协作事实（GitHub Issues / PRs / Discussions / Releases 与 Discord Forums）汇聚到 Cloudflare D1，对外提供公开数据大屏、可验证的贡献者证明，以及面向 AI Agent 的 Loop Engineering 查询终端。

---

## 1. 核心目标与架构原则

### 1.1 系统定位
- **单实例，多 Org 联邦自治**：一个 Cloudflare 服务实例可服务单个开源组织，也可无缝汇聚同一生态下的 **1..N 个 GitHub Org** 与 **1..N 个 Discord Server**；每个 GitHub Org 通过自己的 `<org>/.osdi` 仓库完全自治。
- **纯公开开源生态**：面向公开仓库与公开治理透明化，公开只读 API 与 CLI 默认免鉴权，便于社区成员与任意 AI Agent 零门槛接入。

### 1.2 七大架构原则
1. **联邦控制 + 统一观测（Federated Control, Unified Observation）**：每个 GitHub Org 自治维护 `<org>/.osdi`（同时作为该 Org 的 GitHub Org Discussions 承载仓库）；单一 OSDI 云端服务聚合全生态数据并按 Org 命名空间隔离治理状态。
2. **云端只读 + 本地人工落盘（Read-Only Cloud, Human-in-the-Loop Apply）**：云端服务（GitHub App & Discord Bot）仅拥有最小只读权限；所有涉及组织角色、Teams、仓库与标签的变更，强制由维护者在本地运行 `osdi apply` 借用 `gh auth token` 人工确认执行。
3. **YAML 直推自动同步（Plan B）**：`<org>/.osdi` 合并到 `main` 时，已安装的 GitHub App 通过 `push` Webhook 通知 Cloudflare Worker；Worker 单次拉取仓库 `tar.gz`，以纯 TypeScript YAML 合并与严格校验生成规范化配置快照并写入 D1 `org_configs`；Cron 以 ETag 条件请求周期兜底。无效 YAML 自动回滚并保留上一份有效配置，无需推送工作流、OIDC 或独立编译步骤。Go CLI 仍用于本地 `validate` / `plan` / `apply`。
4. **Cloudflare 免费套餐原生（Free Tier First）**：仅依赖 Workers + D1 + 单个 Cron Trigger（零绑卡，不强依赖 Queues / R2 / Durable Objects / Workflows）；默认从部署时刻开始采集，历史回溯下沉到本地 `osdi backfill`。
5. **单一 Public GitHub App + 强安全护栏**：全实例仅需配置 1 个 Public GitHub App（支持安装到 1..N 个自管 Org），并在接入层硬编码双重护栏：**仅放行白名单 `orgs` 内的 Org** + **强制丢弃 `private === true` 的私有仓库事件**。
6. **AI-First & Loop Engineering 原生**：以跨平台统一讨论主干（`threads`）、引用关系图（`thread_links`）、SQLite FTS5 `trigram` 检索与低 Token 消耗的 `--format md` 上下文打包命令为核心，让 AI Agent 无需对接各平台 Token 即可闭环消费社区反馈。
7. **OpenAPI 3.1 跨语言强契约**：服务端 Hono（`@hono/zod-openapi`）导出 OpenAPI 3.1 Spec，自动生成 Go CLI 强类型客户端代码。

---

## 2. 系统全景架构

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                     联邦治理层（每个 GitHub Org 独立自治）                      │
│  <org-a>/.osdi (YAML + Org Discussions)   <org-b>/.osdi (YAML + Org Discussions)
│   ├─ PR: Actions `osdi plan --format md`   ├─ PR: Actions `osdi plan`        │
│   ├─ Merge: GitHub `push` webhook auto-sync├─ Merge: GitHub `push` auto-sync  │
│   └─ Local: Maintainer `osdi apply`        └─ Local: Maintainer `osdi apply` │
└───────────────────┬────────────────────────────────────────┬─────────────────┘
                    │ Push Webhook → tar.gz 拉取 + TS YAML 合并 │ 本地 gh auth token
                    ▼ (按 Org 命名空间隔离，Cron ETag 兜底)    ▼ (人工确认写入)
┌──────────────────────────────────────────────────────────────────────────────┐
│                 Cloudflare Workers Free Tier（单 Worker 同源部署）             │
│                                                                              │
│  ┌─────────────────────┐  ┌─────────────────────────┐  ┌──────────────────┐  │
│  │  Ingress & Sync     │  │  Hono API (OpenAPI 3.1) │  │ Workers Static   │  │
│  │  • /webhooks/github │  │  • /api/v1/meta, orgs   │  │ Assets           │  │
│  │  • /api/internal/*  │  │  • /api/v1/threads?q=   │  │ • React + Vite   │  │
│  │  • Admin backfill   │  │  • /api/v1/context?uri= │  │   + Tailwind SPA │  │
│  │  • Cron (*/3 min)   │  │  • /api/v1/triage       │  │ • Org Pulse 大屏 │  │
│  │    Budget ≤ 35 req  │  │  • /c/:u/proof.json     │  │ • 事实与治理检索 │  │
│  │    P1: Discord REST │  │  • /c/:u/card.svg       │  │ • 贡献者证明页   │  │
│  │    P2: GH 兜底补偿  │  │  • Edge Cache Layer     │  │ • /status 健康页 │  │
│  └──────────┬──────────┘  └────────────┬────────────┘  └──────────────────┘  │
│             └──────────────────────────┼─────────────────┐                   │
│                                        ▼                 ▼                   │
│                         ┌────────────────────────────────────┐               │
│                         │  Cloudflare D1 (SQLite + FTS5)     │               │
│                         │  • org_configs + ingest_sources    │               │
│                         │  • threads + pr_details + links    │               │
│                         │  • events(可选) + contributor_stats│               │
│                         │  • activity_rollups + sync_tasks   │               │
│                         └────────────────────────────────────┘               │
└───────────────────────────────────────▲──────────────────────────────────────┘
                                        │ 公开免鉴权 HTTP (JSON / MD / SVG)
            ┌───────────────────────────┴───────────────────────────┐
            ▼                                                       ▼
┌──────────────────────────────┐                     ┌─────────────────────────┐
│  AI Agents & 开发者终端       │                     │  外部数据源（纯只读）     │
│  Go CLI (`fang` + Charm v2)  │                     │  • Public GitHub App    │
│  • AI: search/context/triage │                     │    (Webhook + GraphQL)  │
│  • Admin: plan/apply/backfill│                     │  • Discord Bot (REST)   │
└──────────────────────────────┘                     └─────────────────────────┘
```

---

## 3. 鉴权、安全边界与密钥管理

### 3.1 单一 Public GitHub App（最小只读权限）
OSDI 仅支持 **1 个 Public GitHub App**（归属生态主 Org 或独立账号，安装到白名单内的 1..N 个 GitHub Org）。

| 权限项（Repository / Organization） | 访问级别 | 用途 |
| :--- | :--- | :--- |
| `metadata` | `read` | 仓库基础元数据、Topic、Labels |
| `issues` | `read` | Issues、Issue Comments、Labels |
| `pull_requests` | `read` | PR、PR Reviews、Review Comments |
| `discussions` | `read` | 仓库级 & Org 级 Discussions 与回复 |
| `contents` | `read` | Releases 信息 |
| `members` (Org) | `read` | 订阅 `team` / `membership` / `organization` 治理审计事件（默认 `events.mode = "governance"` 使用；若设为 `"off"` 可省略；无需 `administration: read`） |

**订阅的 Webhook 事件（严格白名单）**：
`installation`, `installation_repositories`, `issues`, `issue_comment`, `pull_request`, `pull_request_review`, `pull_request_review_comment`, `discussion`, `discussion_comment`, `release`, `repository`, `label`, `team`, `membership`, `organization`, `push`（仅用于 `<org>/.osdi` 配置同步）。

**强制安全护栏（Ingress 层硬编码）**：
1. **HMAC-SHA256 签名校验**：使用 Web Crypto `crypto.subtle` 对 `X-Hub-Signature-256` 进行常量时间比对。
2. **标识符小写归一化**：所有入口（Webhook、YAML 同步、Cron、API 参数）统一对 `github_org`、`repo_full_name`、`github_login`、`team_slug` 执行 `.toLowerCase()`，消除 GitHub 大小写不敏感与 SQLite 大小写敏感主键的失配风险。
3. **Org 白名单校验**：统一提取 `org = (payload.organization?.login ?? payload.installation?.account?.login)?.toLowerCase()`（且 `installation` 事件要求 `account.type === "Organization"`），校验 `org` 必须位于配置白名单 `config.orgs` 中；未授权 Org 的安装/事件一律丢弃返回 `200 OK`。
4. **私仓零泄漏护栏**：任何携带 `repository.private === true`（以及 `installation_repositories` 列表中的私有仓库项）在解析第一行即刻丢弃，绝不入库；无 `repository` 字段的 Org 级治理事件不受影响。

### 3.2 Discord Bot（纯 REST 只读采集）
- **不维护 Gateway WebSocket**，完全通过 Cloudflare Cron 调用 Discord REST API v10 增量拉取。
- **必需权限**：目标公开 Forum 频道的 `View Channels` + `Read Message History`。
- **必需特权 Intent（关键避坑）**：必须在 Discord Developer Portal 中开启 **`MESSAGE_CONTENT` Privileged Intent**，否则 Discord API v10 即使通过 REST `GET /channels/{id}/messages` 返回的消息正文 `content` 也会为空字符串。

### 3.3 配置自动同步鉴权（GitHub `push` Webhook + Cron 兜底）
当 `<org>/.osdi` 仓库的 `main` 分支产生提交时，已安装的 GitHub App 直接投递 `push` Webhook，无需任何推送工作流或 OIDC：
- **Webhook 验签**：沿用 `X-Hub-Signature-256` HMAC-SHA256 校验，提取 `repository.full_name === "<org>/.osdi"`、`ref === "refs/heads/main"`，且 `<org>` 位于 `config.orgs` 白名单内；其余 `push` 事件一律忽略。
- **单次代码包拉取**：Worker 使用 GitHub App Installation Token 拉取 1 个仓库 `tar.gz`，在内存中解压 `.yaml` / `.yml` 文件。
- **纯 TS YAML 合并与校验**：按确定性顺序合并全部 YAML（严格未知字段校验、跨文件引用与 `repo_defaults` 继承展开），规范化后写入 D1 `org_configs`（`commit_sha`、`ir_json`、`members_json`、`pushed_at`）并原子替换本 Org 的 `ingest_sources`。
- **安全回滚**：解析/校验或写入失败时中止本次同步，保留 `org_configs` 中上一份有效配置并记录同步错误，绝不覆盖为损坏配置。
- **命名空间强制隔离**：`targetOrg = repository.owner.login.toLowerCase()`，本次写入仅允许替换 D1 中 `github_org = targetOrg` 的配置与采集源，跨 Org 越权在逻辑上不可能发生。
- **Cron ETag 兜底**：周期性 Cron 使用 `If-None-Match` 检查 `<org>/.osdi` `main` 最新提交；未变化返回 `304` 零写入，发现遗漏提交时执行同一套拉取/合并/回滚流程，防止 Webhook 偶发丢失。

### 3.4 本地 Human-in-the-loop 与运维接口鉴权
- **`osdi apply`（本地）**：直接调用本机 `gh auth token`（回退 `GITHUB_TOKEN` 环境变量），执行前检查所需 scope（`admin:org`, `repo`），缺失时提示用户运行 `gh auth refresh -s admin:org`。
- **`osdi backfill`（本地批量导入）**：调用 `POST /api/internal/ingest/batch`，使用 `Authorization: Bearer <admin token>`（由 `osdi setup` 原子写入的 Cloudflare Worker Secret）鉴权。

### 3.5 零密钥 Terraform 与配置注入（Zero-Secret Terraform + Worker Secrets）
- **单一非敏感配置绑定（`OSDI_CONFIG`）**：用户仅在 Terraform `variables.tf` 中声明强类型变量（`zone_id`、`cloudflare_account_id`、`orgs`、`site_name`、`domain`、`events` 等），由 Terraform 自动序列化为 **1 个 JSON 绑定 `OSDI_CONFIG`** 注入 Worker，服务端启动时用 Zod 一次解析校验，彻底消除零散环境变量负担。
- **Terraform 模块 100% 零密钥**：`terraform/cloudflare` 仅依赖 Cloudflare Provider v5（`cloudflare/cloudflare ~> 5.0`），**不依赖 `hashicorp/random`**，无任何敏感变量或敏感输出；仅保留 `DB` 与 `OSDI_CONFIG` 两个非敏感绑定，并在 `cloudflare_workers_script` 上设置 `keep_bindings = ["secret_text"]`，确保外部写入的 Worker Secrets 在每次 `terraform apply` 后原样保留。**`tfstate` 与 D1 中均不存储任何密钥**。
- **`osdi setup` 原子写入 Cloudflare Worker Secrets**：交互式向导完成 Public GitHub App Manifest 注册与安装、自动生成 Ed25519 签名密钥对、可选录入只读 Discord Bot Token，并将 GitHub App 凭据、Webhook Secret、Ed25519 私钥与可选的 Discord Bot Token 等全部密钥原子推送到 Cloudflare Worker Secrets；不存在公开 `/setup` 网页，也不在 GitHub 或 Terraform state 中保存密钥。
- **最小权限一次性 Token**：部署仅需一次性 3 权限 `CLOUDFLARE_API_TOKEN`（`Account | D1: Edit`、`Account | Workers Scripts: Edit`、`Zone | Workers Routes: Edit`），由 `osdi setup` 本地收集，部署完成后即撤销。

---

## 4. 联邦 GitOps 配置规范（`<org>/.osdi` + YAML + JSON Schema）

### 4.1 仓库目录布局
每个被治理的 GitHub Org 均拥有独立的公开仓库 `<org>/.osdi`，并在 GitHub Org 设置中将其选为 **Organization Discussions** 的承载仓库：

```text
<org>/.osdi/
├── osdi.yaml                    # 本 Org 元信息、OSDI 端点、repo_defaults 默认仓库配置
├── sources.yaml                 # 可扩展外部数据采集源（Discord / 未来 Slack、Discourse 等）
├── members.yaml                 # 本 Org 正式登记成员（GitHub + 多平台 identities 映射）
├── groups.yaml                  # 组织架构（委员会、SIG、WG）与可选 GitHub Team 映射
├── labels.yaml                  # 可复用标签集 (label_sets)
├── repos/                       # 按领域拆分的仓库声明
│   └── core.yaml
└── .github/workflows/
    ├── osdi-plan.yml            # PR 阶段：osdi validate + osdi plan --format md 贴评论
    └── osdi-drift-check.yml     # 可选：每周 osdi plan --detailed-exitcode 漂移巡检
```

### 4.2 YAML + JSON Schema 语法规范

所有 YAML 文件均以 `# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json` 引入 IDE 自动补全与字段校验；Go CLI 同时强制严格 `KnownFields`（未知字段直接报错）。静态 Schema 文件随文档站发布在 `packages/docs/public/schemas/osdi-config.schema.json`。

```yaml
# osdi.yaml
# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
organization:
  github_org: acme-core
  display_name: Acme Core
  description: Core runtime and infrastructure
  website: https://acme.dev
  osdi_endpoint: https://osdi.acme.dev
  discussion_repo: .osdi

  # 渐进式接管安全开关（默认保守，防止存量组织首次接入误删）
  manage_org_members: false # 为 true 时才对组织成员列表执行移除/降权
  prune_unmanaged_labels: false # 默认不删除未在 YAML 中声明的存量仓库标签

  # 仓库默认配置作为 organization 的单例属性（消除跨文件多处声明 defaults 的歧义）
  repo_defaults:
    label_sets:
      - standard
    has_issues: true
    has_discussions: false
    has_wiki: false
    has_projects: false
    allow_squash_merge: true
    allow_merge_commit: false
    allow_rebase_merge: true
    delete_branch_on_merge: true

# sources.yaml —— 平台无关的可扩展外部采集源（只读）
# 统一使用 space_id（Discord Guild ID / Slack Workspace ID）+ channel_id，跨平台零字段分裂！
# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
sources:
  - provider: discord
    name: help-and-feedback
    space_id: "123456789012345678" # Discord Guild ID
    channel_id: "234567890123456789"
    kind: forum # forum | channel
    group: sig-dx # 关联 groups.yaml 中的逻辑组，辅助 AI 归因

# 未来扩展 Slack 示例（完全同构，零 Schema 破坏）：
# - provider: slack
#   name: dev-support
#   space_id: T01234567 # Slack Workspace ID
#   channel_id: C09876543
#   kind: channel
#   group: sig-runtime

# members.yaml —— GitHub 为核心治理身份，其余社区平台通过可扩展 identities 映射绑定
# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
members:
  alice:
    name: Alice Chen
    github: alice-gh
    org_role: owner # owner | member | emeritus
    bio: Runtime lead
    identities:
      discord: "987654321098765432"
      # slack: U01234567 # 未来按需直接追加，零 Schema 破坏

# groups.yaml
# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
groups:
  sig-runtime:
    kind: sig # committee | sig | wg | team
    description: Core runtime & scheduler
    leads: [alice]
    members: [bob, carol]
    # 声明 github_team 即纳入 GitHub Team 的 plan/apply 治理；省略则仅作组织架构元数据
    github_team:
      slug: sig-runtime
      privacy: closed # closed | secret
      parent_team: engineering # 可选嵌套父团队

# labels.yaml
# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
label_sets:
  standard:
    bug:
      color: d73a4a
      description: Something isn't working
    enhancement:
      color: a2eeef
      description: New feature or request
    good-first-issue:
      color: 7057ff
      description: Good for newcomers

# repos/core.yaml —— 自动继承 organization.repo_defaults，仅需声明差异项
# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
repos:
  engine:
    description: Core execution engine
    homepage: https://acme.dev/engine
    topics: [go, runtime]
    archived: false
    owners: [sig-runtime]
    label_sets: [standard, sig]
    # 团队对本仓库的权限（MVP 范围；Branch Rulesets 留作 Phase 2+ 扩展）
    team_permissions:
      sig-runtime: maintain # pull | triage | push | maintain | admin
```

> **为什么是 YAML + JSON Schema，而不是 HCL？** `<org>/.osdi` 声明的是成员、团队、仓库、标签等纯治理数据，不包含表达式、插值或控制流；YAML 对非基础设施维护者更友好、Diff 更清晰，配合 JSON Schema 可在编辑器中获得补全与未知字段拦截。相对地，云基础设施（`terraform/cloudflare` 与私有运维仓库）继续使用 Terraform `.tf`（HCL），发挥其变量插值、模块与状态管理能力——两者边界清晰，互不混用。

### 4.3 配置同步与规范化快照（`org_configs`）
Plan B 不在 GitHub Actions 中编译或推送配置，而是由云端在同步时完成合并与校验：
1. `<org>/.osdi` 的 `main` 分支收到提交后，已安装的 GitHub App 投递 `push` Webhook；Cron 以 ETag 条件请求周期兜底遗漏事件。
2. Worker 使用 Installation Token 单次拉取仓库 `tar.gz`，纯 TypeScript 解压并合并全部 `.yaml` / `.yml` 文件，执行严格未知字段校验、跨文件引用检查与 `repo_defaults` 继承展开。
3. 合并结果规范化为确定性 JSON 快照（可含 `schema_version`、`github_org`、`commit_sha`、`organization`、`sources`、`members`、`groups`、`repos` 等字段），与 `members_json`、`pushed_at` 一并 UPSERT 到 D1 `org_configs`，并原子更新本 Org 的 `ingest_sources`。
4. 无效 YAML、引用缺失或校验失败时立即中止同步，**保留 `org_configs` 中上一份有效快照**并记录同步错误，不覆盖线上配置；修复后下一次 Webhook / Cron 自动恢复。

```text
<org>/.osdi main YAML
        │ push webhook (HMAC verified) / periodic Cron (If-None-Match ETag)
        ▼
GitHub App tar.gz pull (1 request)
        ▼
Pure-TS YAML merge + strict validation ── invalid ──► rollback: keep previous org_configs
        │ valid
        ▼
D1 org_configs + ingest_sources (per-org namespace)
```

### 4.4 治理生命周期与操作分级（纯 Terraform 漂移模型）
- **PR 阶段（安全隔离 Fork PR）**：
  - 外部 Fork PR：GitHub Actions 仅运行零密钥的 `osdi validate`（校验 YAML 语法、严格 `KnownFields`、跨文件引用与 JSON Schema），**严禁在 `pull_request_target` 中暴露任何组织 Token**；
  - 同仓库分支 PR 或经维护者批准的 Environment：运行 `osdi plan --format md`（只读实时对比 GitHub，把变更树贴到 PR 评论）。
- **合并阶段**：无需 GitHub Actions 推送工作流。合并到 `main` 后由已安装的 GitHub App `push` Webhook 自动触发拉取 `tar.gz` 与纯 TS YAML 合并，更新 D1 `org_configs` 与 `ingest_sources`，供 Web 组织架构、贡献者徽章与 AI 查询即时生效；Cron 以 ETag 周期兜底，无效 YAML 保留上一份有效配置。
- **漂移治理（完全交由 `osdi plan / apply`，云端零漂移计算负担）**：
  - 维护者本地执行 `osdi apply` 前实时拉取 GitHub 线上状态计算精确 Diff（消除在 TS 服务端重复维护第二套 Diff 引擎的成本）；
  - 若组织需要定期漂移巡检，只需在 `<org>/.osdi` 配一条定时 GitHub Action 跑 `osdi plan --detailed-exitcode`（与 Terraform 一致：`0` 无变更 / `1` 错误 / `2` 存在漂移）。
- **操作风险分级与渐进接管**：
  - `[SAFE]`：修改仓库 description/topics/homepage、新增/修改 Label 颜色与描述。
  - `[MODERATE]`：新增 Team、赋予团队 `triage/push/maintain` 权限、删除未使用的 Label。
  - `[DESTRUCTIVE]`：移除 Org 成员或降级 Owner、移除 Team 成员、降级/回收团队权限、归档仓库（`archived = true`）——**强制逐条高亮并要求交互式确认（不可静默跳过）**。
  - **渐进式接管边界（防误伤存量资源）**：
    - 仅对显式声明在 `repos/*.yaml` 与 `groups.yaml` 中的仓库和 `github_team` 执行变更；未声明的存量仓库/团队在 `osdi plan` 中仅作 `unmanaged` 信息提示，绝不自动归档或删除。
    - `prune_unmanaged_labels` 与 `manage_org_members` 默认 `false`，由各 Org 按成熟度显式开启。
  - **永不自动执行**：MVP 明确禁止 `osdi apply` 删除整个 GitHub 仓库或转移仓库所有权，防误操作。

---

## 5. Cloudflare D1 数据模型（SQLite DDL）

所有跨 Org 实体均使用 **`github_org` 或 `repo_full_name` (`<org>/<repo>`)** 全限定标识，彻底避免多 Org 仓库/团队重名冲突；所有时间戳统一存储为 **Unix Epoch 毫秒（`INTEGER`）**。

### 5.1 系统状态与 GitHub App 安装态（2 张表）
```sql
-- 系统状态与公开元数据（所有密钥统一存于 Cloudflare Worker Secrets，绝不入 D1）
CREATE TABLE system_kv (
  key        TEXT PRIMARY KEY, -- 'ed25519_public_jwk' | 'webhook_last_received_at' | 'setup_locked'
  value      TEXT NOT NULL,
  is_secret  INTEGER NOT NULL DEFAULT 0, -- 兼容保留字段；密钥不落 D1
  updated_at INTEGER NOT NULL
);

CREATE TABLE github_installations (
  github_org      TEXT PRIMARY KEY,
  installation_id INTEGER NOT NULL UNIQUE,
  account_id      INTEGER NOT NULL,
  suspended_at    INTEGER,
  installed_at    INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
```

### 5.2 联邦配置与采集源路由（2 张极简表）

放弃云端漂移检测且复用 Git 自身的历史版本能力后，治理层从最初的 13 张表极致收敛为 **2 张表**：
- 单次配置同步（Webhook 或 Cron 兜底）仅消耗 **1 次 `org_configs` UPSERT** + 同步本 Org 的少量 `ingest_sources` 行；
- `members_json`（通常 < 5KB）独立列存，供贡献者角色徽章与外部身份反查毫秒级读取，无需反序列化整份 Repos/Labels JSON；
- 历史配置回溯直接查 `<org>/.osdi` Git 历史 + `events` 中的 `config.pushed` 记录，不在 D1 中重复囤积历史大 JSON；无效 YAML 同步失败时不写入，天然保留上一份有效配置。

```sql
-- 1. 各 Org 最新已发布的治理配置（单 Org 一行）
CREATE TABLE org_configs (
  github_org   TEXT PRIMARY KEY,
  commit_sha   TEXT NOT NULL,
  ir_json      TEXT NOT NULL, -- 规范化 YAML 配置快照 JSON（供 Web 组织架构与 API 查询）
  members_json TEXT NOT NULL, -- 轻量成员映射数组 (<5KB)，加速贡献者徽章与外部身份反查
  pushed_at    INTEGER NOT NULL
);

-- 2. 外部社区采集源路由与运行时缓存（统一 space_id + channel_id，主键防跨 Org 冲突）
CREATE TABLE ingest_sources (
  provider          TEXT NOT NULL, -- 'discord' | 未来 'slack' | 'discourse' ...
  space_id          TEXT NOT NULL, -- Discord Guild ID / Slack Workspace ID
  channel_id        TEXT NOT NULL, -- Discord Forum/Channel ID / Slack Channel ID
  github_org        TEXT NOT NULL, -- 归属的治理 Org；跨 Org 重复认领时配置同步返回 409 Conflict
  name              TEXT NOT NULL,
  kind              TEXT NOT NULL, -- 'forum' | 'channel'
  group_key         TEXT,
  runtime_meta_json TEXT NOT NULL DEFAULT '{}', -- 运行时缓存（如 Discord available_tags: {tag_id: name}）
  updated_at        INTEGER NOT NULL,
  PRIMARY KEY (provider, space_id, channel_id)
);
CREATE INDEX idx_ingest_sources_org ON ingest_sources(github_org);
```

### 5.3 统一协作知识图谱（AI-First & FTS5 `trigram`）
```sql
-- 统一讨论主干：GitHub Issue / PR / Discussion / Discord Forum Thread（未来支持 Slack Thread 等）
CREATE TABLE threads (
  uri                 TEXT PRIMARY KEY, -- 'gh:<org>/<repo>#<n>' | 'disc:<org>/<repo>#<n>' | 'discord:<thread_id>' | 未来 'slack:<ws>:<ch>:<ts>'
  kind                TEXT NOT NULL,    -- 'issue' | 'pr' | 'discussion' | 'discord_post' | 未来 'slack_thread'
  github_org          TEXT NOT NULL,    -- 归属的治理 Org（外部社区帖子映射自 ingest_sources.github_org）
  repo_full_name      TEXT,             -- GitHub 来源必填；Discord 可空
  channel_id          TEXT,             -- Discord Forum channel_id 或 Discussion category slug
  external_id         TEXT NOT NULL,
  number              INTEGER,
  title               TEXT NOT NULL,
  body                TEXT NOT NULL DEFAULT '',
  state               TEXT NOT NULL,    -- 'open' | 'closed' | 'merged' | 'locked' | 'archived'
  author_handle       TEXT NOT NULL,    -- GitHub login 或 Discord username
  author_github_login TEXT,             -- GitHub 来源即 login（小写）；Discord 仅当匹配 members.yaml 或已认领时填入
  is_bot              INTEGER NOT NULL DEFAULT 0, -- GitHub user.type=='Bot' 或 '[bot]' 后缀，用于过滤 TTFR 与榜单噪音
  labels_json         TEXT NOT NULL DEFAULT '[]',
  comment_count       INTEGER NOT NULL DEFAULT 0,
  url                 TEXT NOT NULL,
  meta_json           TEXT,             -- Discord last_message_id / Discussion answered_at 等轻量扩展
  content_hash        TEXT NOT NULL,    -- SHA-256 截断指纹，Dirty Check 跳过无变更写入
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  closed_at           INTEGER
);
CREATE INDEX idx_threads_org_kind_updated ON threads(github_org, kind, updated_at DESC);
CREATE INDEX idx_threads_repo_state ON threads(repo_full_name, kind, state, updated_at DESC);
CREATE INDEX idx_threads_author_gh ON threads(author_github_login, kind, created_at DESC) WHERE author_github_login IS NOT NULL;
CREATE INDEX idx_threads_channel ON threads(channel_id, updated_at DESC) WHERE channel_id IS NOT NULL;

-- PR 专属强类型扩展表（1:1 关联 threads，支撑大屏与贡献者证明原生 SQL 聚合）
CREATE TABLE pr_details (
  thread_uri        TEXT PRIMARY KEY REFERENCES threads(uri) ON DELETE CASCADE,
  github_org        TEXT NOT NULL,
  repo_full_name    TEXT NOT NULL,
  author_login      TEXT NOT NULL,
  is_draft          INTEGER NOT NULL DEFAULT 0,
  merged            INTEGER NOT NULL DEFAULT 0,
  merged_at         INTEGER,
  merged_by         TEXT,
  additions         INTEGER NOT NULL DEFAULT 0,
  deletions         INTEGER NOT NULL DEFAULT 0,
  changed_files     INTEGER NOT NULL DEFAULT 0,
  review_count      INTEGER NOT NULL DEFAULT 0,
  first_response_ms INTEGER, -- 首次非作者评论或 Review 响应耗时（大屏 TTFR 指标）
  head_ref          TEXT,
  base_ref          TEXT
);
CREATE INDEX idx_pr_details_merged ON pr_details(github_org, merged, merged_at DESC);
CREATE INDEX idx_pr_details_author ON pr_details(author_login, merged, merged_at DESC);

-- 统一评论、PR Review 与 Discord 回复流
CREATE TABLE thread_comments (
  id                  TEXT PRIMARY KEY, -- 'gh-ic:<id>' | 'gh-rev:<id>' | 'gh-dc:<id>' | 'discord-msg:<id>'
  thread_uri          TEXT NOT NULL REFERENCES threads(uri) ON DELETE CASCADE,
  kind                TEXT NOT NULL,    -- 'comment' | 'pr_review' | 'discussion_comment' | 'discord_reply'
  author_handle       TEXT NOT NULL,
  author_github_login TEXT,
  is_bot              INTEGER NOT NULL DEFAULT 0,
  body                TEXT NOT NULL DEFAULT '',
  review_state        TEXT,             -- 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' (仅 pr_review)
  is_answer           INTEGER NOT NULL DEFAULT 0, -- Discussion 采纳答案
  url                 TEXT,
  content_hash        TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX idx_comments_thread ON thread_comments(thread_uri, created_at ASC);
CREATE INDEX idx_comments_author_gh ON thread_comments(author_github_login, kind, created_at DESC) WHERE author_github_login IS NOT NULL;

-- 跨平台引用关系图（Loop Engineering 核心）
CREATE TABLE thread_links (
  from_uri    TEXT NOT NULL,
  to_uri      TEXT NOT NULL,
  relation    TEXT NOT NULL, -- 'fixes' | 'closes' | 'mentions' | 'cross_ref'
  detected_at INTEGER NOT NULL,
  PRIMARY KEY (from_uri, to_uri, relation)
);
CREATE INDEX idx_thread_links_to ON thread_links(to_uri);

-- Releases
CREATE TABLE releases (
  id             TEXT PRIMARY KEY, -- 'gh-rel:<org>/<repo>:<tag>'
  github_org     TEXT NOT NULL,
  repo_full_name TEXT NOT NULL,
  tag_name       TEXT NOT NULL,
  name           TEXT,
  body           TEXT,
  author_login   TEXT,
  is_prerelease  INTEGER NOT NULL DEFAULT 0,
  url            TEXT NOT NULL,
  published_at   INTEGER NOT NULL
);
CREATE INDEX idx_releases_org_pub ON releases(github_org, published_at DESC);

-- FTS5 trigram 外部内容虚拟表（content='...' 不重复存原文省 ~35% D1 空间，且配合 Trigger 实现 O(1) 无重复更新）
CREATE VIRTUAL TABLE threads_fts USING fts5(
  title,
  body,
  content = 'threads',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TRIGGER trg_threads_fts_ai AFTER INSERT ON threads BEGIN
  INSERT INTO threads_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;
CREATE TRIGGER trg_threads_fts_ad AFTER DELETE ON threads BEGIN
  INSERT INTO threads_fts(threads_fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);
END;
-- 仅在 title 或 body 实际变化时更新 FTS，修改 state/comment_count 零 FTS 写入开销！
CREATE TRIGGER trg_threads_fts_au AFTER UPDATE OF title, body ON threads BEGIN
  INSERT INTO threads_fts(threads_fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);
  INSERT INTO threads_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;

CREATE VIRTUAL TABLE comments_fts USING fts5(
  body,
  content = 'thread_comments',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TRIGGER trg_comments_fts_ai AFTER INSERT ON thread_comments BEGIN
  INSERT INTO comments_fts(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER trg_comments_fts_ad AFTER DELETE ON thread_comments BEGIN
  INSERT INTO comments_fts(comments_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
END;
CREATE TRIGGER trg_comments_fts_au AFTER UPDATE OF body ON thread_comments BEGIN
  INSERT INTO comments_fts(comments_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO comments_fts(rowid, body) VALUES (new.rowid, new.body);
END;
```

> **FTS5 `trigram` 短词检索兜底策略**：由于 SQLite `trigram` 仅对长度 ≥ 3 字符的词元生效，Hono 搜索接口在查询词长度 `< 3`（如 `"PR"`、`"日志"`、`"CI"`）时自动切换至 `title LIKE ? OR body LIKE ?`（按 `updated_at DESC LIMIT ?`），确保任意长度的中英文关键词均有准确结果。

### 5.4 可选事件审计组件（`EventSink`）、贡献者证明与预聚合统计

> **可选事件组件设计**：核心能力（AI 检索/上下文、大屏统计、贡献者证明、Webhook 幂等）均不强依赖 `events` 表。服务端通过 `EventSink` 接口解耦事件落盘，由 Terraform `events.mode` 控制：
> - **`governance`（默认）**：仅落库无对应实体表的治理与配置审计事件（`team` / `membership` / `organization` / `repository` / `label` / `config.pushed`），每月仅几十行，近乎零存储开销；
> - **`off`**：挂载 `NoopEventSink`，不写 `events` 表；
> - **`all`**：记录全量协作 + 治理事件，Cron 每日按 `events.retention_days`（默认 90 天）自动滚动清理过期行；未来可无缝扩展 `R2EventSink` 做长期归档。

```sql
-- 可选事件审计表（默认仅 governance 档位写入，体积微小）
CREATE TABLE events (
  id             TEXT PRIMARY KEY, -- GitHub X-GitHub-Delivery UUID 或确定性事件 ID
  source         TEXT NOT NULL,    -- 'github' | 'discord' | 'osdi'
  github_org     TEXT NOT NULL,
  event_type     TEXT NOT NULL,    -- 'team.edited' | 'membership.added' | 'config.pushed' ...
  repo_full_name TEXT,
  actor          TEXT,
  target_uri     TEXT,
  summary        TEXT NOT NULL,
  payload_json   TEXT,             -- 仅保留精简关键字段（严禁落库原始巨型 JSON）
  occurred_at    INTEGER NOT NULL
);
CREATE INDEX idx_events_org_time ON events(github_org, occurred_at DESC);
CREATE INDEX idx_events_type_time ON events(event_type, occurred_at DESC);
CREATE INDEX idx_events_occurred ON events(occurred_at); -- 支撑 all 模式下的按天 TTL 清理

-- 公开贡献者统计（按 (github_login, github_org) 合并为单表：单人跨多 Org 证明查询仅 1~N 行，写入开销减半）
-- 默认仅纳入非 Bot 的 GitHub 贡献者，外部 Discord/Slack 用户不默认曝光（未来认领功能按需再加 identity_claims 表）
CREATE TABLE contributor_stats (
  github_login         TEXT NOT NULL,
  github_org           TEXT NOT NULL,
  is_bot               INTEGER NOT NULL DEFAULT 0,
  avatar_url           TEXT,
  prs_opened           INTEGER NOT NULL DEFAULT 0,
  prs_merged           INTEGER NOT NULL DEFAULT 0,
  prs_reviewed         INTEGER NOT NULL DEFAULT 0,
  issues_opened        INTEGER NOT NULL DEFAULT 0,
  discussions_opened   INTEGER NOT NULL DEFAULT 0,
  discussions_answered INTEGER NOT NULL DEFAULT 0,
  total_additions      INTEGER NOT NULL DEFAULT 0,
  total_deletions      INTEGER NOT NULL DEFAULT 0,
  first_seen_at        INTEGER NOT NULL,
  last_active_at       INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  PRIMARY KEY (github_login, github_org)
);
CREATE INDEX idx_contributor_stats_org_rank ON contributor_stats(github_org, is_bot, prs_merged DESC);

-- 每日活动预聚合（驱动大屏热力图与趋势曲线，避免大表全扫）
CREATE TABLE activity_rollups (
  day            TEXT NOT NULL,    -- 'YYYY-MM-DD' (UTC)
  github_org     TEXT NOT NULL,
  repo_full_name TEXT NOT NULL DEFAULT '', -- '' 表示 Org 级汇总或外部社区
  prs_opened     INTEGER NOT NULL DEFAULT 0,
  prs_merged     INTEGER NOT NULL DEFAULT 0,
  pr_reviews     INTEGER NOT NULL DEFAULT 0,
  issues_opened  INTEGER NOT NULL DEFAULT 0,
  issues_closed  INTEGER NOT NULL DEFAULT 0,
  discussions    INTEGER NOT NULL DEFAULT 0,
  community_posts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, github_org, repo_full_name)
);
```

### 5.5 Free Tier 预算制同步任务表
```sql
CREATE TABLE sync_tasks (
  task_key     TEXT PRIMARY KEY, -- 'discord:active:<space_id>' | 'discord:channel:<channel_id>' | 'gh:installations' | 'gh:reconcile:<org>/<repo>'
  priority     INTEGER NOT NULL, -- 1 = 外部社区增量, 2 = GitHub 兜底补偿
  github_org   TEXT NOT NULL,
  cursor       TEXT,             -- Discord message_id / GitHub since ISO
  etag         TEXT,             -- GitHub Conditional Request ETag (304 零配额消耗)
  status       TEXT NOT NULL DEFAULT 'idle', -- 'idle' | 'running' | 'error'
  lease_until  INTEGER NOT NULL DEFAULT 0,   -- 防并发重入租约时间戳
  next_run_at  INTEGER NOT NULL,
  last_run_at  INTEGER,
  error_count  INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT
);
CREATE INDEX idx_sync_tasks_sched ON sync_tasks(priority ASC, next_run_at ASC);
```

> **全库总计仅 12 张核心实体表 + 1 张可选 `events` 审计表 + 2 张 FTS5 虚拟表**（核心：`system_kv`、`github_installations`、`org_configs`、`ingest_sources`、`threads`、`pr_details`、`thread_comments`、`thread_links`、`releases`、`contributor_stats`、`activity_rollups`、`sync_tasks`；可选：`events`）。

---

## 6. 数据采集、预算制同步引擎与本地 Backfill

### 6.1 实时通道：GitHub Webhook（`POST /webhooks/github`）
1. 校验 `X-Hub-Signature-256`；校验归一化后的 `org ∈ config.orgs`。
2. 拦截 `installation` / `installation_repositories` 事件（校验 `account.type === "Organization"` 与白名单），自动注册/更新 `github_installations`。
3. 强制丢弃 `repository.private === true` 与非白名单事件。
4. **父实体优先 Upsert（解决冷启动外键约束问题）**：由于默认不同步历史，对历史老 Issue/PR/Discussion 新增评论或 Review 时，必须先从 Webhook 附带的父对象 `payload.issue / pull_request / discussion` Upsert 父级 `threads`（及 `pr_details`），再插入 `thread_comments`——既杜绝外键报错，又自动懒加载近期活跃的历史议题。
5. 归一化写入并自动正则抽取 `Fixes #N`、GitHub URL、Discord Thread URL 至 `thread_links`；通过 `env.DB.batch([...])` 单次原子事务落库（全表主键 + `content_hash` 天然幂等，FTS5 由 Trigger 自动 O(1) 同步）。
6. **幂等预聚合重算（杜绝重复计数）**：严禁对 `contributor_stats` 与 `activity_rollups` 做 `+1` 累加；改为按本次触达的 `(github_login, github_org)` 与 `(day, github_org, repo_full_name)` 桶，基于带索引的事实表执行轻量重算（< 0.5ms），并排除 `is_bot = 1` 账号避免污染 TTFR 与贡献者榜单。
7. 经由 `EventSink` 按 `events.mode`（默认 `governance`）按需记录治理或协作审计事件。
8. **配置自动同步**：收到 `<org>/.osdi` 的 `main` 分支 `push` 事件时，拉取单个 `tar.gz`、纯 TS 合并校验全部 YAML 并更新 `org_configs` / `ingest_sources`；无效 YAML 回滚保留上一份有效配置。

### 6.2 定时通道：单 Cron 预算制调度器（`*/3 * * * *`）
面向 Cloudflare Free Tier（单次上限 **50 subrequests**、**10ms CPU**），每次 Cron 触发严格遵守 **Budget = 35 subrequests** 与 D1 租约锁：
- **P1 — 外部社区采集源增量同步（每 3 分钟，当前实现 Discord Forum，接口按 `provider` 扩展）**：
  1. 查询 `ingest_sources WHERE provider = 'discord'`，按 `space_id`（Guild ID）调 1 次 `GET /guilds/{space_id}/threads/active`（1 subrequest）。
  2. 过滤属于 `ingest_sources` 登记频道的帖子，对比 `last_message_id` 与 D1 `threads.meta_json`。**未变帖子跳过（0 API 调用、0 D1 写入）**。
  3. 仅对有新增回复（或首次发现）的帖子调 `GET /channels/{thread_id}/messages?after={prev_last_message_id}&limit=100` 增量拉取：
     - **Discord Forum 首帖特判（关键避坑）**：`threads/active` 不含帖子正文，Discord 将首帖正文存为 `message.id === thread.id` 的第一条消息；解析时将 `message.id === thread.id` 写入 `threads.body`，仅将其余消息写入 `thread_comments`，防止正文为空或首帖重复入评论表。
     - 将数字型 `applied_tags` 借助 `ingest_sources.runtime_meta_json` 中的 `tags_map` 翻译为人类可读标签名。
  4. 每小时低频扫一次各 Forum 的 `GET /channels/{channel_id}`（刷新 `available_tags` 映射）与 `GET /channels/{channel_id}/threads/archived/public`（兜底快速归档帖）。
- **P2 — GitHub 安装态自愈与轻量协作补漏（每 60 分钟，开销骤降 ~80%）**：
  1. 调 1 次 `GET /app/installations`（App JWT）自愈校准 `github_installations` 表（严格按 `config.orgs` 白名单过滤），防止安装早于初始化引导（`osdi setup`）或 Webhook 丢失导致无法签发 Token。
  2. 仅针对近期活跃仓库使用 `since=<last_sync>` + `If-None-Match: <etag>` 补漏偶发丢失的协作事件，并补全 PR `additions/deletions/changed_files`（`304` 零限流、零写入；不再轮询 Teams/Members/Labels）。
  3. **配置同步 ETag 兜底**：周期检查各白名单 Org 的 `<org>/.osdi` `main` 最新提交（`If-None-Match`），仅在提交变化时拉取 `tar.gz` 并执行纯 TS YAML 合并，补齐遗漏的 `push` Webhook；无效 YAML 安全回滚。
- **P3 — 维护任务（每日一次）**：当 `events.mode === "all"` 时按 `events.retention_days` 滚动清理过期 `events` 行。
- **限流与退避**：读取 GitHub 响应头 `x-ratelimit-remaining`，低于 `200` 自动暂停 P2 任务至 `x-ratelimit-reset`；单任务失败按 `min(2^error_count, 60)` 分钟指数退避，绝不拖垮其他任务。

### 6.3 冷启动与按需历史回溯：本地 `osdi backfill`
- **默认策略**：OSDI 部署完成后**默认从当前时刻开始采集**，不自动回溯历史，零爆 Free Tier 风险。
- **按需回溯**：维护者在本地运行 Go CLI：
  ```bash
  osdi backfill --org acme-core --since 2025-01-01 --endpoint https://osdi.acme.dev
  osdi backfill --org acme-core --discord --since 2025-01-01
  ```
- Go CLI 在本地通过 GitHub GraphQL API（单页批量拉取 Issue/PR + Labels + Reviews + Comments）与 Discord REST API 拉取历史数据，支持 Charm v2 进度条与本地 Checkpoint 断点续传，**严格分批（单次 HTTP 请求上限 25 个 Thread 或 100 条 Comment，保护 Worker 10ms CPU 预算）** 调用 `POST /api/internal/ingest/batch`：
  - **两阶段入库防重复重算**：导入期间各批次携带 `recompute: false` 高速落盘事实表；全部分片完成后由 CLI 发送最后一次 `mode: "recompute"` 按触达的贡献者/日期分批触发预聚合重算，速度提升 10 倍且绝不超 CPU 预算。

---

## 7. API 契约（Hono + OpenAPI 3.1）与边缘缓存

服务端基于 **Hono + `@hono/zod-openapi` + 原生 Cloudflare D1 预编译语句**（零 ORM 开销，严守 Workers Free Tier 包体积与 10ms CPU 预算），导出 `/openapi.json`（完整 32 个强类型 Schema）与交互文档 `/docs`（Scalar），并由内部 `cli/cmd/dx codegen` 自动为 Go CLI 生成强类型客户端类型。

### 7.1 公开只读 API（13 个正交端点，免鉴权，全量接入 Cloudflare Edge Cache）

| 端点 | 用途 | 缓存策略 |
| :--- | :--- | :--- |
| `GET /api/v1/meta` | 站点信息、托管的 GitHub Orgs 列表与生效的 `.osdi` Commit SHA | `s-maxage=60` |
| `GET /api/v1/orgs/:org` | 单 Org 完整治理快照（成员、Groups/SIG、Repos、Labels、Sources） | `s-maxage=60` |
| `GET /api/v1/threads` | **统一列表 + 全文检索**（支持 `q` 走 FTS5 `trigram`/`<3` 字兜底 `LIKE`，组合过滤 `org/repo/kind/state/label/author/since`） | `s-maxage=30` |
| `GET /api/v1/context?uri=...` | **AI 上下文打包接口**（Query 参数避免 URI 内 `/` 与 `#` 被截断）：单次返回主帖 + 精简评论 + `thread_links` 关联图 + 责任 SIG | `s-maxage=30` |
| `GET /api/v1/triage` | **Loop Engineering 巡检接口**：未回复社区帖 + 未打标 Issue + 待审 PR | `s-maxage=60` |
| `GET /api/v1/events` | 可选事件审计流（由 `events.mode` 控制，默认 `governance`；`off` 时返回 `{ enabled: false, events: [] }`） | `s-maxage=30` |
| `GET /api/v1/stats/pulse` | 大屏统计数据与近期 Releases（可选 `?org=` 切片，读 `activity_rollups`） | `s-maxage=120` |
| `GET /api/v1/contributors` | 公开贡献者排行榜与检索（支持 `?org=` 筛选，读 `contributor_stats`） | `s-maxage=120` |
| `GET /api/v1/contributors/:login` | 单人多维贡献详情 + 跨 Org 官方角色徽章 + 事实明细列表 | `s-maxage=120` |
| `GET /c/:login/proof.json` | **Ed25519 签名的可验证贡献证明 JSON** | `s-maxage=300` |
| `GET /c/:login/card.svg` | 纯 TS 模板直出动态 SVG 证明卡片（零 WASM/headless 开销，严守 3MB 体积与 10ms CPU 预算），可直接嵌入 GitHub README | `s-maxage=300` |
| `GET /.well-known/osdi-pubkey.json` | 本实例 Ed25519 公钥（JWK），供任意第三方离线验签 | `s-maxage=3600` |
| `GET /api/v1/health` | 同步水位、Webhook 存活时间、各任务错误状态（供 `/status` 页） | `no-store` |

### 7.2 内部与受控写入 API

| 端点 | 鉴权方式 | 用途 |
| :--- | :--- | :--- |
| `POST /webhooks/github` | HMAC-SHA256 | 接收 Public GitHub App 事件流（含 `<org>/.osdi` `push` 自动同步触发） |
| `POST /api/internal/ingest/batch` | Admin Token（Cloudflare Worker Secret） | 接收 `osdi backfill` 批量历史数据 |

---

## 8. Go CLI (`fang` + Charm v2) 与 AI Loop Engineering

CLI 基于 **Go + `fang` + Charm v2 (`bubbletea/v2`, `bubbles/v2`, `lipgloss/v2`) + YAML 严格解析器（`KnownFields`）与 JSON Schema** 编译为单文件静态二进制（零运行时依赖）。

### 8.1 双模输出机制
- **Human TTY 模式**：自动检测标准输出为终端，启用 `fang` 美化帮助页、`lipgloss/v2` Terraform 风格 Diff 树、交互式破坏性操作确认框与 `bubbles/v2` 进度条。
- **AI / Machine 模式**：检测到管道非 TTY，或用户显式传入 `--format md|json|jsonl` 时，**完全剥离 ANSI 转义码与交互提示**，支持 `--max-chars` 硬截断保护 LLM 上下文窗口。

### 8.2 命令清单
- **AI 查询与 Loop Engineering（免鉴权，支持 `OSDI_ENDPOINT` 环境变量或 `--endpoint`）**：
  - `osdi search <query> [--org ...] [--source issue,pr,discussion,discord] [--since 14d] [--format md]`
  - `osdi context <uri> [--max-chars 12000] [--format md]`
  - `osdi triage [--org ...] [--since 48h] [--unanswered] [--format md]`
  - `osdi issues / prs / discussions / discord [--org ...] [--repo ...] [--state open]`
  - `osdi org [info|members|groups|owns <repo>|whois <handle>] [--org ...]`
  - `osdi contributor <github-login> [--org ...]`
  - `osdi events [--org ...] [--type ...] [--since 24h]`
  - `osdi llm-guide`（打印面向 AI Agent 的极简操作手册与 URI 规范，可直接作为 Skill 注入）
- **联邦 GitOps 治理（在对应 `<org>/.osdi` 仓库内运行）**：
  - `osdi validate`（YAML 语法、严格 `KnownFields`、跨文件引用与 JSON Schema 校验）
  - `osdi plan [--format md] [--detailed-exitcode]`（只读实时对比 YAML 与线上 GitHub 状态，也是唯一的漂移检测入口）
  - `osdi apply`（本地借用 `gh auth token` 执行，破坏性变更强制人工确认）
- **初始化与运维**：
  - `osdi init`（交互式表单：生成公开仓库文件 —— `<org>/.osdi` YAML + `$schema`、`mise.toml`、标准 GitHub Actions Workflows 与可选 `infra/` Terraform 目录，默认本地 state）
  - `osdi setup`（交互式 `huh` 向导：选择 Self-hosted / OSDI Cloud / Custom，经 `mise` 安装工具链，收集 `zone_id`、`cloudflare_account_id` 与一次性 3 权限 `CLOUDFLARE_API_TOKEN`，执行 `terraform apply` 与 `cf d1 migrations apply`，注册只读 GitHub App、生成 Ed25519 密钥并可选接入 Discord Bot，将全部密钥原子写入 Cloudflare Worker Secrets，每一步检查结果均清晰打印）
  - `osdi backfill [--org ...] [--since YYYY-MM-DD] [--repo ...] [--discord]`
  - `osdi tui`（可选人类交互式终端浏览器）

---

## 9. Web UI（React + Vite + Tailwind）与可验证贡献者证明

前端位于 `packages/web`，采用 **React + Vite + Tailwind CSS + TanStack Query + ECharts/Recharts**，构建产物作为 **Cloudflare Workers Static Assets** 与 Hono API 同源部署（零 CORS 开销，由 Terraform `cloudflare_workers_script` 在同一次 `terraform apply` 中与 API 一并发布）。
> **Workers Static Assets 路由配置要点**：`wrangler.toml` 中配置 `not_found_handling = "single-page-application"` 与 `run_worker_first = ["/api/*", "/webhooks/*", "/c/*/proof.json", "/c/*/card.svg", "/.well-known/*", "/openapi.json", "/docs"]`，确保浏览器访问 `/c/alice` 落入 React SPA，而 `/c/alice/card.svg` 与 `/api/*` 精准命中 Hono Worker。

### 四大核心页面
1. **Org Pulse 数据大屏（`/`）**：
   - 顶部支持 **All Orgs / 单 Org 切换器** + 各 Org 当前生效的 `.osdi` Commit 版本链接。
   - 展示 30d/90d 活跃贡献者、PR 合并速率、TTFR 首次响应中位数、跨仓库活动热力图、最新 Releases。
2. **公开事实与治理透视（`/governance` & `/explore`）**：
   - 从 `<org>/.osdi` IR 实时渲染组织架构树（Committee / SIG / WG → Repos → Maintainers）。
   - 跨平台 `trigram` 毫秒级全文检索；议题详情页可视化展示 `thread_links` 因果链路（`Discord 反馈 → Issue → PR`）。
3. **酷炫的贡献者证明（`/c/:github_login`）**：
   - 展示多维贡献雷达/矩阵：**Code（合并 PR）· Review（评审）· Triage（议题）· Q&A（Discussion 解答）** + 跨 Org 官方角色徽章 + 活跃热力图 + 可点击下钻的真实贡献事实列表。
   - 提供一键复制动态 SVG 徽章（`/c/:login/card.svg`）与下载 **Ed25519 密码学签名证明**（`/c/:login/proof.json`），附带站内在线验签器（读取 `/.well-known/osdi-pubkey.json` 浏览器本地验签）。
4. **系统透明状态页（`/status`）**：
   - 展示当前生效的各 Org `.osdi` Commit SHA、最近 Webhook 到达时间、Discord 各 Forum 同步水位与 D1 运行健康度。

---

## 10. 自部署与 Terraform 基础设施

官方提供自包含、**100% 零密钥**的可复用 Terraform Module（[`terraform/cloudflare`](../terraform/cloudflare/README.md)），仅依赖 Cloudflare Provider v5（`cloudflare/cloudflare ~> 5.0`），不使用 `hashicorp/random`，不定义任何敏感变量或敏感输出。它供各组织在自己的公开 `<org>/.osdi` 仓库 `infra/` 目录（或私有运维仓库）中通过固定版本 Release Asset 引用，模块本身**不包含任何 `backend` 配置**（默认使用本地 state，远端状态归调用方根模块），并在**单次 `terraform apply`** 内完成：D1 数据库、预构建 `cloudflare_workers_script`（`worker.js` + `assets/` + `DB` / `OSDI_CONFIG` 两个非敏感绑定）、自定义域名与单体 Cron Trigger。模块显式设置 `keep_bindings = ["secret_text"]`，因此由 `osdi setup` 写入 Cloudflare Worker Secrets 的密钥在每次 `terraform apply` 后都会原样保留；**`tfstate` 与 D1 中均零密钥**。官网与文档站（`packages/docs`）仍属于一次性静态配置，直接通过 Cloudflare Pages / Workers Builds（Git Integration）托管，**0 Terraform、0 GitHub Secrets**。部署输入全部抽象为强类型 **Terraform Variables**（无一次性向导令牌、两阶段资源挂载开关或 Cron 开关）：

```hcl
module "osdi" {
  source = "https://github.com/xaclabs/osdi/releases/download/v0.2.0/osdi-cloudflare-v0.2.0.zip"

  zone_id               = var.cf_zone_id
  cloudflare_account_id = var.cf_account_id
  domain                = "osdi.acme.dev"
  site_name             = "Acme Open Source"
  orgs                  = ["acme-core", "acme-plugins"]

  # 可选：默认指向 ${path.module}/dist（osdi-cloudflare-vX.Y.Z.zip 解压后的布局）
  bundle_dir = "${path.module}/dist"

  # 可选（以下均为默认值）
  compatibility_date = "2025-09-27"
  events = {
    mode           = "governance" # off | governance | all
    retention_days = 90
  }
}
```

**标准两步上线流程（v0.2.0）**：

1. **`osdi init`**：交互式表单生成公开仓库文件 —— `.osdi` YAML + `$schema`、`mise.toml`、GitHub Actions Workflows，以及可选 `infra/` Terraform 目录（默认本地 state）。
2. **`osdi setup`**：交互式 `huh` 向导，一次完成：
   - 选择 **Self-hosted** / **OSDI Cloud** / **Custom**；
   - 经 `mise` 安装固定版本工具链；
   - 收集 `zone_id` 与 `cloudflare_account_id` 写入 `infra/terraform.tfvars`（顺序与 Cloudflare Dashboard API 面板一致），并收集一次性 3 权限 `CLOUDFLARE_API_TOKEN`（`Account | D1: Edit`、`Account | Workers Scripts: Edit`、`Zone | Workers Routes: Edit`）；
   - 运行 `terraform apply` 拉取自包含部署包并创建资源，随后运行 `cf d1 migrations apply` 应用远端 D1 迁移（D1 Time Travel 自动备份，无需 `cf auth login`）；
   - 注册只读 Public GitHub App、自动生成 Ed25519 签名密钥对，并可选接入只读 Discord Bot（开启 `MESSAGE_CONTENT` Privileged Intent）；
   - 将全部密钥原子写入 **Cloudflare Worker Secrets** —— `tfstate` 与 D1 均零密钥；每一步检查结果都会清晰打印；
   - **无需 R2 桶、无需绑定信用卡**。

**单步逃生舱（可选）**：`osdi init` 后若希望手动执行基础设施步骤，可导出 `CLOUDFLARE_API_TOKEN` 并填好 `infra/terraform.tfvars`，运行 `mise run apply` 与 `mise run migrate`（等价于 `terraform -chdir=infra init && terraform -chdir=infra apply` 与基于 Terraform outputs 的 `cf d1 migrations apply`）。

**可选团队远端状态**：默认本地 state 开箱即用且不含任何密钥；团队可随时运行 `terraform -chdir=infra init -migrate-state` 迁移到 HCP Terraform（免费、无需绑卡）或 Cloudflare R2 / S3。由于 `tfstate` 零密钥，远端后端只解决协作与状态锁，不承担密钥保管职责。

**密钥与配置绑定**：Terraform 仅将 `OSDI_CONFIG` 以单一 `plain_text` JSON 绑定注入 Worker，并保留 `DB` D1 绑定；所有密钥由 `osdi setup` 原子写入 Cloudflare Worker Secrets，`keep_bindings = ["secret_text"]` 保证升级 `terraform apply` 不丢失。上游版本升级只需切换 release bundle 版本，运行 `terraform -chdir=infra init -upgrade && mise run apply`，若 `migrations/` 有变更再运行 `mise run migrate`。

**发布工作流（`.github/workflows/release.yml`）**：推送 `v*` tag（或手动 `workflow_dispatch`）仅使用内置 `GITHUB_TOKEN`（**零 Cloudflare Secrets**），交叉编译 `linux/amd64`、`linux/arm64`、`darwin/amd64`、`darwin/arm64`、`windows/amd64` 的 `osdi` CLI，生成 `osdi-cloudflare-vX.Y.Z.zip` 与 `SHA256SUMS` 并发布 GitHub Release。

---

## 11. Monorepo 结构与分阶段 MVP 路线图

### 11.1 仓库目录规划
```text
umibozu/ (osdi)
├── docs/
│   └── architecture.md        # 本文档
├── spec/
│   └── openapi.json           # Hono 导出的 OpenAPI 3.1 契约（供 Go CLI 代码生成）
├── packages/
│   ├── shared/                # 零依赖共享加密/验签原语 (@osdi/shared: canonicalizeJson / Ed25519 verify)
│   ├── server/                # Cloudflare Worker (Hono + 原生 D1 SQL + Migrations + Cron + Webhooks)
│   ├── web/                   # React + Vite + Tailwind SPA (Workers Static Assets)
│   └── docs/                  # Next.js + Fumadocs + shadcn/ui + MagicUI 官网首页与文档站
├── .github/
│   └── workflows/
│       └── release.yml        # v* tag 发布跨平台 osdi CLI + osdi-cloudflare-vX.Y.Z.zip + SHA256SUMS
├── cli/                       # Go CLI (`cmd/osdi` + 内部 `cmd/dx` codegen/check/build/release-bundle/doctor)
├── terraform/
│   └── cloudflare/            # 自包含 Cloudflare Terraform 自部署 Module（单次 apply；调用方自管 backend）
├── actions/                   # 可复用 GitHub Actions (osdi-plan)
└── examples/
    └── dot-osdi/              # 标准 <org>/.osdi YAML + JSON Schema 范例与 Workflow 模板
```

### 11.2 分阶段实施路线图

- **Phase 1 — 治理与数据底座闭环（核心骨架）**
  - Go CLI：YAML + JSON Schema 解析器（严格 `KnownFields`）、`osdi validate` / `osdi plan`（含 `--detailed-exitcode`）/`osdi apply`（借 `gh auth token`，覆盖 Teams / Members / Repos / Labels）。
  - Server：Hono + Drizzle + D1 全套 Migration（12 张核心表 + 1 张可选 `events` 表）、`OSDI_CONFIG` 单一配置绑定与 `EventSink`（默认 `governance`）、`POST /webhooks/github`（HMAC + 白名单 + 丢弃私仓 + 父实体优先 Upsert + `<org>/.osdi` `push` 自动同步：单次 `tar.gz` 拉取 + 纯 TS YAML 合并 + 无效 YAML 安全回滚）、Cron ETag 配置同步兜底与 `ingest_sources` 冲突检测。
- **Phase 2 — 跨平台知识图谱、Discord 增量采集与 AI CLI**
  - Server：预算制单 Cron 调度器（Discord Forum REST 增量 + GitHub 安装态自愈与轻量 ETag 补漏）、`thread_links` 自动抽取、统一 `GET /api/v1/threads?q=...`（FTS5 `trigram` + `<3` 字兜底）、`/api/v1/context?uri=...` 与 `/api/v1/triage`、OpenAPI 3.1 导出。
  - Go CLI：基于 OpenAPI 生成强类型客户端，落地 `search` / `context` / `triage` / `org` / `llm-guide` 与双模输出（TTY vs `--format md`）。
- **Phase 3 — 数据大屏与可验证贡献者证明**
  - Server：`contributor_stats` / `activity_rollups` 幂等预聚合、Ed25519 签名证明接口 `/c/:login/proof.json` 与动态 SVG 卡片 `/c/:login/card.svg`、Edge Cache。
  - Web（React + Vite + Tailwind）：Org Pulse 大屏（支持多 Org 切换）、公开事实与治理透视页、贡献者证明页与在线验签器、`/status` 透明状态页。
- **Phase 4 — 历史回溯、Terraform 与 5 分钟自部署打磨**
  - Go CLI：`osdi init` 交互式脚手架与 `osdi setup` 本地引导、`osdi backfill`（GraphQL + Discord 本地并发分片回溯 + 断点续传）。
  - Server & Infra：自包含零密钥 `terraform/cloudflare` Module（单次 apply 创建 D1 + Worker + 自定义域名 + Cron，`keep_bindings` 保留 Worker Secrets）、`osdi setup` 原子写入 Cloudflare Worker Secrets、`actions/` 可复用 Workflow、`.github/workflows/release.yml` 零 Cloudflare Secret 发布流水线与端到端文档。
