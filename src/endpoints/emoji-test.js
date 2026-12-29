import express from 'express';
import path from 'node:path';
import fs from 'node:fs/promises';
import { exec } from 'node:child_process';

const router = express.Router();

// 打开角色文件夹
router.post('/open-folder', async (req, res) => {
    try {
        const { name } = req.query;

        if (!name) {
            return res.status(400).json({ success: false, message: '缺少角色名称参数' });
        }

        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        if (name.includes('..')) {
            return res.status(400).json({ success: false, message: '名称不合法' });
        }

        const characterFolder = path.join(userDirs.characters, name);

        // 聊天的子文件夹可能还不存在（第一次使用时），先创建再打开
        await fs.mkdir(characterFolder, { recursive: true });

        let command;
        if (process.platform === 'win32') {
            command = `start "" "${characterFolder}"`;
        } else if (process.platform === 'darwin') {
            command = `open "${characterFolder}"`;
        } else {
            command = `xdg-open "${characterFolder}"`;
        }

        exec(command, (error) => {
            if (error) {
                console.error('EmojiTest API: Failed to open folder:', error);
                return res.status(500).json({ success: false, message: '无法打开文件夹' });
            }
            res.json({ success: true, message: '文件夹已打开', path: characterFolder });
        });
    } catch (error) {
        console.error('EmojiTest API: Error:', error);
        res.status(500).json({ success: false, message: '服务器内部错误' });
    }
});

