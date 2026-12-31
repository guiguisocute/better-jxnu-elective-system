# VPS Go 后端部署与管理

VPS 后端已经收敛为一个 Go 二进制 `jxnu-backend`。它同时负责：

- `127.0.0.1:8787`：公开实时人数、公开运行配置和健康检查；
- `127.0.0.1:8788`：Cloudflare Pages Function 调用的学号实时课表；
- `127.0.0.1:8790`：只允许通过 SSH 隧道访问的中文管理面板；
- `jxnu-backend sync --scheduled`：timer 每 15 分钟检查一次面板配置；到达实际间隔后只运行“默认展示阶段”对应的采集管线，再执行安全闸、构建、提交和推送。
- `jxnu-backend build`：不访问教务采集页面，只使用仓库现有 raw 执行构建、校验和发布，保留油猴/手工采集兼容能力。

常驻层已经没有 Python 服务（早先的 `kkap_service.py` / `live_service.py` / `admin_service.py` 及 `deploy/sync-schedule.sh` 都由这个二进制取代，已从仓库删除，需要时去 git 历史里翻）。Python 只保留为构建期数据流水线：`build_data.py`、`build_student_records.py`，以及 `tools/` 下仍在用的预选目录采集脚本。

## 主站部署

当前主站使用两台机器。私有采集机运行独立余量服务，前端机器用 Nginx 提供静态站点并把同域 `/api/` 请求交给 Pages。下文的三端口一体化安装适用于仍需管理面板和学号服务的部署。

### 私有采集机

1. 从仓库根目录分别执行 `go -C backend build -trimpath -o ../jxnu-backend ./cmd/jxnu-backend` 和 `go -C backend build -trimpath -o ../jxnu-publish ./cmd/jxnu-publish`，安装到 `/opt/jxnu-enrollment/`。跨平台编译时设置目标系统和架构。
2. 将 `XK_USERNAME` 和 `XK_PASSWORD` 写到 `/etc/jxnu-enrollment/backend.env`，仅允许 root 读写。按下文核对学期和批次，使用示例配置生成 `/etc/jxnu-enrollment/config.json`。该文件只放普通配置，服务启动时复制到私有状态目录。单独的采集服务仅监听 `127.0.0.1:18787`，不启动管理面板、个人课表或 Git 同步。
3. 使用 `umask 077`，首次部署时执行 `openssl ecparam -name prime256v1 -genkey -noout -out /etc/jxnu-enrollment/signing.pem`。用 `openssl pkey -in /etc/jxnu-enrollment/signing.pem -pubout -outform der | openssl base64 -A` 导出公钥，配置到 `wrangler.toml` 的 `ENROLLMENT_PUBLIC_KEY`。更换站点时同时更新发布程序允许的主站和 Pages 地址。
4. 安装本目录的 `jxnu-enrollment.service`、`jxnu-publish.service`、`jxnu-publish.timer` 到 `/etc/systemd/system/`。执行 `systemctl daemon-reload` 和 `systemctl enable --now jxnu-enrollment.service jxnu-publish.timer`。采集周期默认 15 分钟，发布定时器每分钟检查一次，仅推送尚未成功提交的快照。用 `curl -fsS http://127.0.0.1:18787/healthz` 检查采集状态。
5. Pages 验签后按采集时间更新 `DB.enrollment_latest`，仅保留最新一份匿名汇总。首次合法推送会建表。超过 30 分钟未采集成功就暂停展示。停用时停止两个服务及发布定时器，立即撤销展示还需删除该表的单行数据并等待最长 20 秒的边缘缓存。新学期需同步更新发布程序、Pages 校验的学期范围和采集配置。

### 前端机器

