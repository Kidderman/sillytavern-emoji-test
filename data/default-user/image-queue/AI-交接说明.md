# 立绘显示器 2.0 · 接手 AI 完整说明书

> 把这份文件交给任何一个具备「读写本地文件 + 调用图像生成接口」能力的 AI，它照着就能接手这套出图工作，不需要看历史对话。
> 配套文件都在同一个目录里，按名字引用：`00-流程总览.md`、`PROMPT-定妆照.md`、`PROMPT-定妆照返修.md`、`PROMPT-新聊天定妆.md`、`PROMPT-插图.md`、`PROMPT-剧照.md`、`人物外貌模板.md`、`CHAIN-QUERY.md`、`crop-portrait.template.ps1`。

---

## 一、这是什么

SillyTavern（本地跑在 `127.0.0.1:8000`）上装了一个第三方插件「立绘显示器 2.0」，目录名 `emoji-test`。插件的活是：把 AI 角色扮演产生的**文字**，变成**图**，并贴回聊天界面。

三样产物：

- **定妆照**：单个人物的标准像，用来锁脸。后续所有图都靠它保持一致。
- **正文插图**：横幅，贴在某一楼正文中间，画这一楼正在发生的事。
- **竖幅剧照**：一张更完整的人物场景图，进右侧立绘列表。

关键认知：**定妆照是地基。** 没有定妆照，同一个角色在不同图里会长成不同的人。

---

## 二、环境

