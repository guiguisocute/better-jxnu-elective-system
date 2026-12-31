# 数据架构

> **状态：已实施**（2026-05-21 完成迁移）。
> 当前状态见 §2 目录树；如要新建学期，按 §7 SOP 走。

## 1. 总体思路

数据流分三层：

```
学校教务系统 (爬虫/油猴)
        │  抓取
        ▼
   data/semesters/<sem>/raw/*.json       ← 每学期重抓的快照（5 份）
   data/master_raw/training_plan.json    ← 跨学期累积的培养方案
        │
        │  python build_data.py (覆盖式重算，零状态)
        ▼
   data/master/*.json                    ← 跨学期持久化派生数据（4 份）
        │
        │  同一 build 顺手输出
        ▼
   public/*.json                          ← 前端 fetch 的产物
```

**核心设计原则：**

1. **覆盖式 build** —— `python build_data.py` 每次从 raw 全量重算 master + public。零状态、幂等、可回滚（删了 master 重跑就回来）。
2. **课程定义和师课绑定解耦** —— master 里的课程是稳定定义（学分/性质/培养方案归属），师课绑定属于"某学期某 section"，不进 master。
3. **学期作为顶层维度** —— `data/semesters/<sem>/raw/` 是每学期独立目录，永不混淆。
4. **入口级稳定文件名** —— raw 只按两类数据契约命名：预选使用 `preselect_catalog.json`，正选/补退选共用 `formal_schedule.json` 与 `formal_capacity.json`。学校原文件名和页面阶段只属于抓取层；`addDrop_schedule.json` 仅保留为历史兜底。

---

## 2. 目录结构

```
better-jxnu-elective-system/
├── data/
│   ├── ARCHITECTURE.md                    ← 本文件
│   │
│   ├── master_raw/                        ← 跨学期 raw（仅培养方案）
│   │   └── training_plan.json             ← 一份累积大文件，年级×专业 全集
│   │
│   ├── build_config.json                  ← 构建期配置（后台 Go 面板唯一写入点）
│   │                                        testSemesters / mirrorSemesters /
│   │                                        liveEnrollmentSemester / featureFlags
│   │
│   ├── master/                            ← build 产物，跨学期持久化（committed）
│   │   ├── courses.json                   ← cid → 课程定义（不含 teachers）
│   │   ├── teachers.json                  ← teacherId → 教师档案（跨学期累积）
│   │   ├── plan_courses.json              ← planKey → 该方案全部课程
│   │   └── major_requirements.json        ← 各 (年级×专业) 毕业学分要求
│   │
│   ├── semesters/                         ← 每学期一份目录（目录名 = 学期 key = YYYY-MM）
│   │   ├── 2025-09/
│   │   │   ├── meta.json                  ← 学期元信息（label="YYYY-MM"、起止日期、抓取时间戳）
│   │   │   └── raw/                       ← 学期级 raw
│   │   │       ├── preselect_catalog.json ← 预选界面所有课（cid + 候选 teachers）
│   │   │       ├── formal_schedule.json   ← 正选/补退选共用课表（section 级：班级/教师/教室/时间）
│   │   │       ├── formal_capacity.json   ← 正选/补退选共用 xk 容量快照
│   │   │       ├── course_details.json    ← CAS 后 CourseInfor 课程级补充信息（Go 后端限速核查）
│   │   │       ├── openclass_status.json  ← 选课开班状态；没有 formal_schedule 时作 sections 兜底
│   │   │       ├── addDrop_schedule.json  ← 仅兼容历史输入；新数据不再生成
│   │   │       └── xk_capacity.json       ← 旧容量文件兼容输入；新数据不再生成
│   │   └── 2026-09/                       ← 当前 isCurrent
│   │       └── ...
│   │                                        （早先的 archive/v5_legacy/ 旧培养方案已删，
│   │                                          需要时去 git 历史里翻）
│
└── public/                                ← 前端 fetch 产物（committed）
    ├── data_manifest.json                 ← 轻量清单，指向带内容哈希的数据 URL
    ├── data/courses.<hash>.json           ← 轻量课程列表（不含简介/先修说明）
    ├── data/course_details.<hash>.json    ← 按需加载的课程详情字段
    ├── data/formal_sections.<sem>.<hash>.json ← 单学期课表
    ├── courses.json / formal_sections.json ← 旧聚合路径，仅供 Go 安全闸和外部兼容
    ├── plan_courses.json                  ← master/plan_courses.json 的拷贝（sim 模式懒加载）
    ├── app_config.json                    ← build_config.json 的运行期投影（测试学期/功能开关等）
    └── major_requirements.json            ← master/major_requirements.json 的拷贝
```