- `nginx.xk.conf` 供已有 TLS 入口转发到回环 8443 的站点使用。证书需覆盖主站域名。静态目录为 `/var/www/jxnu-elective/current`，API 回源固定的 Pages 项目，用户相关接口不缓存。
- 首次将 `dist/` 安装到 `/var/www/jxnu-elective/releases/initial`，在站点根目录创建指向 `releases/initial` 的 `current` 软链接，设置目录所有者为无登录权限的 `jxnu-web`。把 `update_web.py` 安装到 `/usr/local/lib/jxnu-elective/`，安装并启用 `jxnu-web-update.service` 配套的 `jxnu-web-update.timer`。每两分钟从 Pages 检查一次 `release.json`，复用相同文件，并在全部文件哈希匹配后切换目录。更新出错仍使用当前版本。回退时先停止定时器，将 `current` 重新指向上一个版本。
- **方案和课程详情分片**随新版 `update_web.py` 镜像到本地。建议在 Pages 发布之前更新脚本。旧脚本忽略 `shardIndexHash`，此时 nginx 会把缺少的分片请求转给 Pages。若已激活新版本后才更新脚本，本地分片将在下次构建版本变化时补齐。
- 版本变化时，更新器校验 `shards.json` 的摘要，按相同内容复用旧文件。若有分片缺失，只下载一次 `shards.bin`。这是按清单顺序串接的 JSON 文件经 gzip 压缩的结果，更新器按声明长度解压并逐个核对 SHA-256。分片和常规文件共享文件数与磁盘预算。服务器本地无需保存压缩包。
- 在 `/etc/nginx/jxnu-elective/cloudflare.conf` 仅信任 [Cloudflare 官方网段](https://www.cloudflare.com/ips/) 并指定 `real_ip_header CF-Connecting-IP`。用 32 个随机字节生成十六进制令牌，在 root 独占的 `proxy-headers.conf` 设置 `proxy_set_header X-JXNU-Proxy-Token` 和 `proxy_set_header X-JXNU-Client-IP $remote_addr`。将令牌字符串不含换行的 SHA-256 十六进制摘要填入 `FRONTEND_PROXY_SHA256`。未通过验证时 Pages 使用原始连接地址。
- 切换前用 `nginx -t` 和 `curl --resolve` 检查首页、课程深链接、哈希资源、配置与人数，保留原 Pages 域名作为回退。切换后重新核对 HTTPS、证书续签和最新采集时间。

## 新版教务迁移

正选和补退选默认使用 `jwxt`。新安装默认目标为 `2027-03`，每 900 秒采集一轮。升级时，缺少 `selectionSource` 的旧配置会一次性写入 `jwxt`，原来设为 `2026-09` 的目标学期更新到 `2027-03`，小于 300 秒的间隔调整为 900 秒。已显式选择的来源保持不变。只有手工选回 `kkap` 才会读取旧版人数。

新教务的已选人数与容量上限来自同一次采集。上限未知、班级匹配不唯一或采集失败时不发余量提醒。预选仍使用手工目录，学号导入沿用已有实现。

### 先核对本人账号

在已经注入 `XK_USERNAME` 和 `XK_PASSWORD` 的环境中运行以下命令，将学期改为实际目标。命令直接从环境变量读取凭据，普通终端不会自动继承 systemd 的 `backend.env`。请勿把密码写入命令行、仓库或前端配置。

```bash
~/apps/jxnu-backend/jxnu-backend probe-jwxt 2027-03
```

命令通过 [学校学生入口](https://jwxt.jxnu.edu.cn/student/login) 对应的 CAS 服务登录，在本人菜单下读取选课批次、全部课程第一页及对应人数。只输出汇总，不写配置、快照、raw 或 Git，也不提交任何选退课操作。

- `test: true` 表示测试批次，默认跳过。仅在获准发布本次 2027 春测试批次的匿名汇总后，才在私有配置中同时设置 `previewEnrollmentSemester` 为 `2027-03` 及 `previewEnrollmentBatchId` 为只读命令返回的 `batchId`。监控只认该批次，测试排课不会进入自动静态导入。正式批次优先，正式快照须配合已去掉测试标识的正式课表展示。
- `total` 是当前账号在该批次清空校区、可选资格、余量筛选后看到的总数。不能据此推断所有账号都能看到全校课程。
- `sampleClasses` 和 `sampleCounts` 应一致，`sampleRows` 可以更大，因为一个教学班可有多个时段。上限为零、缺失或低于已选人数时，网站保留人数，容量显示为未知。

### 正式批次开放后切换

1. 确认账号获准采集并发布相应的课程信息。先在「自动构建」关闭自动发布，在面板设置正选目标学期，再到「高级设置」选择「新版教务系统（JWXT）」，将人数刷新设为 900 秒。允许 300–3600 秒。旧版容量地址和单独的课程详情补全在新版不生效。
2. 保存后常驻进程开始逐页读取，每页 20 个教学班，相邻页至少间隔 1 秒。它只接受一个可用学籍和一个符合目标学期的正式批次。检查面板里的最新成功时间、课表行数、教学班数和容量可见课程数。首次启用时请留足整轮采集时间。
3. 要自动更新静态数据，将默认阶段切换为正选/补退选，在「自动构建」启用快照导入及定时同步。每次定时构建只读配置目录内的 `jwxt_latest.json`，不会再向学校抓取一轮。默认要求两份独立采集的课表结构一致。手动「导入本地快照并构建」会跳过连续次数，仍执行完整性和数量检查。
4. 确认新学期已出现在网站，抽查一门多时段课程的周次、教室和人数。人数单独刷新，只有排课、课程信息或容量上限变化才重写相应的 raw。

测试批次、分页缺失、重复班号、学期不符、人数缺失、低于面板阈值或超过两个采集周期的快照都不能导入。检查失败保留上次通过校验的数据。请先核对学校开放范围和面板阈值，再决定是否调整配置。

关闭自动构建只会停止定时发布。若需停止新版采集，在「高级设置」切回 `kkap` 并恢复旧间隔。两个来源不会混用人数快照。旧入口仍需学校开放才能恢复实时更新。

## Fork 自部署清单

这套系统由三块拼成：Cloudflare Pages（前端 + Functions）、Cloudflare D1（评价/举报/开关）、
一台 VPS（Go 后端 + 反向代理）。**源码里不再有任何指向上游作者域名或 Cloudflare 资源的默认值**，
所以 fork 之后必须把下面这几处填成你自己的，否则对应功能直接不可用（而不是悄悄用了别人的）。

先部署 VPS 后端（见下一节），登录面板 → **「部署配置」页**，那一页顶部有一张检查清单，
逐项填完即可；下面这张表是它的文字版：

| 在哪里改 | 改什么 | 不改的后果 |
| --- | --- | --- |
| 面板「部署配置 → 站点身份」 | 站点地址、后端对外地址 | 前端跨域被拒，实时人数与学号课表都取不到 |
| 面板「部署配置 → Cloudflare 账号」 | Account ID / API Token / Pages 项目名 / D1 库 ID | 评价、举报、人机验证、AI 配置全部不可用 |
| 面板「部署配置 → 教务账号与服务密钥」 | `XK_USERNAME` / `XK_PASSWORD` / `LIVE_SECRET` | 没有实时人数，学号导入拿不到实时课表 |
| 面板「部署配置 → 面板自身」 | 管理密码 | 面板口令仍是安装时生成/继承的旧值 |
| 仓库根目录 `.env` | `VITE_ENROLLMENT_API_URL` / `VITE_BACKEND_CONFIG_URL` | 前端不轮询实时人数。兼容旧变量 `VITE_KKAP_API_URL`，它只指定站点后端地址，不选择学校来源 |
| 仓库 `wrangler.toml` | `name`（Pages 项目名）、`[[d1_databases]].database_id`（你自己的 D1 库）、`[vars] LIVE_URL` | 构建期绑定，会连到别人的库或不存在的服务 |
| Cloudflare Pages secret | `LIVE_SECRET`（与 backend.env 里那个一致）、`AI_API_KEY`、独立随机的 `ABUSE_ID_SECRET`（至少 32 字符） | 学号查询 403；AI 帮我选不可用；有用投票、举报与 AI 匿名配额会安全拒绝请求 |
| `deploy/Caddyfile.getxk` | 第一行域名换成你的后端域名 | 反向代理签不到证书 |

D1 建表：把仓库根目录的 `d1_reviews_schema.sql`、`d1_schema.sql` 依次执行一遍
（`npx wrangler d1 execute <你的库名> --remote --file=...`）。回收站与操作日志两张表
（`d1_reviews_audit_migrate.sql`）由 Go 后端启动时自动创建，不用手动跑。

面板「部署配置」页在你填完「后端对外地址」后，会直接把上表里 `.env`、`wrangler.toml`、
Caddyfile 三段配置按你的域名生成出来，照抄即可。

## 部署拓扑：采集机在校园网内，TLS 边缘在公网

后端跑在**校园网内的机器**上，公网只留一台机器做 TLS 反向代理，两者之间用
EasyTier 覆盖网打通。这不是为了省钱，是因为采集速度差了两个数量级：

| 位置 | 拉取 KKAP 全量开课安排（9.07MB / 8497 行） | 学号课表冷启动（含 CAS 登录） |
| --- | --- | --- |
| 校园网内 | **约 2–3 秒** | **约 2 秒** |
| 海外 VPS（Azure 首尔） | 15–90 秒，偶发传输中断 | 8–35 秒，常撞穿 CF Function 的 10s 超时 |

```text
用户 ──HTTPS──> 边缘 VPS (nginx, 证书, 公网 A 记录)
                    │  EasyTier 覆盖网 10.144.0.0/24
                    └──────> 校园机 (jxnu-backend) ──内网──> 教务
```

要点：

- **后端监听覆盖网地址**，不是回环：`PUBLIC_ADDR=10.144.0.1:8787`、
  `LIVE_ADDR=10.144.0.1:8788`。照抄旧的 `127.0.0.1` 会让边缘 nginx 直接 502。
- **`ADMIN_ADDR` 必须留在 `127.0.0.1:8790`**。面板不走覆盖网，只能 SSH 隧道进。
- 边缘 nginx 把 `location /live/` 指向 `10.144.0.1:8788`、`location /` 指向
  `10.144.0.1:8787`，并加 `proxy_connect_timeout 10s`（覆盖网 RTT 约 135ms，
  比回环慢，默认超时下偶发抖动会变成 502）。
  **改完的备份文件不要留在 `sites-enabled/` 里**——那个目录是 glob 包含的，
  备份会被当成第二个同名 server 块加载。
- 回滚 = 把 nginx 两个 `proxy_pass` 改回 `127.0.0.1`，再
  `systemctl --user enable --now jxnu-backend.service jxnu-sync.timer`。
  边缘机上的旧二进制与 unit 文件请保留不删。

### 校园网内必做：让教务域名绕开 docker0

校园 DNS 把 `jwc/xk.jxnu.edu.cn` 解析到 `172.17.5.116`、`uis` 到 `172.17.5.50`，
而 Docker 默认网桥占用整个 `172.17.0.0/16`。装了 Docker 的校园机上，
后端按域名**根本连不上教务**（curl 直接 `code=000`）。加一条明细路由压过它：

```bash
sudo ip route replace 172.17.5.0/24 via <校园网关> dev <网卡>
```

配一个 oneshot systemd 单元让它重启后自动恢复（仓库外维护，见
`jxnu-campus-route.service`）。比改 `daemon.json` 的 `default-address-pools`
温和：后者要重启 docker，会连带弹掉机器上其它生产容器。

## 进入管理面板

在自己的电脑上运行，并保持这个终端窗口打开（占位符换成你自己的 SSH 别名）：

```bash
# 校园机在 NAT 后面，经覆盖网里的公网节点跳一层
ssh -J <边缘VPS别名> -L 8790:127.0.0.1:8790 <校园机用户>@10.144.0.1
```

浏览器打开：

```text
http://127.0.0.1:8790
```

输入安装时生成或从旧面板迁移的管理密码。忘记密码时，在 VPS 上查看：

```bash
grep '^ADMIN_PASSWORD=' ~/apps/jxnu-backend/backend.env
```

面板只监听 VPS 回环地址，公网域名无法打开它；即使 Caddy 配错，也没有管理路由暴露在 8787/8788 上。

## 面板里的阶段化日常选项

“日常设置”页只展示业务语义，不再要求维护者理解 env 键名：

| 面板选项 | 实际作用 | 生效方式 |
| --- | --- | --- |
| 网站默认打开哪个阶段 | 新会话默认显示预选 / 正选与补退选共用入口；用户主动切换后仍尊重用户选择 | 立即生效 |
| 预选目标学期 | 只对应 `preselect_catalog.json`，预选页面无实时人数。后台正选采集独立运行 | 下一轮构建生效 |
| 正选/补退选目标学期 | 两个时段共用 `formal_schedule.json`、所选来源的实时人数与 `formal_capacity.json` | 人数目标立即切换，下一轮同步写 raw |
| 查学号时使用哪一学期的实时课表 | 自动跟随教务，或后端真实切换到指定教务学期；指定后不计入更晚的预建学期 | 清缓存后立即生效 |

学号学期既能从下拉列表选，也能直接输入将来新增的值，例如 `27-28第1学期`。后端会校验该学期是否真实出现在教务下拉框；不存在时返回明确错误，Cloudflare Function 会照旧回落 D1 快照。

以下 KKAP 和容量地址设置只适用于旧版。正选与补退选共用课表与 `formal_capacity.json`，进入补退选时把容量嗅探完整 URL 改成当时页面的真实地址。URL 必须保留 `{courseId}` 占位符，且后端限制为 `https://xk.jxnu.edu.cn`，避免面板配置变成任意网络请求入口。预选没有容量配置。

“自动构建”页提供完整调度设置：总开关、实际构建间隔、正选/补退选共用 KKAP 守候、连续结构稳定次数、CAS 缺失学分补全和限速。timer 只在预选与正选/补退选两条管线之间切换。

KKAP 不再使用页面默认学期。每次先读取 `ddlSterm`，按仓库目标选择明确的教务学期，并逐行验证结果链接中的 `xq`。例如目标为 `2027-03` 时，只接受 `26-27第2学期 / 2027/3/1 0:00:00`；该选项尚未出现时状态为“待命”，不会创建或覆盖 `2027-03` raw。首次出现后默认要求课表结构连续两次一致再自动发布，授课人数和页面序号变化不计入结构变化。面板手动“联网采集并构建”可跳过连续次数，但不会跳过学期和数量安全闸。

预选侧当前仍保留手工 `preselect_catalog.json` 输入：选课系统关闭期间没有可验证的 Step1 页面，后端不会用 KKAP、往期 catalog 或猜测接口伪造预选全集。选择预选为默认阶段后，构建器只认预选目标目录，并把该目录设为唯一 `meta.isCurrent`；将来 CAS 采集器验证后仍写同一文件。

面板另有“仅构建现有 raw”，对应 `jxnu-backend build`。它按当前入口选择 `preselect_catalog.json` 或共用的 `formal_schedule.json`，并跳过课程详情与容量联网采集。

课程详情补全链路为 `CourseSetting.aspx → CourseInfor.aspx`，复用同一个已验证应用级 Cookie 的 CAS 会话。结果落在 `data/semesters/<sem>/raw/course_details.json`，只补 training plan / catalog 的空值，绝不覆盖它们已有的非零学分。这里没有课程号白名单：后端先按课程号聚合 KKAP 全量结果，只有当该课程所有行都没有可解析的正学分时，才自动加入 CAS 补齐队列；有效缓存未过期时不重复访问，失败则保留旧值。学校的 `CourseInfor.aspx` 可能只给课程号、名称和学分而没有内容简介；这种情况下缓存会如实保留空简介，不能把学校未提供的文本伪造为“已同步”。

“日志”页只读展示 `jxnu-backend.service`、`jxnu-sync.service`、`jxnu-sync.timer`，来源、时间范围和行数全部使用后端白名单，不接受任意 unit 或 shell 参数。

“AI 配置”页直接管理 Cloudflare Pages production 的“AI 帮我选”设置：

| 分组 | 可配置项 |
| --- | --- |
| 服务商连接 | OpenAI-compatible API 根 URL、模型名称、只写不回显的 API Key |
| 模型行为 | 可编辑业务系统提示词；候选白名单、JSON 契约和“专业任选 = 任意选修”等固定规则由接口强制追加 |
| 生成参数 | temperature、最大输出 token、上游超时 |
| 预算 | 单用户每日次数、全站每日调用次数、全站每日 token 熔断 |

保存按钮会先 PATCH Pages 项目的 production 环境变量，再创建一次 production 部署；只有部署完成后新配置才会生效。现有 `AI_API_KEY` 始终按 `secret_text` 处理，页面、结果页和日志都不会回显。面板使用的 `CF_API_TOKEN` 需要 `Account / Cloudflare Pages / Edit` 权限；VPS 尚未配置时，“AI 配置”页会先显示一次性 Cloudflare 连接表单，验证成功后以 `0600` 权限写入 `backend.env` 并立即解锁完整配置。

“评价管理 → 人机验证”统一管理 Turnstile / Cap。全站一次只能选择一个 provider，但「评价提交」「举报提交」与「学号查询」可分别开关；切换 provider 会保留另一套凭据。Cap Standalone 与 Valkey 的部署说明见 [`cap/README.md`](cap/README.md)，公网 API 固定走 `https://getxk.betterjxnu.cn/cap`。

## 本地构建与首次部署

采集机不需要安装 Go。在开发机仓库根目录交叉编译（校园机在 NAT 后面，
`-J` 经覆盖网里的公网节点跳一层）：

```bash
mkdir -p dist
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 \
  go build -C backend -trimpath -ldflags="-s -w" -o ../dist/jxnu-backend ./cmd/jxnu-backend
scp -J <边缘VPS别名> dist/jxnu-backend <校园机用户>@10.144.0.1:/tmp/jxnu-backend
```

然后登录采集机：

```bash
cd ~/better-jxnu-elective-system
git pull --ff-only
./deploy/install-backend.sh /tmp/jxnu-backend
```

安装脚本会：

1. 复制二进制、配置模板和三个 user-systemd 单元；
2. 首次安装时从旧 `jxnu-live` / `jxnu-kkap` / `jxnu-admin` env 安全迁移凭据；
3. 停止占用旧端口的 Python 服务并启动 Go 服务；
4. 检查 8787、8788、8790；任一失败会自动恢复旧服务；
5. 新服务健康后禁用旧 Python 单元，但保留原文件以便人工回滚。

如果 VPS 已安装合适版本的 Go，也可以直接运行 `./deploy/install-backend.sh`，脚本会在 VPS 构建。

## 升级

重复执行同一流程即可。`backend.env` 与 `config.json` 不会被覆盖：

```bash
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 \
  go build -C backend -trimpath -ldflags="-s -w" -o ../dist/jxnu-backend ./cmd/jxnu-backend
scp -J <边缘VPS别名> dist/jxnu-backend <校园机用户>@10.144.0.1:/tmp/jxnu-backend
ssh -J <边缘VPS别名> <校园机用户>@10.144.0.1 \
  'cd ~/better-jxnu-elective-system && git pull --ff-only && ./deploy/install-backend.sh /tmp/jxnu-backend'
```

`install-backend.sh` 的快照预热与健康检查会照 `backend.env` 里的
`PUBLIC_ADDR` / `LIVE_ADDR` / `ADMIN_ADDR` 实际取址，绑覆盖网地址也能正确自检。

## 配置文件

```text
~/apps/jxnu-backend/
├── jxnu-backend       # 单个静态二进制
├── backend.env        # 密码/密钥/账号，chmod 600
├── config.json        # 面板维护的普通业务设置，chmod 600
├── last_sync.json     # 最近一次同步状态（含详情缓存数量）
├── acquisition_watch.json # KKAP 等采集器的连续稳定计数，chmod 600
├── jwxt_latest.json   # 新版最近一次完整的正式批次课表、容量和人数，chmod 600
└── sync.lock          # 管理面板与 timer 的跨进程互斥锁
```

- `backend.env` 模板：[`backend.env.example`](backend.env.example)
- `config.json` 模板：[`backend.config.example.json`](backend.config.example.json)

普通设置不要再写进 env。面板保存 `config.json` 时使用临时文件 + `fsync` + 原子替换，三个服务会热读取或在下一次任务开始时读取，无需重启。

修改账号、密码或密钥后才需要重启：

```bash
chmod 600 ~/apps/jxnu-backend/backend.env
systemctl --user restart jxnu-backend.service
```

`LIVE_SECRET` 仍须与 Cloudflare Pages 的同名 secret 一致。
`ABUSE_ID_SECRET` 只存入 Cloudflare Pages secret，不与 `LIVE_SECRET`、验证码或 AI 密钥复用，也不写入仓库。

## 服务、日志与手动操作

```bash
systemctl --user status jxnu-backend.service
systemctl --user status jxnu-sync.timer
systemctl --user list-timers jxnu-sync.timer
journalctl --user -u jxnu-backend.service -n 100 --no-pager
journalctl --user -u jxnu-sync.service -n 100 --no-pager
```

手动联网同步优先点面板“自动构建 → 立即联网采集并构建”，也可以运行：

```bash
systemctl --user start jxnu-sync.service
```

只构建已经手工放入/提交的 raw：

```bash
~/apps/jxnu-backend/jxnu-backend build
```

只读探测某个 KKAP 目标学期，不写 raw、不构建、不改 Git：

```bash
~/apps/jxnu-backend/jxnu-backend probe-kkap 2027-03
```

目标尚未开放时命令正常返回 `state=waiting`，同时列出学校当前开放的教务学期；已开放时返回 `state=available` 和通过逐行学期校验的行数。

旧版 KKAP 同步会核对公开开课行数、构建后教学班数、容量可见课程数。旧版容量抓取失败时保留旧容量，允许更新公开开课安排。新版按完整快照校验，详见[新版教务迁移](#新版教务迁移)。

## HTTP 契约

| 路径 | 端口 | 说明 |
| --- | --- | --- |
| `GET /healthz` | 8787 | 仅返回 `{"ok":true}`；无首份快照时 503，不公开采集详情 |
| `GET /api/enrollments` | 8787 | `source` 标明来源。保留原四列 `items`，新教务另附按相同顺序排列的 `limits`。未知上限为 `null` |
| `GET /api/config` | 8787 | 无敏感运行配置；包含采集目标的仓库学期及映射后的教务学期；前端读取失败时回落静态 `app_config.json` |
| `GET /healthz` | 8788 | 仅返回 `{"ok":true}`；凭据未配置时 503，不公开登录、缓存或错误详情 |
| `POST /student-record` | 8788 | JSON body `{ "sid": "..." }`，需 `X-Live-Secret`；响应形状与 D1 完全兼容，禁止把学号放入 URL |
| 管理面板 | 8790 | 登录、CSRF、8 小时内存会话，仅回环 |

## Caddy

现有 [`Caddyfile.getxk`](Caddyfile.getxk) 不需要改路径：

- `/cap/assets/cap_wasm_bg.wasm` 与 `/cap/<site-key>/{challenge,redeem,siteverify}` 反代到自托管 Cap；其他 `/cap/*`（包括管理面）返回 404；
- `/live/*` 反代到 `127.0.0.1:8788`；
- 其他公开请求反代到 `127.0.0.1:8787`。

验证：

```bash
curl https://getxk.betterjxnu.cn/healthz
curl https://getxk.betterjxnu.cn/api/config
curl -H 'Origin: https://test.better-jxnu-elective-system.pages.dev' \
  -I https://getxk.betterjxnu.cn/api/enrollments
```

Go HTTP 层只记录结构化服务事件，不再把公网扫描的每个 404/501 写入 journal。

## 回滚到旧 Python 服务

仅在新服务无法启动且安装脚本未自动恢复时使用：

```bash
systemctl --user disable --now jxnu-backend.service jxnu-sync.timer
systemctl --user enable --now kkap-realtime.service jxnu-live.service jxnu-admin.service kkap-schedule.timer
```

旧服务目录和旧 user unit 在确认新后端稳定前不要删除。