| 项 | 值 |
|---|---|
| 酒馆根目录 | `C:\SillyTavern` |
| 服务 | `node server.js`，端口 8000，日志 `C:\SillyTavern\st_run.log` |
| 插件前端 | `C:\SillyTavern\public\scripts\extensions\third-party\emoji-test\index.js` |
| 插件后端 | `C:\SillyTavern\src\endpoints\emoji-test.js` |
| 用户数据 | `C:\SillyTavern\data\default-user\` |
| 队列与规范 | `C:\SillyTavern\data\default-user\image-queue\` |
| 角色与聊天 | `C:\SillyTavern\data\default-user\characters\{角色卡}\{聊天文件夹}\` |
| 世界书 | `C:\SillyTavern\data\default-user\worlds\` |

Windows 环境，命令用 PowerShell（`pwsh`）。改完 `index.js` / `emoji-test.js` 要 `node --check` 语法检查，再重启服务：

```powershell
$p = (Get-NetTCPConnection -LocalPort 8000 -State Listen).OwningProcess
Stop-Process -Id $p -Force
Start-Process cmd.exe -ArgumentList '/c','cd /d C:\SillyTavern && node server.js > C:\SillyTavern\st_run.log 2>&1' -WindowStyle Hidden
# 之后每 2 秒探一次，200 即就绪（一般 12–16 秒）
Invoke-RestMethod 'http://127.0.0.1:8000/api/emoji-test/queue'
```

---

## 三、插件有哪些功能，各自落在哪

| 功能 | 怎么触发 | 磁盘上的产物 |
|---|---|---|
| 右侧立绘列表 | 打开聊天自动渲染 | 读角色目录里的表情/立绘文件 |
| **收藏即定妆** | 在面板上点收藏 | 图另存为 `定妆照\{角色}_定妆照.png`，旧图进 `_旧版`，`人物外貌.md` 路径同步改 |
| **新聊天定妆** | 面板按钮「新聊天定妆」 | 从世界书 `order=135` 条目截「世界设定 + 角色矩阵」写成 `角色档案_定妆源.md` |
| **正文插图入队** | 插件扫正文后自动写任务 | `image-queue\job-*.json`，`kind: "inline"` |
| **正文插图回贴** | 出图后写结果，插件读结果贴图 | `image-queue\inline-results\{jobId}.json` |
| 竖幅剧照入队 | 同上，旧通道 | `job-*.json`，`kind` 非 inline |

后端路由（都以 `/api/emoji-test` 开头）：`/queue`、`/enqueue`、`/trash`、`/preset`、`/open-folder`、`/cast-ref-promote`、`/cast-sources`、`/build-cast`、`/enqueue-inline`、`/inline-results`、`/inline-trash`。

**活儿是 AI 干的，插件只负责入队和回贴。** 所以任何 AI 只要会读 `job-*.json`、会出图、会写 `inline-results`，就能接管。

---

## 四、目录地图

全局（所有聊天共用）：

```
image-queue\
├─ 00-流程总览.md          ← 每轮先读
├─ AI-交接说明.md          ← 就是你手上这份
├─ PROMPT-定妆照.md        ← 定妆照画法（含视觉年龄表、女性条款，不要改）
├─ PROMPT-定妆照返修.md    ← 定妆照不像时怎么救
├─ PROMPT-新聊天定妆.md    ← 新聊天批量定妆流程
├─ PROMPT-插图.md          ← 横幅插图全套
├─ PROMPT-剧照.md          ← 竖幅剧照画法
├─ 人物外貌模板.md         ← 新聊天建档的字段骨架
├─ CHAIN-QUERY.md          ← 定时任务每轮的取任务顺序
├─ crop-portrait.template.ps1  ← 单张裁像脚本模板
├─ job-*.json / *.processing   ← 待处理任务
├─ inline-results\         ← 插图结果元信息
├─ _stale\                 ← 归档的死任务
├─ _sanitized-originals\   ← 净化前备份
└─ errors.log
```

每个聊天自己的目录（**这四样只属于这个聊天，不跨聊天用**）：

```
characters\{角色卡}\{聊天文件夹}\
├─ 人物外貌.md             ← 本聊天唯一的外貌基准
├─ 角色档案_定妆源.md       ← 从世界书截出的设定源
├─ 定妆照\
│   ├─ {角色}_定妆照.png
│   ├─ {组别}拼版_2x3.png
│   ├─ _crops\{角色}.png   ← 拼版拆出的单人图
│   ├─ _旧版\              ← 历史版本
│   └─ crop-portrait.ps1   ← 从模板复制一份过来
├─ 插图_{msg}_{swipe}_{序号}.png
└─ _旧插图\
```

---

## 五、队列机制

`job-*.json` 主要字段：

```json
{
  "id": "job-1797000000000-abc123",
  "kind": "inline",
  "folder": "宿命织机1/2026-12-09@22h30m13s550ms",
  "messageId": 96,
  "swipeId": 0,
  "act": 3, "scene": 1,
  "aspect": "16:9",
  "content": "……整段正文（已剥掉 <thinking>、<YYY>、HTML）……",
  "infoBlock": "……场景块：地点、时间、在场人物、每人长相与穿着……",
  "references": [{ "name": "夏雪", "folder": "……", "fileName": "夏雪_定妆照.png" }]
}
```

规则：

- 处理前把 `job-xxx.json` 改名 `job-xxx.processing`，防重复处理
- 成功后删掉 `.processing`；失败保留，往 `errors.log` 记一行，本轮不重试
- 结果写 `inline-results\{jobId}.json`，字段：`id / folder / chatId / messageId / swipeId / fileName / anchor / placement / caption / aspect / kind / createdAt`
- 同一 `messageId + swipeId` 已有结果文件就该跳过
- 一轮最多 6 个任务

**怎么确认插件真的读到了**：`GET /api/emoji-test/inline-results?folder=宿命织机1/2026-12-09@22h30m13s550ms`，返回里每条要有 `"missing": false`。

---

## 六、插图怎么贴对位置

结果文件里的 `anchor` 和 `placement` 决定图贴在哪一段：

- `anchor`：从 `content` 里**逐字复制**一句连续原文，10–20 字，不含 markdown 符号，不取对话引号里的内容
- `placement`：该句所在段落的序号，从 1 开始，**按空行分段**

插件匹配：段落序号 + anchor 前 14 字（去空白与符号）双条件，都不中才退到只看段号。

数段落别靠眼睛，用脚本：

```powershell
$j = Get-Content 'job-xxx.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$paras = $j.content -split "(\r?\n){2,}" | Where-Object { $_.Trim() -ne '' }
for ($i=0; $i -lt $paras.Count; $i++) { if ($paras[$i].Contains('你的anchor')) { "placement=$($i+1)" } }
```

---

## 七、三条产线怎么跑

**先记住角色档案从哪来（三级）：**

1. **世界书角色矩阵**：`worlds\{世界书}.json` 里 `order=135` 条目，含「第二部分 世界设定 + 第三部分 角色矩阵」，列出全部角色的姓名、年龄、性别、身份、外貌。若该聊天已有 `角色档案_定妆源.md`（世界书截出的副本），直接读这份更快。
2. **该楼正文后的 `<YYY>` 剧本提要**：里面常有「本幕新引入的配角 NPC 档案」，格式是 `姓名；年龄性别；身份；外貌；性格`。新登场的配角往往只有这一处记着，信息粗，要自己拆成字段。
3. **两处都没有**：纯原创角色，**可以自由生成**；但要按当楼正文 + `PROMPT-定妆照.md` 条款把字段写全、存进 `人物外貌.md`，别让同一个人每张图换一次脸。

档案里出现「待补」的，**当场补实不留占位**：取上面两处原文 + 当楼已写明的具体描写（旗袍颜色、盘什么髻只作「常驻着装倾向」参考，不写死成永久设定），女性再套视觉年龄表落成具体岁数。

### A. 新聊天批量定妆

读 `PROMPT-新聊天定妆.md`。摘要：

1. 定位真实聊天文件夹——读 `data\default-user\chats\{角色}\*.jsonl`，取最新写入的聊天名。**绝不按当前时间戳新建目录**
2. 读 `角色档案_定妆源.md`，拿角色清单
3. 逐个判有没有出处（原剧/原著/现实原型）。有 → 联网查公开造型，只取可文字描述的特征；无 → 直接按设定出图
4. 单人竖幅 `1536×2048`，浅暖灰棚拍，七分身或半身；配角可拼版 `2048×1152`
5. 存 `定妆照\`，拼版用 `crop-atlas.ps1` 拆单人进 `_crops\`
6. 写 `人物外貌.md`，`castRefs` 登记主要角色

### B. 正文横幅插图

读 `PROMPT-插图.md`。摘要：

1. 按 `kind: "inline"` 取任务
2. **安全改写**：暴力、血腥、情色一律改成中性或积极画面；改不出来就 `skipped`
3. 在场人物取 3–4 人同框，最多 5 人，必须有一个共同动作把画面连起来，每人的视线都要有落点
4. 查 `人物外貌.md` → 查本聊天 `定妆照\` → 有图就带参考图（最多 5 张）
5. `1600×900`，`image_edit`（有参考）/ `image_gen`（无参考）
6. 存 `插图_{msg}_{swipe}_{序号}.png`，写 `inline-results`，删 `.processing`

### C. 竖幅剧照

读 `PROMPT-剧照.md` 和 `CHAIN-QUERY.md`。竖幅 `1540×2860`，存 `{角色}_第{act}幕_{scene}场_{序号}.png`，出图后必须目视查一遍五官、手脚、穿模。

### D. 没定妆照的角色 —— 兜底

不要跳过、不要把人从画面里删掉：

1. 先照常出这一楼的图，但这个人的文字描述写全（脸型、五官、肤色、头发四件套、体型、视觉年龄）
2. 出图后从图上裁一张当临时定妆照：

```powershell
& '...\定妆照\crop-portrait.ps1' -Source '插图_98_0_1.png' -Name '周扬' -X 1270 -Y 5 -W 560 -H 780
```

脚本会自动备份旧图、存 `{角色}_定妆照.png`、写 `_crops` 副本、改 `人物外貌.md` 里的路径；档案里没有这个角色就追加一条条目。

3. **紧接着必须把字段填满，不许留"待补"。** 来源依次：本楼 `infoBlock` → 聊天 `.jsonl` 里该角色首次出场那一楼（新配角常在幕首提要的「本计划新生成配角档案」里有整行设定：年龄、职业、脸型眼型、身高、着装、气质）→ 世界书 `order=135` 角色矩阵 → 都没有才按画面反推。留空等于没建档，下次出图发型和年龄会重新飘。

4. **裁不干净就改单人出图**：目标被别人压住、背后挡着别人的背影、脑袋贴画面边缘——这几种硬裁必然带别人或切额头，直接出 `1536×2048` 单人竖幅，并填实档案字段。裁像只是省一次出图，不是目的。

### E. 定妆照不像

读 `PROMPT-定妆照返修.md`：联网搜原型公开造型 → 只取可文字描述的特征（头发四件套、脸型、眼型、服装款式配色、年代感、体态、气质）→ 脸按档案文字重建 → 重出 → 旧图进 `_旧版`。

真人演员剧照当参考图容易被平台审核拦，**优先纯文生图，或用自己的旧图做参考**。

---

## 八、六条铁律

1. **定妆照只存本聊天、只读本聊天**。`castRefs` 或 `job.references` 指向别的聊天文件夹的，一律丢掉，改到本地按角色名找。跨聊天借用会让同一个人长出两张脸。
2. **发型逐字抄档**。长度、刘海、发尾、发色、发质五件齐全，来源必须是当前 `人物外貌.md`。写过时的描述，参考图带了也没用——模型听文字的。
3. **年龄写具体数字**。只写"母亲""高三学生"，模型自己加龄：33 岁画成五十多，18 岁画成二十六七。
4. **有档必带满**。同框几个人有定妆照就带几张（上限 5 张），顺序与 prompt 里"参考图 1/2/3"一致，逐张声明是谁、在哪个位置。有档没带 = 那张脸是随机的。
5. **覆盖换序号**。插件遇到同名文件会跳过不刷新，浏览器还缓存旧图。改图写成更大的序号（`_1`→`_2`），旧图进 `_旧插图\`，同步改 `inline-results` 的 `fileName`。
6. **一张图最多重出一次**。只有这五类必须重出：认不出是谁、发型与档不符、人物结构坏（多手断肢脸扭曲）、原文关键动作缺失、触碰安全禁出项。背景杂物、光影方向、次要人物衣着、构图留白，不修。

---

## 九、每轮执行清单

- [ ] 读 `00-流程总览.md`，确认这轮走哪条链
- [ ] 定位当前聊天文件夹（核对 `chats\*.jsonl`，不造目录）
- [ ] 列 `job-*.json`，按 `kind` 分拨
- [ ] 读对应 PROMPT 全文，不凭记忆
- [ ] 查 `人物外貌.md`，抄发型与年龄
- [ ] 查本聊天 `定妆照\`，有档带参考图，没档走兜底
- [ ] 出图（每张最多重出一次）
- [ ] 存图 + 写 `inline-results` + 删 `job` 文件
- [ ] `Test-Path` 逐项确认
- [ ] 打开成品目视复查：脸、年龄、发型、手、构图重心
- [ ] 交付：卡片展示 + 说明哪些锁了脸、哪些新补了档

---

## 十、常见故障

| 现象 | 原因 | 处理 |
|---|---|---|
| 页面还是旧图 | 同名文件被插件跳过 + 浏览器缓存 | 换更大序号，改 `inline-results` 的 `fileName` |
| 图贴错楼 | anchor 不连续原文，或段号数错 | 用脚本数段，anchor 从正文逐字复制 |
| 人物是陌生人 | 有档没带参考图 | 补齐 `image_reference_url_list`，prompt 里逐张点名 |
| 人物偏老/偏小 | 没写具体视觉年龄 | 落成数字写进 prompt |
| 风格与定妆照完全不同 | 完全没带参考图，纯文生图 | 至少带 1 张 |
| 队列里一堆 `.processing` | 历史任务卡死 | 移进 `_stale\`，不要留着 |
| 结果里有 `missing: true` | 图文件名与 `fileName` 不一致 | 核对实际文件名 |
| 真人剧照参考被审核拦 | 平台限制 | 改纯文字，或用自己旧图当参考 |

---

## 十一、别做的事

- 别按时间戳新建聊天文件夹——酒馆里没有的聊天就是不存在的
- 别改聊天的 `.jsonl`，别往正文里写 `![](...)`，插图只由插件在显示层贴
- 别动 `PROMPT-定妆照.md` 里的视觉年龄表和女性条款（作者手写的创作规范）
- 别跨聊天借用定妆照
- 别为了一张横幅反复重出、把预算烧在百分之五的完成度上
- 别把 `castRefs` 里指向别的聊天文件夹的条目当成有效来源
- 别在没读 PROMPT 全文的情况下凭记忆出图

---

## 十二、一句话总结

定妆照是本聊天的人物身份证，存在本聊天文件夹里；出图前查档、抄发型、写死年龄、带满参考图；没档就从图上补，补不出来就单人出一张；一张图最多修一次；图存本聊天目录，位置写进 `inline-results`，插件自己会贴。