---

## 3. Raw 文件清单和职责

### 3.1 跨学期 raw（master_raw/）

| 文件 | 来源 | 频率 | 内容要点 |
|------|------|------|---------|
| `training_plan.json` | 教务系统培养方案界面 | 一年一次（新生入学时补抓本届） | 顶层 = (年级×专业)，嵌套 `课程[]`、`毕业最低学分`、`专业限选最低学分`、`按性质汇总` |

**累积策略**：新一届入学时把新爬的并入现有 JSON（年级唯一即可去重）。**不删旧年级**——2022级 数据在 2026 仍要查询。

### 3.2 学期级 raw（semesters/<sem>/raw/）

| 文件 | 阶段 | 来源 | 抓取时机 | 备注 |
|------|------|------|----------|------|
| `preselect_catalog.json` | 预选 | 预选课目录界面（油猴） | 预选进行中 | 全集（学校把所有可能开的课列出来，含大量实际不开班的） |
| `formal_schedule.json` | 正选 | 开课安排公告（油猴） | 正选开始前夕 | section 级，含教师/班级/教室/时间 |
| `formal_actual.json` | 正选 | 选课系统 | 正选进行中 | 与 schedule 对照可看到正选阶段又被裁掉的课。暂可空。 |
| `addDrop_schedule.json` | 历史兼容 | 旧流程输入 | 不再新增 | 若某旧学期没有 formal_schedule 才作为兜底；正选/补退选课表现已确认完全一致。 |
| `addDrop_actual.json` | 补退选 | 选课系统 | 补退选进行中 | 暂可空。 |
| `openclass_status.json` | 正选(兜底/补充) | 选课开班界面（`tools/crawl_courses.py` + `tools/cas_login.py` 爬取） | 开班阶段 | 真实开班：课程号/老师(必修带教号)/容量/班级名称/选课人数；**无星期/节次/教室**。没有正式课表时生成 formal sections；正式课表到位后，仍补充 master 课程/教师，并按 `(课程号, 班级名称)` 精确回填容量。 |
| `formal_capacity.json` | 正选/补退选 | xk 选课系统（真实学生账号登录） | 对应阶段开放期间 | 始终从 `formal_schedule.json` 取课程号；两个阶段共用快照文件，阶段切换时只在面板修改容量嗅探 URL。旧 `xk_capacity.json` 仅作为兼容输入。 |

**采集只有两条管线。** 默认展示入口决定 timer 运行预选还是正选/补退选：预选只消费目标目录的 `preselect_catalog.json`；正选与补退选共用 `formal_schedule.json`、目标学期和实时人数。两阶段只有容量页面 URL 随时间变化。KKAP 抓取仍显式选择 `ddlSterm` 并逐行校验 `xq`；预选系统关闭期间不以 KKAP 或历史数据替代 CAS 课程目录。

**课程详情补全不维护课程号白名单。** Go 后端按课程号聚合 KKAP 全量行；若某课程没有任何一行携带可解析的正学分，则自动使用其班级号经 CAS 访问 `CourseSetting.aspx → CourseInfor.aspx`，结果缓存为 `course_details.json`。有效缓存按配置周期复用，学校页仍无学分或请求失败时保留旧数据并在后续周期重试。

**注**：当前 `data/raw/course_schedule.json` 实际是 `formal_schedule` 角色。迁移时按学期归类。

---

## 4. 字段真值优先级（merge 规则）

每个字段单独定真值。build_data.py 按这张表 merge：

