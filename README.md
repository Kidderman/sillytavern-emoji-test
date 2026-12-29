# SillyTavern 立绘显示器 2.0（emoji-test）· 可移植版

把本地改好的「立绘显示器 2.0」插件从一台电脑搬到另一台用。仓库结构和酒馆目录一一对应，克隆下来跑一个脚本就能覆盖安装。

当前版本：**2.5.8**

---

## 装到酒馆里

```powershell
git clone https://github.com/<你的用户名>/sillytavern-emoji-test.git
cd sillytavern-emoji-test

# 先预演，看会覆盖哪些文件
powershell -ExecutionPolicy Bypass -File .\一键更新.ps1 -DryRun

# 确认后执行（酒馆不在 C 盘就加 -Root "D:\SillyTavern"）
powershell -ExecutionPolicy Bypass -File .\一键更新.ps1 -Restart
```

脚本会先把旧文件备份到 `{酒馆目录}\backups\plugin-update-{时间戳}\`，再覆盖，然后 `node --check` 校验语法，最后按需重启酒馆并等接口就绪。

装完三件事：重启酒馆（后端路由才生效）、浏览器 `Ctrl+F5`、访问 `/api/emoji-test/queue` 确认 200。

## 以后更新

**在改插件的那台机器上**（源头机）：

```powershell
# 把酒馆里的改动同步进本仓库（复制 16 个文件）
powershell -ExecutionPolicy Bypass -File .\sync-from-tavern.ps1 -Tavern "C:\SillyTavern" -Commit

# 推到 GitHub
git push
```

**在用插件的那台机器上**（公司电脑）：

```powershell
git pull
powershell -ExecutionPolicy Bypass -File .\一键更新.ps1 -Restart
```

`sync-from-tavern.ps1` 只复制白名单里的 16 个文件：插件三件套、后端路由、以及 image-queue 下的规范与工具脚本。聊天记录、`settings.json`、队列与出图结果一律不进仓库。

## 这个版本有什么

- **正文横幅插图**：插件扫正文自动入队，出图后按「段落序 + 锚点前 14 字」贴回该楼正文中间，只改显示层，不动聊天记录
- **收藏即定妆**：面板点收藏，自动另存为 `定妆照\{角色}_定妆照.png`，旧图进 `_旧版`，`人物外貌.md` 路径同步改
- **新聊天定妆**：从世界书 `order=135` 条目截「世界设定 + 角色矩阵」，写成 `角色档案_定妆源.md`
- **队列分组省图**：同角色同场景归组，组内第 3 张起复用
- **删楼同步**：删除楼层时已生成图片保留，未生成的队列任务自动取消，剩余楼层编号自动对齐
- **队列只保留当前对话**：队列里混入多个对话任务时，自动删除旧对话任务，仅保留新对话任务

## 目录

```
public/scripts/extensions/third-party/emoji-test/   插件前端（index.js / style.css / manifest.json）
src/endpoints/emoji-test.js                          后端路由
data/default-user/image-queue/                        生图规范（PROMPT-*.md）与工具脚本
一键更新.ps1                                          覆盖安装 + 备份 + 校验 + 重启
更新说明.md                                           详细的安装、校验、回滚步骤
```

## 不含什么

- 不含 `settings.json` 里的 `castRefs` / `preset`（全局配置，每台机器各自建）
- 不含 `characters\` 下的聊天与定妆照（属于各自的故事进度）
- 不含队列任务与出图结果
- 不含任何聊天内容、密钥、账号信息

## 许可

插件基于 SillyTavern 第三方扩展机制，仅个人使用。