// 收藏即定妆：把被收藏的那张图另存一份，替换该角色在当前聊天下的定妆照文件
router.post('/cast-ref-promote', async (req, res) => {
    try {
        const { folder, fileName, character } = req.body || {};

        if (!folder || !fileName || !character) {
            return res.status(400).json({ success: false, message: '缺少 folder / fileName / character' });
        }

        const folderText = String(folder);
        if (folderText.split(/[\\/]+/).some(segment => segment === '..')) {
            return res.status(400).json({ success: false, message: '路径不合法' });
        }
        if (String(fileName).split(/[\\/]+/).some(segment => segment === '..')) {
            return res.status(400).json({ success: false, message: '文件名不合法' });
        }
        if (/[\\/:*?"<>|]/.test(String(character)) || String(character).includes('..')) {
            return res.status(400).json({ success: false, message: '角色名不合法' });
        }

        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        const charactersRoot = path.resolve(userDirs.characters);
        const sourcePath = path.resolve(path.join(charactersRoot, folderText, String(fileName)));

        if (!sourcePath.startsWith(charactersRoot + path.sep)) {
            return res.status(400).json({ success: false, message: '路径越界' });
        }

        const ext = path.extname(sourcePath).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
            return res.status(400).json({ success: false, message: '只支持 png / jpg / jpeg / webp' });
        }

        await fs.access(sourcePath);

        const portraitDir = path.join(charactersRoot, folderText, '定妆照');
        const backupDir = path.join(portraitDir, '_旧版');
        await fs.mkdir(backupDir, { recursive: true });

        const stamp = (() => {
            const d = new Date();
            const p = n => String(n).padStart(2, '0');
            return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
        })();

        const characterName = String(character).trim();
        const targetPath = path.join(portraitDir, `${characterName}_定妆照${ext}`);

        let backedUp = null;
        try {
            await fs.access(targetPath);
            backedUp = path.join(backupDir, `${characterName}_定妆照_${stamp}${ext}`);
            await fs.copyFile(targetPath, backedUp);
        } catch {
            // 没有旧定妆照就不用备份
        }

        await fs.copyFile(sourcePath, targetPath);

        const relativeTarget = path.relative(charactersRoot, targetPath);

        // 顺手把人物外貌档里这个角色的「定妆照」路径改到新文件，避免图文对不上
        let profileSynced = false;
        try {
            const profilePath = path.join(charactersRoot, folderText, '人物外貌.md');
            const text = await fs.readFile(profilePath, 'utf-8');
            const lines = text.split(/\r?\n/);
            const headingIndex = lines.findIndex(line => /^###\s+/.test(line) && line.includes(characterName));

            if (headingIndex !== -1) {
                let portraitIndex = -1;
                for (let i = headingIndex + 1; i < lines.length; i++) {
                    if (/^###\s+/.test(lines[i])) {
                        break;
                    }
                    if (/^- 定妆照：/.test(lines[i])) {
                        portraitIndex = i;
                        break;
                    }
                }
                if (portraitIndex !== -1) {
                    const nextLine = `- 定妆照：\`${relativeTarget.replace(/\\/g, '/')}\``;
                    if (lines[portraitIndex] !== nextLine) {
                        await fs.copyFile(profilePath, path.join(backupDir, `人物外貌_${stamp}.md`));
                        lines[portraitIndex] = nextLine;
                        await fs.writeFile(profilePath, lines.join('\n'), 'utf-8');
                    }
                    profileSynced = true;
                }
            }
        } catch (error) {
            console.warn('EmojiTest API: 人物外貌档同步失败', error?.message);
        }

        return res.json({
            success: true,
            path: relativeTarget,
            replaced: Boolean(backedUp),
            backup: backedUp ? path.relative(charactersRoot, backedUp) : '',
            profileSynced,
        });
    } catch (error) {
        console.error('EmojiTest API: 定妆照替换失败:', error);
        return res.status(500).json({ success: false, message: error?.code === 'ENOENT' ? '找不到被收藏的图片' : '定妆照替换失败' });
    }
});

// 新聊天定妆：从世界书 order=135 的剧本条目里截「第二部分 世界设定 + 第三部分 角色矩阵」
const CAST_SOURCE_ORDER = 135;

function sliceWorldSections(content) {
    const text = String(content || '');
    const startIndex = text.search(/第二部分\s*[:：]/);
    if (startIndex === -1) {
        return null;
    }
    const endMatch = text.slice(startIndex + 1).search(/第四部分\s*[:：]/);
    const endIndex = endMatch === -1 ? text.length : startIndex + 1 + endMatch;
    return text.slice(startIndex, endIndex).trim();
}

function parseCastNames(section) {
    const cast = [];
    for (const line of String(section || '').split(/\r?\n/)) {
        const nameMatch = line.match(/姓名\s*[:：]\s*([^；;\n]+)/);
        if (!nameMatch) {
            continue;
        }
        const name = nameMatch[1].trim();
        if (!name) {
            continue;
        }
        const ageMatch = line.match(/年龄\s*[:：]\s*([0-9]{1,3}\s*岁?)/);
        const genderMatch = line.match(/性别\s*[:：]\s*([男女])/);
        cast.push({
            name,
            age: ageMatch ? ageMatch[1].trim() : '',
            gender: genderMatch ? genderMatch[1] : '',
        });
    }
    return cast;
}

// 列出可选剧本条目（order=135 且含第二部分/角色矩阵）
router.get('/cast-sources', async (req, res) => {
    try {
        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        const worldDir = path.join(path.dirname(userDirs.characters), 'worlds');
        const requested = req.query.world ? String(req.query.world).trim() : '';

        let fileNames = [];
        if (requested) {
            if (requested.includes('..') || /[\\/]/.test(requested)) {
                return res.status(400).json({ success: false, message: '世界书名不合法' });
            }
            fileNames = [requested.toLowerCase().endsWith('.json') ? requested : `${requested}.json`];
        } else {
            fileNames = (await fs.readdir(worldDir)).filter(name => name.toLowerCase().endsWith('.json'));
        }

        const sources = [];
        for (const fileName of fileNames) {
            try {
                const raw = await fs.readFile(path.join(worldDir, fileName), 'utf-8');
                const data = JSON.parse(raw);
                const entries = data?.entries || {};
                const list = Array.isArray(entries) ? entries : Object.values(entries);
                for (const entry of list) {
                    if (!entry || Number(entry.order) !== CAST_SOURCE_ORDER) {
                        continue;
                    }
                    const section = sliceWorldSections(entry.content);
                    if (!section) {
                        continue;
                    }
                    const cast = parseCastNames(section);
                    sources.push({
                        world: fileName.replace(/\.json$/i, ''),
                        uid: entry.uid,
                        comment: entry.comment || '',
                        castCount: cast.length,
                        cast,
                    });
                }
            } catch {
                // 单个世界书损坏不影响其他
            }
        }

        sources.sort((a, b) => b.castCount - a.castCount);
        return res.json({ success: true, sources });
    } catch (error) {
        console.error('EmojiTest API: 读取世界书失败', error);
        return res.status(500).json({ success: false, message: '读取世界书失败' });
    }
});

// 把选中的剧本条目截成角色档案源，写进当前聊天文件夹
router.post('/build-cast', async (req, res) => {
    try {
        const { folder, world, uid } = req.body || {};

        if (!folder || !world) {
            return res.status(400).json({ success: false, message: '缺少 folder / world' });
        }
        if (String(folder).split(/[\\/]+/).some(segment => segment === '..')) {
            return res.status(400).json({ success: false, message: '路径不合法' });
        }
        if (String(world).includes('..') || /[\\/]/.test(String(world))) {
            return res.status(400).json({ success: false, message: '世界书名不合法' });
        }

        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        const charactersRoot = path.resolve(userDirs.characters);
        const worldDir = path.join(path.dirname(charactersRoot), 'worlds');
        const worldFile = String(world).toLowerCase().endsWith('.json') ? String(world) : `${world}.json`;

        const raw = await fs.readFile(path.join(worldDir, worldFile), 'utf-8');
        const data = JSON.parse(raw);
        const entries = data?.entries || {};
        const list = Array.isArray(entries) ? entries : Object.values(entries);

        const entry = list.find(item => String(item?.uid) === String(uid) && Number(item.order) === CAST_SOURCE_ORDER)
            || list.find(item => String(item?.uid) === String(uid));

        if (!entry) {
            return res.status(404).json({ success: false, message: '没找到这个条目' });
        }

        const section = sliceWorldSections(entry.content);
        if (!section) {
            return res.status(400).json({ success: false, message: '这个条目里没有「第二部分：世界设定」' });
        }

        const cast = parseCastNames(section);
        const chatDir = path.join(charactersRoot, String(folder));
        const portraitDir = path.join(chatDir, '定妆照');
        const backupDir = path.join(portraitDir, '_旧版');
        await fs.mkdir(backupDir, { recursive: true });

        const stamp = (() => {
            const d = new Date();
            const p = n => String(n).padStart(2, '0');
            return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
        })();

        const targetPath = path.join(chatDir, '角色档案_定妆源.md');
        try {
            await fs.access(targetPath);
            await fs.copyFile(targetPath, path.join(backupDir, `角色档案_定妆源_${stamp}.md`));
        } catch {
            // 首次生成无需备份
        }

        const tableRows = cast.length
            ? cast.map((item, index) => `| ${index + 1} | ${item.name} | ${item.age || '—'} | ${item.gender || '—'} |`).join('\n')
            : '| — | 未解析到角色，请看下方原文 | — | — |';

        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        const nowText = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

        const document = `# 角色档案源 · ${entry.comment || '未命名剧本'}

> 来源：世界书 \`${worldFile.replace(/\.json$/i, '')}\` ／ 条目 \`order=${CAST_SOURCE_ORDER}\` ／ uid=${entry.uid}
> 截取范围：第二部分 世界设定 ＋ 第三部分 角色矩阵
> 生成时间：${nowText}（由「立绘显示器2.0 · 新聊天定妆」按钮写入）

**生图口径（硬约束）**

- 只取角色矩阵里的：姓名、年龄、性别、身份（用于判断年龄层与身份着装）、外貌中可见的部分（身高／体型／脸型／五官／肤色／头发长度颜色发质／常驻着装）
- 身体隐私、性征、生理描写一律**不进提示词、不进画面**
- 会变的项目（当楼发型扎法、妆容、穿着）以当楼正文为准，本档只锁稳定项
- 女性配角按 \`PROMPT-定妆照.md\` 的视觉年龄表与「肤色白皙通透、无皱纹、五官精致好看」固定句处理；男性不套用年轻化
- 角色有影视/小说原型时，先按 \`PROMPT-定妆照返修.md\` 检索原作者形象，只取可文字描述的特征，脸按本档重建

---

## 一、角色清单（共 ${cast.length} 人）

| # | 姓名 | 年龄 | 性别 |
|---|---|---|---|
${tableRows}

---

## 二、原文（第二部分 世界设定 ＋ 第三部分 角色矩阵）

${section}
`;

        await fs.writeFile(targetPath, document, 'utf-8');

        return res.json({
            success: true,
            path: path.relative(charactersRoot, targetPath),
            comment: entry.comment || '',
            castCount: cast.length,
            cast,
        });
    } catch (error) {
        console.error('EmojiTest API: 生成角色档案源失败', error);
        return res.status(500).json({ success: false, message: error?.code === 'ENOENT' ? '找不到世界书文件' : '生成角色档案源失败' });
    }
});

// 写入一条「生成剧照」的任务，交给定时任务处理
router.post('/enqueue', async (req, res) => {
    try {
        const { folder, chatId, messageId, character, act, scene, infoBlock, reference, force } = req.body || {};

        if (!folder || !infoBlock) {
            return res.status(400).json({ success: false, message: '缺少必要参数' });
        }

        if (String(folder).includes('..')) {
            return res.status(400).json({ success: false, message: '路径不合法' });
        }

        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        const queueDir = path.join(path.dirname(userDirs.characters), 'image-queue');
        await fs.mkdir(queueDir, { recursive: true });

        // 队列里只保留当前（新）对话的任务，其他对话的旧任务直接清掉
        const purgedOtherChats = await purgeOtherChatJobs(queueDir, folder);

        // 去重：同一聊天文件夹里，同一幕同一场已经在排队，就不再重复入队
        const sameScene = act !== null && act !== undefined && scene !== null && scene !== undefined;
        if (sameScene) {
            try {
                const entries = await fs.readdir(queueDir, { withFileTypes: true });
                for (const entry of entries) {
                    if (!entry.isFile() || !/^job-.*\.json$/i.test(entry.name)) {
                        continue;
                    }
                    try {
                        const raw = await fs.readFile(path.join(queueDir, entry.name), 'utf-8');
                        const queued = JSON.parse(raw);
                        if (queued
                            && queued.folder === folder
                            && Number(queued.act) === Number(act)
                            && Number(queued.scene) === Number(scene)) {
                            return res.json({ success: true, deduped: true, id: queued.id || entry.name, purgedOtherChats: purgedOtherChats.removed });
                        }
                    } catch {
                        // 单个任务文件损坏不影响入队
                    }
                }
            } catch (error) {
                console.warn('EmojiTest API: 队列去重检查失败，继续入队', error?.message);
            }
        }

        const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const job = {
            id,
            folder,
            chatId: chatId || '',
            messageId: messageId ?? null,
            character: character || '',
            act: act ?? null,
            scene: scene ?? null,
            infoBlock,
            force: force === true,
            reference: reference && reference.fileName
                ? {
                    fileName: String(reference.fileName),
                    folder: String(reference.folder || folder),
                    path: String(reference.path || ''),
                }
                : null,
            createdAt: new Date().toISOString(),
            status: 'pending',
        };

        await fs.writeFile(path.join(queueDir, `${id}.json`), JSON.stringify(job, null, 2), 'utf-8');

        return res.json({ success: true, id, purgedOtherChats: purgedOtherChats.removed });
    } catch (error) {
        console.error('EmojiTest API: 写入任务失败:', error);
        return res.status(500).json({ success: false, message: '写入任务失败' });
    }
});

// 楼层被删除：取消被删楼层的待生成任务（含 .processing），把幸存楼层的 messageId 与正文插图元信息改到新楼号；已生成的图片文件一律不动
router.post('/message-deleted', async (req, res) => {
    try {
        const { folder, messageIdMap } = req.body || {};

        if (!folder || !Array.isArray(messageIdMap)) {
            return res.status(400).json({ success: false, message: '缺少必要参数' });
        }
        if (String(folder).includes('..')) {
            return res.status(400).json({ success: false, message: '路径不合法' });
        }

        const queueDir = resolveQueueDir(req);
        const mapNewId = (oldId) => {
            if (!Number.isInteger(oldId) || oldId < 0 || oldId >= messageIdMap.length) {
                return undefined;
            }
            const raw = messageIdMap[oldId];
            if (raw === null || raw === undefined) {
                return null;
            }
            const id = Number(raw);
            return Number.isInteger(id) && id >= 0 ? id : null;
        };

        let cancelledJobs = 0;
        let remappedJobs = 0;

        let entries = [];
        try {
            entries = await fs.readdir(queueDir, { withFileTypes: true });
        } catch {
            entries = [];
        }

        for (const entry of entries) {
            if (!entry.isFile() || !/^job-.*\.(json|processing)$/i.test(entry.name)) {
                continue;
            }
            const filePath = path.join(queueDir, entry.name);
            let job;
            try {
                job = JSON.parse(await fs.readFile(filePath, 'utf-8'));
            } catch {
                continue;
            }
            if (!job || job.folder !== folder || job.messageId === null || job.messageId === undefined) {
                continue;
            }
            const oldId = Number(job.messageId);
            const newId = mapNewId(oldId);
            if (newId === undefined) {
                continue;
            }
            if (newId === null) {
                try {
                    await fs.unlink(filePath);
                    cancelledJobs++;
                } catch (error) {
                    console.warn('EmojiTest API: 取消被删楼层的队列任务失败', entry.name, error?.message);
                }
                continue;
            }
            if (newId !== oldId) {
                job.messageId = newId;
                await fs.writeFile(filePath, JSON.stringify(job, null, 2), 'utf-8');
                remappedJobs++;
            }
        }

        let removedResults = 0;
        let remappedResults = 0;
        const resultsDir = path.join(queueDir, 'inline-results');
        let resultEntries = [];
        try {
            resultEntries = await fs.readdir(resultsDir, { withFileTypes: true });
        } catch {
            resultEntries = [];
        }

        for (const entry of resultEntries) {
            if (!entry.isFile() || !/\.json$/i.test(entry.name)) {
                continue;
            }
            const filePath = path.join(resultsDir, entry.name);
            let meta;
            try {
                meta = JSON.parse(await fs.readFile(filePath, 'utf-8'));
            } catch {
                continue;
            }
            if (!meta || meta.folder !== folder || meta.messageId === null || meta.messageId === undefined) {
                continue;
            }
            const oldId = Number(meta.messageId);
            const newId = mapNewId(oldId);
            if (newId === undefined) {
                continue;
            }
            if (newId === null) {
                // 已生成的图片保留原样；只移除这条插图与楼层的对应登记，避免以后串到新楼层
                try {
                    await fs.unlink(filePath);
                    removedResults++;
                } catch (error) {
                    console.warn('EmojiTest API: 移除被删楼层的插图登记失败', entry.name, error?.message);
                }
                continue;
            }
            if (newId !== oldId) {
                meta.messageId = newId;
                await fs.writeFile(filePath, JSON.stringify(meta, null, 2), 'utf-8');
                remappedResults++;
            }
        }

        console.log(`EmojiTest API: 楼层删除同步完成 (${folder}): 取消队列 ${cancelledJobs}，改号队列 ${remappedJobs}，移除插图登记 ${removedResults}，改号插图 ${remappedResults}`);

        return res.json({
            success: true,
            cancelledJobs,
            remappedJobs,
            removedResults,
            remappedResults,
        });
    } catch (error) {
        console.error('EmojiTest API: 楼层删除同步失败:', error);
        return res.status(500).json({ success: false, message: '楼层删除同步失败' });
    }
});

// 查询队列中还没生成的任务（按聊天文件夹过滤），供前端显示"排队中"状态与去重
router.get('/queue', async (req, res) => {
    try {
        const { folder } = req.query;

        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        const queueDir = path.join(path.dirname(userDirs.characters), 'image-queue');

        // 每次查队列顺便检查：若混了两个对话的任务，按最新任务保留新对话，删掉旧对话的
        await purgeOtherChatJobs(queueDir);

        let entries = [];
        try {
            entries = await fs.readdir(queueDir, { withFileTypes: true });
        } catch {
            return res.json({ success: true, jobs: [] });
        }

        const jobs = [];
        for (const entry of entries) {
            if (!entry.isFile() || !/^job-.*\.json$/i.test(entry.name)) {
                continue;
            }
            try {
                const raw = await fs.readFile(path.join(queueDir, entry.name), 'utf-8');
                const job = JSON.parse(raw);
                if (!job) {
                    continue;
                }
                if (folder && job.folder !== folder) {
                    continue;
                }
                jobs.push({
                    id: job.id || entry.name,
                    kind: job.kind || 'scene',
                    folder: job.folder || '',
                    messageId: job.messageId ?? null,
                    swipeId: Number(job.swipeId || 0),
                    act: job.act ?? null,
                    scene: job.scene ?? null,
                    createdAt: job.createdAt || '',
                });
            } catch {
                continue;
            }
        }

        return res.json({ success: true, jobs });
    } catch (error) {
        console.error('EmojiTest API: 读取队列失败:', error);
        return res.status(500).json({ success: false, message: '读取队列失败' });
    }
});

// 把一张图移到该聊天文件夹下的 _trash 子目录（不直接删除，便于找回）
router.post('/trash', async (req, res) => {
    try {
        const { name, spriteName } = req.body || {};

        if (!name || !spriteName) {
            return res.status(400).json({ success: false, message: '缺少必要参数' });
        }

        if (String(name).includes('..') || String(spriteName).includes('..')) {
            return res.status(400).json({ success: false, message: '路径不合法' });
        }

        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        const characterFolder = path.join(userDirs.characters, name);
        const trashDir = path.join(characterFolder, '_trash');

        let entries = [];
        try {
            entries = await fs.readdir(characterFolder, { withFileTypes: true });
        } catch {
            return res.status(404).json({ success: false, message: '文件夹不存在' });
        }

        const target = entries.find(entry => entry.isFile()
            && path.basename(entry.name, path.extname(entry.name)) === spriteName);

        if (!target) {
            return res.status(404).json({ success: false, message: '图片不存在' });
        }

        await fs.mkdir(trashDir, { recursive: true });

        const ext = path.extname(target.name);
        const dest = path.join(trashDir, `${spriteName}_${Date.now()}${ext}`);

        await fs.rename(path.join(characterFolder, target.name), dest);

        return res.json({ success: true, path: dest });
    } catch (error) {
        console.error('EmojiTest API: 移入回收目录失败:', error);
        return res.status(500).json({ success: false, message: '移入回收目录失败' });
    }
});

// 读取预设文件
router.get('/preset', async (req, res) => {
    try {
        const { name } = req.query;

        if (!name) {
            return res.status(400).json({ success: false, message: '缺少角色名称参数' });
        }

        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        const characterFolder = path.join(userDirs.characters, name);
        const presetFile1 = path.join(characterFolder, 'emoji-test-preset.json');
        const presetFolder = path.join(characterFolder, '.emoji-test-preset');
        const presetFile2 = path.join(presetFolder, 'emoji-test-preset.json');

        console.log('EmojiTest API: Looking for preset at', presetFile1, 'or', presetFile2);

        let foundFile = null;
        try {
            // 先尝试直接在根目录找
            await fs.access(presetFile1);
            foundFile = presetFile1;
        } catch (err) {
            try {
                // 再尝试在子文件夹找
                await fs.access(presetFile2);
                foundFile = presetFile2;
            } catch (err2) {
                // 两个都没找到
                console.log('EmojiTest API: Preset file not found at either location');
                return res.status(404).json({ success: false, message: '预设文件不存在' });
            }
        }

        try {
            const data = await fs.readFile(foundFile, 'utf-8');
            const preset = JSON.parse(data);
            console.log('EmojiTest API: Preset loaded successfully from', foundFile);
            res.json({ success: true, preset: preset });
        } catch (readError) {
            console.log('EmojiTest API: Error reading preset file:', readError.message);
            res.status(500).json({ success: false, message: '读取预设文件失败' });
        }
    } catch (error) {
        console.error('EmojiTest API: Error reading preset:', error);
        res.status(500).json({ success: false, message: '读取预设失败' });
    }
});

// 保存预设文件
router.post('/preset', async (req, res) => {
    try {
        const { name } = req.query;
        const { preset } = req.body;

        if (!name) {
            return res.status(400).json({ success: false, message: '缺少角色名称参数' });
        }

        if (!preset) {
            return res.status(400).json({ success: false, message: '缺少预设数据' });
        }

        const userDirs = req.user?.directories || {
            characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
        };

        const characterFolder = path.join(userDirs.characters, name);
        const presetFile = path.join(characterFolder, 'emoji-test-preset.json');

        console.log('EmojiTest API: Saving preset to', presetFile);

        // 确保角色文件夹存在
        try {
            await fs.access(characterFolder);
        } catch {
            await fs.mkdir(characterFolder, { recursive: true });
        }

        // 保存预设文件到根目录
        await fs.writeFile(presetFile, JSON.stringify(preset, null, 2), 'utf-8');
        console.log('EmojiTest API: Preset saved successfully');

        res.json({ success: true, message: '预设已保存' });
    } catch (error) {
        console.error('EmojiTest API: Error saving preset:', error);
        res.status(500).json({ success: false, message: '保存预设失败' });
    }
});

/* ------------------------- 正文插图（横幅） ------------------------- */

function resolveUserDirs(req) {
    return req.user?.directories || {
        characters: path.join(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '../../data/default-user/characters'),
    };
}

function resolveQueueDir(req) {
    return path.join(path.dirname(resolveUserDirs(req).characters), 'image-queue');
}

// 队列里只保留一个对话的任务：传 keepFolder 就保留该对话，否则按最新一条任务的 createdAt 保留最新对话；其余对话的 job（含 .processing）一律删除
async function purgeOtherChatJobs(queueDir, keepFolder = null) {
    let entries = [];
    try {
        entries = await fs.readdir(queueDir, { withFileTypes: true });
    } catch {
        return { removed: 0, keptFolder: keepFolder || '' };
    }

    const jobs = [];
    for (const entry of entries) {
        if (!entry.isFile() || !/^job-.*\.(json|processing)$/i.test(entry.name)) {
            continue;
        }
        const filePath = path.join(queueDir, entry.name);
        try {
            const job = JSON.parse(await fs.readFile(filePath, 'utf-8'));
            if (job && job.folder) {
                jobs.push({ entry, filePath, job });
            }
        } catch {
            continue;
        }
    }

    let targetFolder = keepFolder;
    if (!targetFolder) {
        let newestTime = -Infinity;
        for (const item of jobs) {
            const createdTime = Date.parse(item.job.createdAt || '') || 0;
            if (createdTime > newestTime) {
                newestTime = createdTime;
                targetFolder = item.job.folder;
            }
        }
    }
    if (!targetFolder) {
        return { removed: 0, keptFolder: '' };
    }

    let removed = 0;
    for (const item of jobs) {
        if (item.job.folder === targetFolder) {
            continue;
        }
        try {
            await fs.unlink(item.filePath);
            removed++;
            console.log(`EmojiTest API: 已清理旧对话队列任务 ${item.entry.name} (${item.job.folder})，仅保留 ${targetFolder}`);
        } catch (error) {
            console.warn('EmojiTest API: 清理旧对话队列任务失败', item.entry.name, error?.message);
        }
    }
    return { removed, keptFolder: targetFolder };
}

// 写入一条「正文插图」任务：整段正文 + 幕场 + 画幅，交给配图链处理
router.post('/enqueue-inline', async (req, res) => {
    try {
        const {
            folder, chatId, messageId, swipeId, character,
            act, scene, content, infoBlock, aspect, force, references,
        } = req.body || {};

        if (!folder || !content) {
            return res.status(400).json({ success: false, message: '缺少必要参数' });
        }

        if (String(folder).includes('..')) {
            return res.status(400).json({ success: false, message: '路径不合法' });
        }

        const queueDir = resolveQueueDir(req);
        await fs.mkdir(queueDir, { recursive: true });

        // 队列里只保留当前（新）对话的任务，其他对话的旧任务直接清掉
        const purgedOtherChats = await purgeOtherChatJobs(queueDir, folder);

        const msgId = messageId === null || messageId === undefined ? null : Number(messageId);
        const swp = Number(swipeId) || 0;

        // 同一楼同一分支已经在排队，就不要再发一份
        try {
            const entries = await fs.readdir(queueDir, { withFileTypes: true });
            for (const entry of entries) {
                if (!entry.isFile() || !/^job-.*\.(json|processing)$/i.test(entry.name)) {
                    continue;
                }
                try {
                    const queued = JSON.parse(await fs.readFile(path.join(queueDir, entry.name), 'utf-8'));
                    if (queued
                        && queued.kind === 'inline'
                        && queued.folder === folder
                        && Number(queued.messageId) === Number(msgId)
                        && Number(queued.swipeId || 0) === swp) {
                        return res.json({ success: true, deduped: true, id: queued.id || entry.name, purgedOtherChats: purgedOtherChats.removed });
                    }
                } catch {
                    // 单个任务文件损坏不影响入队
                }
            }
        } catch (error) {
            console.warn('EmojiTest API: 插图队列去重检查失败，继续入队', error?.message);
        }

        // 这一楼已经出过插图，就不再重复入队
        if (msgId !== null) {
            try {
                const resultsDir = path.join(queueDir, 'inline-results');
                const entries = await fs.readdir(resultsDir, { withFileTypes: true });
                for (const entry of entries) {
                    if (!entry.isFile() || !/\.json$/i.test(entry.name)) {
                        continue;
                    }
                    try {
                        const done = JSON.parse(await fs.readFile(path.join(resultsDir, entry.name), 'utf-8'));
                        if (done
                            && done.folder === folder
                            && Number(done.messageId) === msgId
                            && Number(done.swipeId || 0) === swp
                            && done.fileName) {
                            return res.json({ success: true, deduped: true, id: done.id || entry.name, purgedOtherChats: purgedOtherChats.removed });
                        }
                    } catch {
                        // 忽略损坏的结果文件
                    }
                }
            } catch {
                // 结果目录还不存在
            }
        }

        const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const job = {
            id,
            kind: 'inline',
            folder,
            chatId: chatId || '',
            messageId: msgId,
            swipeId: swp,
            character: character || '',
            act: act ?? null,
            scene: scene ?? null,
            aspect: aspect || '16:9',
            content: String(content),
            infoBlock: infoBlock ? String(infoBlock) : '',
            // 这一楼出现、且有定妆照的角色（最多 3 个），供配图链直接取参考图
            references: Array.isArray(references)
                ? references
                    .filter(item => item && item.fileName)
                    .slice(0, 3)
                    .map(item => ({
                        name: String(item.name || ''),
                        folder: String(item.folder || folder),
                        fileName: String(item.fileName),
                    }))
                : [],
            force: force === true,
            createdAt: new Date().toISOString(),
            status: 'pending',
        };

        await fs.writeFile(path.join(queueDir, `${id}.json`), JSON.stringify(job, null, 2), 'utf-8');

        return res.json({ success: true, id, purgedOtherChats: purgedOtherChats.removed });
    } catch (error) {
        console.error('EmojiTest API: 写入插图任务失败:', error);
        return res.status(500).json({ success: false, message: '写入插图任务失败' });
    }
});

// 读取正文插图结果（配图链把图存进聊天文件夹、把元信息写到 inline-results）
router.get('/inline-results', async (req, res) => {
    try {
        const { folder } = req.query;
        const dirs = resolveUserDirs(req);
        const resultsDir = path.join(resolveQueueDir(req), 'inline-results');

        let entries = [];
        try {
            entries = await fs.readdir(resultsDir, { withFileTypes: true });
        } catch {
            return res.json({ success: true, results: [] });
        }

        const results = [];
        for (const entry of entries) {
            if (!entry.isFile() || !/\.json$/i.test(entry.name)) {
                continue;
            }
            try {
                const meta = JSON.parse(await fs.readFile(path.join(resultsDir, entry.name), 'utf-8'));
                if (!meta || !meta.fileName) {
                    continue;
                }
                if (folder && meta.folder !== folder) {
                    continue;
                }

                const imagePath = path.join(dirs.characters, String(meta.folder || ''), String(meta.fileName));
                let missing = false;
                try {
                    await fs.access(imagePath);
                } catch {
                    missing = true;
                }

                results.push({
                    id: meta.id || entry.name.replace(/\.json$/i, ''),
                    folder: meta.folder || '',
                    messageId: meta.messageId ?? null,
                    swipeId: Number(meta.swipeId || 0),
                    fileName: meta.fileName,
                    anchor: meta.anchor || '',
                    placement: meta.placement ?? null,
                    caption: meta.caption || '',
                    aspect: meta.aspect || '16:9',
                    createdAt: meta.createdAt || '',
                    missing,
                });
            } catch {
                continue;
            }
        }

        return res.json({ success: true, results });
    } catch (error) {
        console.error('EmojiTest API: 读取插图结果失败:', error);
        return res.status(500).json({ success: false, message: '读取插图结果失败' });
    }
});

// 移除一张正文插图：图片移到 _trash，结果文件一并清掉
router.post('/inline-trash', async (req, res) => {
    try {
        const { folder, fileName, id } = req.body || {};

        if (!folder || !fileName) {
            return res.status(400).json({ success: false, message: '缺少必要参数' });
        }

        if (String(folder).includes('..') || String(fileName).includes('..')) {
            return res.status(400).json({ success: false, message: '路径不合法' });
        }

        const dirs = resolveUserDirs(req);
        const queueDir = resolveQueueDir(req);
        const characterFolder = path.join(dirs.characters, folder);

        try {
            const trashDir = path.join(characterFolder, '_trash');
            await fs.mkdir(trashDir, { recursive: true });
            await fs.rename(
                path.join(characterFolder, fileName),
                path.join(trashDir, `${path.basename(fileName, path.extname(fileName))}_${Date.now()}${path.extname(fileName)}`),
            );
        } catch (error) {
            console.warn('EmojiTest API: 插图移入回收目录失败', error?.message);
        }

        if (id) {
            try {
                await fs.unlink(path.join(queueDir, 'inline-results', `${id}.json`));
            } catch {
                // 结果文件可能已经被清掉
            }
        }

        return res.json({ success: true });
    } catch (error) {
        console.error('EmojiTest API: 移除插图失败:', error);
        return res.status(500).json({ success: false, message: '移除插图失败' });
    }
});

export { router };