| 字段 | 来源优先级 | 备注 |
|------|----------|------|
| 课程号 cid | 任何 raw 出现即收录 | 主键 |
| 课程名 | training_plan > preselect_catalog > course_details > formal_schedule | training_plan 命名最规范；详情页只补空值 |
| 课程英文名 | course_details > formal_schedule `课程信息.课程英文名称`（最新非空值） | 同一 cid 跨现有学期无冲突；进入英文搜索索引 |
| 学分 | training_plan > preselect_catalog > course_details > formal_schedule | CAS 课程简介页补公开课表缺失值，不覆盖培养方案/catalog 的非零真值 |
| 课程性质（专业主干/限选 等） | training_plan；已确认人工清单可附加 tag | `data/course_nature_overrides.json` 只补标签，不覆盖方案性质/学分；见 COURSE_NATURE_OVERRIDES.md |
| 学位课 isDegree | **仅** training_plan（`学位课程` 字段非空） | 同上 |
| 开课学院 dept | preselect_catalog > formal_schedule.单位名称 | training_plan 无此字段 |
| 简介 desc | preselect_catalog > course_details > formal_schedule `课程信息.内容简介` | catalog 通常更完整，其余来源只补空值 |
| 先修说明 | **仅** preselect_catalog | 培养方案有简版 `先修课程说明`，但 catalog 的更完整 |
| 标签 公选课 / 公共必修课 | **派生**（cid 前缀规则） | 不依赖 raw |
| 师课绑定（teachers per course） | formal_schedule（actual）> preselect_catalog（candidates） | catalog 列的是候选；schedule 是真实授课 |
| 师课绑定（per section） | **仅** formal_schedule（旧 addDrop_schedule 只作兜底） | section 是单 teacher 粒度 |
| 班级/教室/上课时间 | **仅** formal_schedule（旧 addDrop_schedule 只作兜底） | |
| 教学班容量 | formal_capacity（正选/补退选共用，真实登录实抓）> openclass_status | 按 `(课程号, 班级名称)` 精确连接；阶段切换覆盖同一份最新容量快照 |
| 毕业学分要求 / 按性质汇总 | **仅** training_plan 顶层 | |
| 教师姓名/性别/教号/单位 | preselect_catalog `教师[]` + formal_schedule `任课老师` | 累积进 master/teachers.json |
| 教师邮箱/职称/教学简介 | formal_schedule `任课老师`（最新有效非空值） | 过滤格式错误邮箱及“未定”等占位职称 |
| **学期标签 section.semester** | `data/semesters/<sem>/meta.json` 的 `label` | 目录名是权威源；raw 内 `学期` 字段不参与（已知会出错，见 §8） |

---

## 5. Master 库 schema

### 5.1 `data/master/courses.json`

```ts
type MasterCourse = {
  id: string;                  // 课程号
  name: string;
  englishName: string;         // 正式课表课程信息中的英文名；没有则空串
  credits: number;
  dept: string;                // 开课学院
  desc: string;                // 简介
  prereqId: string;
  prereqDesc: string;
  isDegreeCourse: boolean;
  tags: string[];              // 前缀派生 + nature tags（不含通用 学位课，由 isDegreeCourse 控）
  extraNatureTags?: string[];   // 人工清单确认的全局附加性质（当前空映射不输出该字段）
  plans: CoursePlan[];         // 培养方案归属（年级×专业×方向×性质）
  // 不含 teachers — 师课绑定移到 section 层
};
```

**收录策略**：所有出现在 training_plan + preselect_catalog（任一学期）+ schedule（任一学期）里的 cid 全部入库。当前 catalog 没有但 plan/schedule 有的合成课（如 052030）也进 master。

### 5.2 `data/master/teachers.json`

```ts
type MasterTeacher = {
  id: string;                  // 教号
  name: string;
  gender: string;
  email: string;               // 仅保留格式有效的邮箱；没有则空串
  title: string;               // 职称；过滤“未定”等占位值
  bio: string;                 // 教学简介
  depts: string[];             // 历史所属单位（一般只有 1 个，跨单位转岗时累积）
  firstSeenSem: string;        // 2025-09
  lastSeenSem: string;
};
```

**收录策略**：从所有学期的 preselect_catalog.教师 + schedule.任课教师 累积。

### 5.3 `data/master/major_requirements.json`

不变，沿用现在的 schema：

```ts
type MajorRequirement = {
  year: string;
  major: string;
  directions: string[];
  minTotal: number;
  minMajorElective: number;
  byNature: Record<string, { count: number; sumXf: number }>;
};
```

---

## 6. Public 产物 schema（前端 fetch）

### 6.1 `public/data_manifest.json` + `public/data/`
前端先重新验证轻量 manifest，再读取其中的内容哈希 URL。课程列表仍是当前学期 catalog 命中课程 + formal 教师补全，但不含 `desc` / `prereqId` / `prereqDesc`；这些字段集中在 `course_details.<hash>.json`，首次打开详情时加载。正选简介若与 master 不同，保存为 `formalDesc`。

`public/_headers` 给 `/data/*` 设置一年 `immutable` 缓存；manifest 保持重新验证。构建会清理本目录中旧的同前缀哈希文件，重复构建不产生额外状态。

`npm run build` 在写入 `dist/release.json` 之前，给 `dist/data_manifest.json` 增加以下可选字段。它们只存在于发布包，原有数据路径保留给旧客户端。

- `packedCourses` 指向 `catalog.<hash>.json`。课程用索引引用相同的教师和培养方案记录。索引按完整记录去重，保留不同的单位、方向、学位课属性和原有顺序。前端只展开一次，所有使用方应将共享记录视为只读。
- `capacityHistory` 指向 `capacity_history.<hash>.json`，按学期和课程号保存最小、最大班级容量。预选只下载这份摘要。每门课取不晚于所选学期的最近有效记录，跳过测试学期和非正容量。
- `planShards` 和 `detailShards` 分别记录一组文件的版本和桶数。按 `src/lib/dataShards.ts` 中的 `bucketOf` 由完整方案名或课程号定位 `/data/{plan|detail}.<revision>.<bucket>.json`，再按完整键查找。同桶的请求共享下载和解析结果。整组内容改变会生成新版本。不要直接修改发布包中的单个分片。

开发服务器和旧发布清单直接使用原始课程目录。缺少容量摘要时，预选只加载最近一个符合条件的学期课表作为参考。正选、模拟课表、上学期快评共用按 URL 缓存的教学班数据。

### 6.2 单学期 `formal_sections.<sem>.<hash>.json`
每学期读取唯一的 `formal_schedule.json`；仅在它不存在时读取历史 `addDrop_schedule.json` 兜底，绝不把二者叠加。前端按 manifest 只下载选中学期，切换学期时复用已加载文件。旧 `public/formal_sections.json` 仍输出全学期轻量聚合，专供 Go 安全闸与外部兼容，不再由前端读取。

### 6.3 `public/major_requirements.json`
master/major_requirements.json 的副本。发布时按年级和专业与课程清单合并，即使某方案缺课表或毕业要求也保留另一侧。模拟选课未选专业时不请求这两张表。选定专业、选择转专业的原专业或预览导入档案时按需加载对应分片。开发服务器和旧清单沿用聚合文件，两种路径都用 `indexPlans` 合并。

运行 `npm run build` 后用 `node tools/benchmarkShards.mjs` 核对每个键的分片、字段和顺序，测量 gzip 体积与本地解析时间。可用 `node tools/benchmarkCourseList.mjs` 和 `node tools/benchmarkAi.mjs` 对照本地 Git 基线，末尾可追加基线提交号。测试只读静态数据，不会请求线上模型或教务服务。

---

## 7. 每学期入库 SOP

> **常态是自动的**：线上 `jxnu-sync.timer` 每 15 分钟触发 `jxnu-backend sync --scheduled`，
> 由 Go 后端抓 KKAP 开课安排 + xk 实时容量、过安全闸、跑 `build_data.py`、只在有变化时
> commit+push（目标学期在后台面板「日常设置」里改）。下面这套手动流程用于新学期首次落地、
> 预选目录采集（Go 后端不碰 `preselect_catalog.json`），以及自动链路出问题时的兜底。

```bash
# 1. 抓取（油猴/爬虫，本仓库外）
#    → 拿到 5 份学期 raw + （新生入学时）培养方案

# 2. 落盘（目录名 = label = 学期 key，YYYY-MM 形态：秋=09 / 春=03）
mkdir -p data/semesters/2026-09/raw
cp <downloaded>/preselect_catalog_*.json   data/semesters/2026-09/raw/preselect_catalog.json
cp <downloaded>/formal_schedule_*.json     data/semesters/2026-09/raw/formal_schedule.json
# ... 其余三份按需

# 3. 维护 meta.json（手填）
cat > data/semesters/2026-09/meta.json <<'JSON'
{
  "label": "2026-09",
  "startDate": "2026-09-01",
  "endDate": "2027-01-15",
  "fetchedAt": "2026-07-15",
  "isCurrent": true
}
JSON

# 4.（仅当有新届入学）合并培养方案
#    把新爬到的 training_plan_2026级 append 进 master_raw/training_plan.json
#    （工具脚本待写：scripts/merge_plan.py）

# 5. 标记前一学期为非 current
#    把上一学期 meta.json 的 isCurrent 改成 false

# 6. 重 build
python build_data.py

# 7. 验证
npm run dev   # 抽查「预选」「正选/补退选」两个入口
```

---

## 8. 迁移历史

**2026-07-01** 2026-09 正选真实容量到位（xk 实抓）：
- 新增 raw stage `xk_capacity`（`tools/crawl_capacity.py` 真实学生账号登录 xk 选课系统爬取）；`data/semesters/2026-09/raw/xk_capacity.json` = 逐课程号 `Step3/ChangeClass.aspx`（当时选课阶段为「正选第二阶段」，Step 前缀需随阶段核对）实抓，1418 门课程号，1410 门可见（1 门 blocked，7 门空班级列表），覆盖 2026-09 全部 1420 个课程号中的绝大多数。
- `build_data.py`：新增 `build_xk_capacity_lookup`，按 `(课程号, 班级名称)` 提取 `enrolled+remaining` 为容量，始终可信（不受 `TRUST_OPENCLASS_CAPACITY` 影响）；`build_public` 里 `capacity_lookup = {**oc_lookup, **xk_lookup}`，xk 覆盖 openclass。
- 产物：2026-09 的 4356 个 formal section 里 4340 个拿到真实容量（此前全部为 null）。

**2026-06-28** 2026-09 真实正式课表到位：
- 新增 `data/semesters/2026-09/raw/formal_schedule.json`（8453 条时段记录，聚合为 4340 个教学班 / 1415 个课程号），含真实教师、星期、节次与教室。
- `build_data.py` 调整 section 来源优先级：正式课表优先，`openclass_status` 仅在课表缺失时兜底；openclass 仍参与 master 课程/教师累积。（后续已进一步统一为 `formal_schedule.json`，旧 addDrop 文件只作历史兜底。）
- 正式课表与 openclass 做字段级合并：按 `(课程号, 班级名称)` 精确连接，恢复可唯一匹配教学班的容量；未匹配班级保持空值。
- 对新课表做字段级质量核对后增量扩展 master：课程补英文名与缺失简介；教师补有效邮箱、职称、教学简介。上游开课实例 `CourseID` 因同一课程号存在多值，不进入课程 master。
- `meta.fetchedAt` 更新为 `2026-06-28`；2026-09 正选/补退选周课表不再为空。

**2026-06-22** 2026-09 正选改用真实开班数据 + 借用数据归位：
- 新增 raw stage `openclass_status`（`tools/crawl_courses.py` 爬选课开班界面）；`data/semesters/2026-09/raw/openclass_status.json` = 真实 2026 开班（2046 行 / 1941 课程号；含老师/容量/班级名称，无星期节次教室）。
- `build_data.py`：新增 `iter_openclass_rows` + `build_sections_from_openclass`；当时曾由 openclass 生成 formal sections（后续已由正式课表替代）；openclass 课程号/老师仍并入 master。
- **借用的 2025秋 formal 归位**：`data/semesters/2026-09/raw/formal_schedule.json` → `data/semesters/2025-09/raw/formal_schedule.json` + 新建 `2025-09/meta.json`。2025-09 成为带完整周课表的真实历史学期。
- `MIRROR_SEMESTERS` 置空 `{}`（不再镜像）。`TEST_SEMESTERS` 仍含 `2026-09`（缺时段，UI 续标「（测试）」）。
- 产物：`master/courses.json` 7696、`teachers.json` 2240、`public/courses.json` 6213、`public/formal_sections.json` 12855（2026-09 openclass 7783 无时段 + 2025-09 真实 5072 带时段）。

**2026-05-21** 一次性完成迁移：
- `data/raw/course_catalog.json` → `data/semesters/2026-03/raw/preselect_catalog.json`
- `data/raw/course_schedule.json` → `data/semesters/2026-03/raw/formal_schedule.json`
- `data/raw/training_plan.json` → `data/master_raw/training_plan.json`
- 新建 `data/semesters/2026-03/meta.json`（`isCurrent: true`，label 即学期标识）
- `build_data.py` 重写为两段式：`build_master()` + `build_public()`
- 师课绑定从 master courses 移除；教师抽出到独立 `master/teachers.json`（1967 条）
- 课程合成（052030 类）入 master，前端 public/courses.json 仅含当前学期 catalog 命中的 cid（5928 门）

**2026-05-26** 学期 key 全量改 `YYYY-MM`：
- 目录、`meta.label`、`formal_sections.semester`、`courses.semester`、`termToCalLabel` 输出统一 `YYYY-09`（秋）/`YYYY-03`（春）
- 旧形态 `YYYY-春/秋` 完全淘汰；`formatSemesterLabel` 退化为仅按需追加「（测试）」后缀
- `data/semesters/2026-秋` → `data/semesters/2026-09`（git mv）
- `build_data.py:format_semester()` 输出 `YYYY-09/03`；`MIRROR_SEMESTERS = {"2026-09": ["2025-09"]}`
- 前端：`HomePage.currentSemester()` / `sortSemesters()` / `preSemesters` 正则同步对齐
- **section.semester 权威源切换**：原先用 `format_semester(开课安排.学期 字段)`（启发式），改为直接取学期目录的 `meta.label`。原因：这批数据 raw 里 学期 字段写的是 `2025/9/1`，与实际学期不符——目录名才是 ground truth。

迁移前后产物体量对照：

| 文件 | 数量 | 备注 |
|---|---|---|
| `data/master/courses.json` | 7676 | catalog 5928 + 培养方案/开课安排独有 1748 |
| `data/master/teachers.json` | 1967 | 跨学期累积 |
| `data/master/major_requirements.json` | 1152 | (年级×专业) |
| `public/courses.json` | 6210 | 当前学期 (2026-09) catalog 5928 + formal-backfill 282（前端预选侧过滤 inPre=false） |
| `public/formal_sections.json` | 10144 | 2026-09 真实 5072 + 2025-09 镜像 5072 |
| `public/major_requirements.json` | 1152 | master 副本 |

---

## 9. 未决项 / 将来再说

- **学期下拉排序**：`useFormalData.allSemesters` 与 `HomePage.preSemesters` 均按 YYYY-MM **降序**（最近学期排最上 = 下拉首项）。
- **正选与补退选合并**：两阶段课表已确认完全一致，前后端永久共用 formal 数据；仅容量嗅探 URL 在阶段切换时人工调整。
- **教师跨课程聚合**：master/teachers.json 是否带 `taughtCourses: cid[]`？需要算但便于"教师所授课程"查询。暂不加，等真实需求出现。

## 2026级部分课程参考

`master_raw/jxjh_2026_courses.json` 由构建器补入实际有课程的2026级专业，不修改原 `training_plan.json`。来源仅提供课程性质/开课学期，不提供完整毕业要求；派生要求标记 `isPartial=true`，两个最低学分字段为 `null`，前端显示未知并隐藏毕业比例。详见 [REFERENCE_2026.md](REFERENCE_2026.md)。其他年级与完整方案优先保留。

## 历史预选目录与开课要求

`Course.semester` 必须取 `data/semesters/<sem>/meta.label`，不能取学校 raw 的「开课学期」（值可能是“不限”或“每学年第N学期”）；原始要求保存在 `offeringTerm`，详情页继续展示。

manifest 的 `preselectionCourses` 按学期指向 `preselection_courses.<sem>.<hash>.json`。切换历史预选才加载该文件；当前学期复用已加载的课程数据，不把所有历史课程拼到首屏。2027-03为默认预选（当前真实目录6705门），2026-09保留全部5928门预选课程。没有目录时，更新中页只在进入列表后作为兜底，小乌龟落地页始终保留。未来 currentSemester 切换到2027-03也不会移除历史目录；正选文件保持独立且不变。
