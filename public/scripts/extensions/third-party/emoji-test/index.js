/**
 * 立绘显示器 2.0（聊天图片版）
 *
 *  - 每个聊天对应「角色卡文件夹」下的一个子文件夹，文件夹名由当前聊天 ID 决定
 *  - 左键点击悬浮骰子：在当前聊天的图片中随机切换
 *  - 右键点击悬浮骰子：打开系统文件选择框，把图片上传到当前聊天的文件夹，并显示到屏幕右侧
 *  - 打开聊天时，自动显示该聊天文件夹里最新的一张图片
 *  - 每 5 秒检查一次文件夹，外部复制进来的新图片也会自动显示
 *  - 没有 AI 分类，没有任何提示弹窗
 */

import { eventSource, event_types, getRequestHeaders, saveSettingsDebounced } from '../../../../script.js';
import { getContext, extension_settings } from '../../../extensions.js';
import { getCharaFilename } from '../../../utils.js';

export const MODULE_NAME = 'emoji-test';

const FREE_MODE_STYLES = {
    classic: {
        container: {
            background: 'rgba(0,0,0,0.1)',
            border: '2px solid #4CAF50',
            borderRadius: '8px',
            boxShadow: '0 4px 12px rgba(76, 175, 80, 0.3)',
        },
        dragHandle: { background: '#4CAF50' },
        resizeHandle: { background: '#2E7D32' },
    },
    transparent: {
        container: {
            background: 'transparent',
            border: 'none',
            borderRadius: '0px',
            boxShadow: 'none',
        },
        dragHandle: { background: 'rgba(0,0,0,0.5)' },
        resizeHandle: { background: 'rgba(0,0,0,0.5)' },
    },
    minimal: {
        container: {
            background: 'rgba(255,255,255,0.05)',
            border: '1px solid rgba(255,255,255,0.1)',
            borderRadius: '12px',
            boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
        },
        dragHandle: { background: 'rgba(100,100,100,0.6)' },
        resizeHandle: { background: 'rgba(100,100,100,0.6)' },
    },
    dark: {
        container: {
            background: 'rgba(30,30,30,0.9)',
            border: '1px solid rgba(255,255,255,0.15)',
            borderRadius: '10px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
        },
        dragHandle: { background: '#333' },
        resizeHandle: { background: '#444' },
    },
    neon: {
        container: {
            background: 'rgba(0,0,0,0.2)',
            border: '2px solid #00ffff',
            borderRadius: '8px',
            boxShadow: '0 0 10px #00ffff, 0 0 20px rgba(0,255,255,0.3)',
        },
        dragHandle: { background: '#00a0a0' },
        resizeHandle: { background: '#008080' },
    },
    glass: {
        container: {
            background: 'rgba(255,255,255,0.08)',
            border: '1px solid rgba(255,255,255,0.15)',
            borderRadius: '16px',
            boxShadow: '0 8px 32px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.1)',
            backdropFilter: 'blur(10px)',
        },
        dragHandle: { background: 'rgba(255,255,255,0.15)' },
        resizeHandle: { background: 'rgba(255,255,255,0.1)' },
    },
};

const DEFAULT_SETTINGS = {
    enabled: true,
    displayMode: 'default',
    randomSwitchBtnEnabled: true,
    randomSwitchBtnPosition: { x: 200, y: 200 },
    freeModePosition: { x: 100, y: 100 },
    freeModeSize: { width: 320, height: 480 },
    freeModeLocked: false,
    freeModeStyle: 'classic',
    hoverZoomEnabled: true,
    hoverZoomScale: 2,
    hoverZoomMode: 'lens',
    autoEnqueue: true,
    enqueuedKeys: [],
    favorites: [],
    likes: [],
    castRefs: {},
    forceScenes: [],
    // 正文插图（横幅）：AI 回复后把正文也送一份进队列，出图后按锚点插回正文
    inlineEnabled: true,
    inlineMinChars: 150,
    inlineInterval: 1,
    inlineAspect: '16:9',
    inlineIllustrations: {},
    enqueuedInlineKeys: [],
};

const FOLDER_WATCH_INTERVAL = 5000;

let settings = { ...DEFAULT_SETTINGS };

let currentFolder = '';
let currentImages = [];
let currentSrc = '';
let sceneImageMap = new Map();
let pendingSceneKeys = new Set();
let pendingInlineMsgIds = new Set();
// 删楼前聊天数组的引用快照：ST 的 MESSAGE_DELETED 只给新长度，要靠旧引用找出被删楼层并算楼号平移
let chatMessageSnapshot = [];
let isMouseOverExpression = false;
let initialized = false;
let diceInitialized = false;
let folderWatcherTimer = null;
let folderWatcherBusy = false;

/* ============================ 设置 ============================ */

function getSettings() {
    if (!extension_settings.emojiTest) {
        extension_settings.emojiTest = { ...DEFAULT_SETTINGS };
    }
    settings = extension_settings.emojiTest;

    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (settings[key] === undefined) {
            settings[key] = JSON.parse(JSON.stringify(value));
        }
    }

    if (!settings.randomSwitchBtnPosition) {
        settings.randomSwitchBtnPosition = { x: 200, y: 200 };
    }
    if (!settings.freeModePosition) {
        settings.freeModePosition = { x: 100, y: 100 };
    }
    if (!settings.freeModeSize) {
        settings.freeModeSize = { width: 320, height: 480 };
    }

    // 旧版（按情绪分类的版本）留下的自由模式尺寸/坐标语义不同，首次升级时重置
    if (!settings.version || String(settings.version).startsWith('1.')) {
        settings.freeModePosition = { x: 100, y: 100 };
        settings.freeModeSize = { width: 320, height: 480 };
        settings.freeModeLocked = false;
    }
    settings.version = '2.0.5';

    return settings;
}

/* ============================ 工具函数 ============================ */

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    }[char]));
}

function withoutExtension(fileName) {
    return String(fileName ?? '').replace(/\.[^/.]+$/, '');
}

function sanitizeName(input, maxLength = 80) {
    let value = String(input ?? '');
    value = value.replace(/[\u0000-\u001f\u007f]/g, '');
    value = value.replace(/[<>:"/\\|?*#%]/g, ' ');
    value = value.replace(/\s+/g, ' ').trim();
    value = value.replace(/^\.+/, '').replace(/\.+$/, '').trim();

    const chars = Array.from(value);
    if (chars.length > maxLength) {
        value = chars.slice(0, maxLength).join('').trim();
    }
    return value;
}

function shortHash(input) {
    let hash = 0;
    const text = String(input ?? '');
    for (let i = 0; i < text.length; i++) {
        hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36).slice(0, 4);
}

function fileNameFromSrc(src) {
    const raw = String(src ?? '').split('?')[0].split('/').pop() || '';
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
}

/* 收藏：以「聊天文件夹 + 文件名」作为唯一键，稳定不受 URL 时间戳影响 */

function favoriteKey(fileName, folder = currentFolder) {
    return `${folder || ''}/${String(fileName || '')}`;
}

function isFavorite(fileName, folder = currentFolder) {
    if (!fileName) {
        return false;
    }
    const key = favoriteKey(fileName, folder);
    return Array.isArray(settings.favorites) && settings.favorites.includes(key);
}

function setFavorite(fileName, favorite, folder = currentFolder) {
    if (!fileName) {
        return false;
    }
    if (!Array.isArray(settings.favorites)) {
        settings.favorites = [];
    }

    const key = favoriteKey(fileName, folder);
    const index = settings.favorites.indexOf(key);

    if (favorite && index === -1) {
        settings.favorites.push(key);
        // 防止无限增长，超过上限时丢掉最早的记录
        if (settings.favorites.length > 3000) {
            settings.favorites.splice(0, settings.favorites.length - 3000);
        }
    } else if (!favorite && index !== -1) {
        settings.favorites.splice(index, 1);
    } else {
        return favorite;
    }

    updateCastRef(fileName, favorite, folder);
    saveSettingsDebounced();
    return favorite;
}

/* 喜欢（紫卡）：与「收藏/定妆」完全分开，只用来标记「这张我喜欢」，
   不影响 castRefs 定妆参考，纯本地记录、只负责在面板里镶紫边 */

function isLiked(fileName, folder = currentFolder) {
    if (!fileName) {
        return false;
    }
    const key = favoriteKey(fileName, folder);
    return Array.isArray(settings.likes) && settings.likes.includes(key);
}

function setLiked(fileName, liked, folder = currentFolder) {
    if (!fileName) {
        return false;
    }
    if (!Array.isArray(settings.likes)) {
        settings.likes = [];
    }

    const key = favoriteKey(fileName, folder);
    const index = settings.likes.indexOf(key);

    if (liked && index === -1) {
        settings.likes.push(key);
        if (settings.likes.length > 3000) {
            settings.likes.splice(0, settings.likes.length - 3000);
        }
    } else if (!liked && index !== -1) {
        settings.likes.splice(index, 1);
    } else {
        return liked;
    }

    saveSettingsDebounced();
    return liked;
}

// 定妆照：某角色最近一次收藏的那张，作为后续生成该角色时的样貌参考
function updateCastRef(fileName, favorite, folder) {
    const character = characterNameFromFile(fileName);

    if (!character) {
        return;
    }

    if (!settings.castRefs || typeof settings.castRefs !== 'object') {
        settings.castRefs = {};
    }

    if (favorite) {
        // 同一个角色的旧键（可能是带序号的误键）一并清掉，避免一个角色挂两份定妆照
        for (const key of Object.keys(settings.castRefs)) {
            if (key !== character && normalizeCharacterKey(key) === normalizeCharacterKey(character)) {
                delete settings.castRefs[key];
            }
        }
        settings.castRefs[character] = { fileName, folder, updatedAt: Date.now() };
        promoteCastRefPhoto(character, fileName, folder);
        return;
    }

    const current = settings.castRefs[character];
    if (current && current.fileName === fileName) {
        delete settings.castRefs[character];
    }
}

/* 收藏即定妆：让服务端把这张图另存一份，直接替换该角色在本聊天下的定妆照文件，
   并把人物外貌档里这个角色的定妆照路径一起改过去 */
function promoteCastRefPhoto(character, fileName, folder) {
    if (!character || !fileName || !folder) {
        return;
    }

    fetch('/api/emoji-test/cast-ref-promote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ character, fileName, folder }),
    })
        .then(async (response) => {
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.success) {
                throw new Error(data.message || `HTTP ${response.status}`);
            }
            if (typeof toastr !== 'undefined') {
                toastr.success(
                    data.replaced
                        ? `${character} 的定妆照已替换，旧图存进 _旧版`
                        : `${character} 的定妆照已生成`,
                    '定妆照',
                    { timeOut: 3000 },
                );
            }
            return data;
        })
        .catch((error) => {
            console.warn('[emoji-test] 定妆照另存失败', error);
            if (typeof toastr !== 'undefined') {
                toastr.warning(`${character} 的定妆照另存失败：${error.message}`, '定妆照', { timeOut: 5000 });
            }
        });
}

/* 新聊天定妆：世界书里 order=135 的剧本可能有多条，先让用户选一个 */
function showCastSourcePicker(sources, folder) {
    const id = 'emoji_test_cast_picker';
    $(`#${id}`).remove();

    const rows = sources.map((source, index) => `
        <button class="menu_button" data-cast-index="${index}" style="display:block;width:100%;text-align:left;margin:0 0 6px;">
            <strong>${escapeHtml(source.comment || '未命名剧本')}</strong>
            <small style="opacity:.72;">（${source.castCount} 人 · uid=${escapeHtml(String(source.uid))} · ${escapeHtml(source.world)}）</small>
        </button>`).join('');

    const $box = $(`
        <div id="${id}" style="position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;">
            <div style="background:var(--SmartThemeBlurTintColor,#1e1e1e);border:1px solid var(--SmartThemeBorderColor,#444);border-radius:10px;padding:16px;max-width:min(560px,90vw);max-height:80vh;overflow:auto;color:var(--SmartThemeBodyColor,#eee);">
                <div style="font-weight:600;margin-bottom:8px;">选择剧本条目（order=135）</div>
                <div style="opacity:.7;font-size:12px;margin-bottom:10px;">当前世界书里有多个剧本，选一个作为本次定妆依据</div>
                ${rows}
                <button class="menu_button" data-cast-cancel="1" style="display:block;width:100%;margin-top:4px;">取消</button>
            </div>
        </div>`);

    $('body').append($box);

    $box.on('click', async event => {
        const button = event.target.closest('button');
        if (!button) {
            if (event.target === $box[0]) {
                $box.remove();
            }
            return;
        }
        if (button.dataset.castCancel) {
            $box.remove();
            return;
        }
        const index = Number(button.dataset.castIndex);
        $box.remove();
        if (Number.isInteger(index) && sources[index]) {
            await buildCastArchive(folder, sources[index]);
        }
    });
}

async function buildCastArchive(folder, source) {
    if (typeof toastr !== 'undefined') {
        toastr.info(`正在截取「${source.comment || '剧本'}」…`, '新聊天定妆');
    }

    try {
        const response = await fetch('/api/emoji-test/build-cast', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folder, world: source.world, uid: source.uid }),
        });
        const data = await response.json().catch(() => ({}));

        if (!response.ok || !data.success) {
            throw new Error(data.message || `HTTP ${response.status}`);
        }

        if (typeof toastr !== 'undefined') {
            toastr.success(`已写入 ${data.castCount} 个角色 → ${data.path}`, '新聊天定妆', { timeOut: 5000 });
        }
        console.info('[emoji-test] 角色档案源已生成', data);
        return data;
    } catch (error) {
        console.warn('[emoji-test] 生成角色档案源失败', error);
        if (typeof toastr !== 'undefined') {
            toastr.error(error.message, '新聊天定妆', { timeOut: 5000 });
        }
        return null;
    }
}

// 文件名可能带 1、(2) 这类序号后缀，归一成角色本名：`夏雪1 (2)` → `夏雪`
function normalizeCharacterKey(name) {
    return String(name || '')
        .replace(/[（(]\s*\d+\s*[）)]/g, '')
        .replace(/\s+/g, '')
        .replace(/[0-9０-９]+$/g, '')
        .trim();
}

// 从文件名前缀取角色名：`孟窈_第9幕_第14场_1.png` → 孟窈
function characterNameFromFile(fileName) {
    const base = withoutExtension(fileName);
    const matched = base.match(/^(.+?)_第\s*[0-9零〇一二三四五六七八九十百]+\s*幕/);
    if (matched && matched[1]) {
        return normalizeCharacterKey(matched[1]);
    }
    const head = base.split('_')[0];
    return normalizeCharacterKey(head);
}

// 拼出对应图片的站内路径，供定时任务读取参考图
function spritePathFor(folder, fileName) {
    const segments = String(folder || '').split('/').filter(Boolean).map(encodeURIComponent);
    return `/characters/${segments.join('/')}/${encodeURIComponent(String(fileName || ''))}`;
}


/* 幕 / 场：消息文本与文件名共用一套解析规则 */

const CN_DIGITS = {
    '零': 0, '〇': 0, '一': 1, '二': 2, '三': 3, '四': 4,
    '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
};

const SCENE_NUM_PATTERN = '([0-9零〇一二三四五六七八九十百]+)';

function parseSceneNumber(text) {
    if (!text) {
        return null;
    }

    if (/^\d+$/.test(text)) {
        return Number(text);
    }

    let total = 0;
    let current = 0;

    for (const char of text) {
        if (char === '百') {
            total += (current || 1) * 100;
            current = 0;
        } else if (char === '十') {
            total += (current || 1) * 10;
            current = 0;
        } else if (CN_DIGITS[char] !== undefined) {
            current = CN_DIGITS[char];
        } else {
            return null;
        }
    }

    return total + current;
}

// 从一段文本里解析「第X幕·第Y场」，返回 { act, scene, key }
function parseSceneFromText(text) {
    const source = String(text ?? '');
    if (!source) {
        return null;
    }

    const actMatch = source.match(new RegExp(`第\\s*${SCENE_NUM_PATTERN}\\s*幕`));
    const sceneMatch = source.match(new RegExp(`第\\s*${SCENE_NUM_PATTERN}\\s*场`));

    if (!actMatch || !sceneMatch) {
        return null;
    }

    const act = parseSceneNumber(actMatch[1]);
    const scene = parseSceneNumber(sceneMatch[1]);

    if (act === null || scene === null) {
        return null;
    }

    return { act, scene, key: `${act}-${scene}` };
}

// 从消息正文里抠出「场景块」：优先 <InfoBlock>，其次兼容以 『第X幕·第Y场 开头的独立段落块
function extractSceneBlock(text) {
    const source = String(text ?? '');
    const tagged = source.match(/<InfoBlock[\s\S]*?<\/InfoBlock>/i);
    if (tagged) {
        return tagged[0];
    }

    const lines = source.split(/\r?\n/);
    const header = /^[『【\[]?\s*第\s*[0-9零〇一二三四五六七八九十百]+\s*幕\s*[·•、.,，]\s*第\s*[0-9零〇一二三四五六七八九十百]+\s*场/;

    for (let i = 0; i < lines.length; i++) {
        if (!header.test(lines[i].trim())) {
            continue;
        }

        const buffer = [];
        for (let j = i; j < lines.length && buffer.length < 60; j++) {
            const line = lines[j];
            if (j > i && /^\s*</.test(line)) {
                break;
            }
            buffer.push(line);
        }

        const joined = buffer.join('\n').trim();
        if (joined) {
            return joined;
        }
    }

    return '';
}

// 正文：剥掉推理块、剧本提要、注释、场景块和控制标签，只留真正的故事文本
function extractStoryContent(text) {
    let source = String(text ?? '');

    // 推理 / 提要 / 注释：这些是模型的内部工作内容，绝不能进画面提示词
    source = source.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    source = source.replace(/<YYY>[\s\S]*?<\/YYY>/gi, '');
    source = source.replace(/<[^>]*(think|reasoning|analysis|subtext)[^>]*>[\s\S]*?<\/[^>]+>/gi, '');
    source = source.replace(/<!--[\s\S]*?-->/g, '');
    source = source.replace(/<InfoBlock[\s\S]*?<\/InfoBlock>/gi, '');

    // 只取「正文」标题之后的部分（有就取，没有就整段）
    const bodyMatch = source.match(/(?:^|\n)\s*#{1,4}\s*正文\s*\n/);
    if (bodyMatch) {
        source = source.slice(bodyMatch.index + bodyMatch[0].length);
    }

    // 再往下就只是段落与标点了
    source = source.replace(/<br\s*\/?>/gi, '\n');
    source = source.replace(/<\/(?:p|div|li|h[1-6]|blockquote)>/gi, '\n');
    source = source.replace(/<\/?[a-zA-Z][^>]*>/g, '');
    source = source.replace(/^[ \t]*第\s*[0-9零〇一二三四五六七八九十百]+\s*幕\s*[·•、.,，]\s*第\s*[0-9零〇一二三四五六七八九十百]+\s*场[^\n]*$/gm, '');
    source = source.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');

    return source.trim();
}

// 消息正文：优先只看场景块内部，避免正文里的「第X场」干扰
function parseSceneFromMessage(text) {
    const block = extractSceneBlock(text);
    return block ? parseSceneFromText(block) : null;
}

function parseSceneFromFileName(baseName) {
    return parseSceneFromText(baseName);
}

function getImageSequence(baseName) {
    const match = String(baseName ?? '').match(/_(\d+)$/);
    return match ? Number(match[1]) : 0;
}

function getImageTime(src) {
    const match = String(src ?? '').match(/[?&]t=(\d+)/);
    return match ? Number(match[1]) : 0;
}

/* ============================ 聊天文件夹 ============================ */

function getCharacterParentFolder() {
    const context = getContext();

    if (context.groupId) {
        const group = context.groups?.find(x => String(x.id) === String(context.groupId));
        return sanitizeName(group?.name || context.name2 || '', 80);
    }

    const avatarName = typeof getCharaFilename === 'function' ? getCharaFilename() : null;
    return sanitizeName(avatarName || context.name2 || '', 80);
}

function buildChatFolderName(chatId, parentFolder, displayName) {
    const rawChatId = String(chatId ?? '').replace(/\.jsonl$/i, '').trim();

    if (!rawChatId) {
        return '默认聊天';
    }

    let base = rawChatId;
    const prefixes = [displayName, parentFolder]
        .map(x => String(x ?? '').trim())
        .filter(Boolean);

    for (const prefix of prefixes) {
        if (base.startsWith(`${prefix} - `)) {
            base = base.slice(prefix.length + 3);
            break;
        }
    }

    // 角色改名后前缀可能对不上，直接取出文件名里的日期段
    const dateMatch = base.match(/(\d{4}-\d{1,2}-\d{1,2}@[^\s]+)(?:\s+imported)?$/i);
    if (dateMatch) {
        base = dateMatch[1];
    }

    let cleaned = sanitizeName(base, 60);
    if (!cleaned) {
        return `chat-${shortHash(rawChatId)}`;
    }

    if (Array.from(base).length > 60) {
        cleaned = `${Array.from(cleaned).slice(0, 52).join('').trim()}-${shortHash(rawChatId)}`;
    }

    return cleaned;
}

function getChatTarget() {
    const context = getContext();
    if (!context || (context.characterId === undefined && !context.groupId)) {
        return null;
    }

    const parent = getCharacterParentFolder();
    if (!parent) {
        return null;
    }

    const chatId = String(
        context.chatId
        || (typeof context.getCurrentChatId === 'function' ? context.getCurrentChatId() : '')
        || '',
    ).replace(/\.jsonl$/i, '').trim();

    const chatFolder = buildChatFolderName(chatId, parent, context.name2);
    return { parent, chatFolder, fullName: `${parent}/${chatFolder}` };
}

/* ============================ 悬停放大镜 ============================ */

let lensFrame = null;
let lensCursor = null;
let lensGeometryKey = '';
let lensBaseHidden = false;
let tempZoomScale = null;
let lensPaused = false;

function getLensElement() {
    return $('#emoji-chat-image-lens');
}

function hideLens() {
    lensCursor = null;

    if (lensFrame !== null) {
        cancelAnimationFrame(lensFrame);
        lensFrame = null;
    }

    getLensElement().hide().removeClass('emoji-lens-paused');

    // 整体放大时临时隐藏底层原图，避免半透明区域重影
    if (lensBaseHidden) {
        $('#emoji-chat-image').css('visibility', '');
        lensBaseHidden = false;
    }
}

// 计算图片实际内容区域（object-fit: contain 时上下/左右可能留白）
function getImageContentRect(image) {
    const naturalWidth = image.naturalWidth;
    const naturalHeight = image.naturalHeight;
    if (!naturalWidth || !naturalHeight) {
        return null;
    }

    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height) {
        return null;
    }

    const scale = Math.min(rect.width / naturalWidth, rect.height / naturalHeight);
    const width = naturalWidth * scale;
    const height = naturalHeight * scale;
    const left = rect.left + (rect.width - width) / 2;
    const top = rect.top + (rect.height - height) / 2;

    return { left, top, width, height, right: left + width, bottom: top + height };
}

function getHoverZoomScale() {
    const value = Number(settings.hoverZoomScale);
    if (!Number.isFinite(value)) {
        return 2;
    }
    return Math.min(6, Math.max(1.2, value));
}

// 滚轮临时调整的倍数，离开图片后恢复成设置里的值
function getEffectiveZoomScale() {
    return tempZoomScale ?? getHoverZoomScale();
}

function getHoverZoomMode() {
    return settings.hoverZoomMode === 'full' ? 'full' : 'lens';
}

function renderHoverZoom() {
    const lens = getLensElement();
    const image = document.getElementById('emoji-chat-image');
    const holder = document.getElementById('emoji-chat-image-holder');

    if (!lensCursor || !image || !holder || !image.getAttribute('src')) {
        hideLens();
        return;
    }

    const content = getImageContentRect(image);
    if (!content) {
        hideLens();
        return;
    }

    const point = lensCursor;
    if (point.x < content.left || point.x > content.right || point.y < content.top || point.y > content.bottom) {
        hideLens();
        return;
    }

    const zoom = getEffectiveZoomScale();
    const holderRect = holder.getBoundingClientRect();
    const src = image.currentSrc || image.src;

    // 整体放大：整张图以鼠标点为中心放大，画面裁在原图片区域内
    if (getHoverZoomMode() === 'full') {
        if (!lensBaseHidden) {
            $('#emoji-chat-image').css('visibility', 'hidden');
            lensBaseHidden = true;
        }

        const geometryKey = `full|${src}|${content.width}|${content.height}|${zoom}|${Math.round(content.left - holderRect.left)}|${Math.round(content.top - holderRect.top)}`;

        if (geometryKey !== lensGeometryKey) {
            lensGeometryKey = geometryKey;
            lens.css({
                display: 'block',
                width: `${content.width}px`,
                height: `${content.height}px`,
                left: `${content.left - holderRect.left}px`,
                top: `${content.top - holderRect.top}px`,
                borderRadius: '0px',
                boxShadow: 'none',
                backgroundColor: 'transparent',
                backgroundImage: `url("${src.replace(/"/g, '%22')}")`,
                backgroundSize: `${content.width * zoom}px ${content.height * zoom}px`,
            });
        } else {
            lens.css('display', 'block');
        }

        lens.css('backgroundPosition', `${(point.x - content.left) * (1 - zoom)}px ${(point.y - content.top) * (1 - zoom)}px`);
        return;
    }

    if (lensBaseHidden) {
        $('#emoji-chat-image').css('visibility', '');
        lensBaseHidden = false;
    }

    // 局部放大镜：镜头直径为图片最小边的 70%，整体限制在图片内容区内
    let size = Math.min(440, Math.max(140, Math.min(content.width, content.height) * 0.7));
    size = Math.min(size, content.width, content.height);

    if (size < 60) {
        hideLens();
        return;
    }

    const left = Math.min(Math.max(point.x - size / 2, content.left), content.right - size);
    const top = Math.min(Math.max(point.y - size / 2, content.top), content.bottom - size);

    const geometryKey = `lens|${src}|${content.width}|${content.height}|${zoom}|${size}`;

    if (geometryKey !== lensGeometryKey) {
        lensGeometryKey = geometryKey;
        lens.css({
            display: 'block',
            width: `${size}px`,
            height: `${size}px`,
            borderRadius: '50%',
            boxShadow: '0 0 0 2px rgba(255, 255, 255, 0.85), 0 0 0 3px rgba(0, 0, 0, 0.45), 0 8px 20px rgba(0, 0, 0, 0.5)',
            backgroundColor: '#111',
            backgroundImage: `url("${src.replace(/"/g, '%22')}")`,
            backgroundSize: `${content.width * zoom}px ${content.height * zoom}px`,
        });
    } else {
        lens.css('display', 'block');
    }

    lens.css({
        left: `${left - holderRect.left}px`,
        top: `${top - holderRect.top}px`,
        backgroundPosition: `${size / 2 - (point.x - content.left) * zoom}px ${size / 2 - (point.y - content.top) * zoom}px`,
    });
}

function scheduleLensUpdate(event) {
    if (lensPaused) {
        return;
    }

    if (!settings.hoverZoomEnabled || settings.displayMode !== 'default') {
        hideLens();
        return;
    }

    lensCursor = { x: event.clientX, y: event.clientY };

    if (lensFrame !== null) {
        return;
    }

    lensFrame = requestAnimationFrame(() => {
        lensFrame = null;
        renderHoverZoom();
    });
}

function initializeHoverZoom() {
    const holder = $('#emoji-chat-image-holder');

    holder.on('mousemove', scheduleLensUpdate);

    // 单击画面（图片本体或其上的放大层）暂停 / 恢复悬停放大；按钮区域不触发
    holder[0].addEventListener('click', (event) => {
        if (!settings.hoverZoomEnabled || settings.displayMode !== 'default' || !currentSrc) {
            return;
        }

        if ($(event.target).closest('#emoji-chat-image-close, #emoji-chat-image-trash').length) {
            return;
        }

        lensPaused = !lensPaused;
        lensCursor = { x: event.clientX, y: event.clientY };
        $('#emoji-chat-image-lens').toggleClass('emoji-lens-paused', lensPaused);
        renderHoverZoom();
    }, true);

    // 滚轮临时调放大倍数：向上更近、向下更远，离开图片后恢复设置值
    holder.on('wheel', (event) => {
        if (!settings.hoverZoomEnabled || settings.displayMode !== 'default' || !currentSrc) {
            return;
        }

        event.preventDefault();

        const original = event.originalEvent || event;
        const deltaY = Number(original.deltaY) || 0;
        if (!deltaY) {
            return;
        }

        const base = tempZoomScale ?? getHoverZoomScale();
        const step = deltaY < 0 ? 0.25 : -0.25;
        tempZoomScale = Math.min(6, Math.max(1.2, Number((base + step).toFixed(2))));

        if (!lensPaused) {
            lensCursor = { x: event.clientX, y: event.clientY };
        }
        renderHoverZoom();
    });

    holder.on('mouseleave', () => {
        if (lensPaused) {
            return;
        }
        tempZoomScale = null;
        hideLens();
    });

    // 图片位置变化时镜头必然失效，先收起，鼠标再动会自动出现
    $(window).on('resize', () => {
        lensPaused = false;
        hideLens();
    });
    window.addEventListener('scroll', () => {
        lensPaused = false;
        hideLens();
    }, true);
}

/* ============================ 图片读取 / 显示 ============================ */


async function fetchFolderImages(folder) {
    if (!folder) {
        return [];
    }

    const response = await fetch(
        `/api/sprites/get?name=${encodeURIComponent(folder)}&_=${Date.now()}`,
        {
            method: 'GET',
            headers: getRequestHeaders({ omitContentType: true }),
            cache: 'no-store',
        },
    );

    if (!response.ok) {
        throw new Error(`读取图片列表失败：HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!Array.isArray(data)) {
        return [];
    }

    return data
        .filter(item => item && typeof item.path === 'string' && item.path)
        .map(item => {
            const fileName = fileNameFromSrc(item.path);
            const baseName = withoutExtension(fileName);
            const scene = parseSceneFromFileName(baseName);
            return {
                src: item.path,
                fileName,
                baseName,
                time: getImageTime(item.path),
                sceneKey: scene ? scene.key : '',
                sequence: getImageSequence(baseName),
            };
        })
        .filter(item => item.fileName && !item.fileName.startsWith('.placeholder'))
        // 正文插图（横幅）不进右侧立绘列表，它们贴在正文里
        .filter(item => !item.fileName.startsWith('插图_'))
        .sort((a, b) => (b.time - a.time) || b.fileName.localeCompare(a.fileName));
}

function updateGalleryActive() {
    $('#emoji_test_image_list .expression_list_item').each(function () {
        $(this).toggleClass('active', $(this).attr('data-src') === currentSrc);
    });
    updateSceneButtonState();
}

// 读取服务端队列，拿到"本聊天里还排着队、没出图"的幕场
async function refreshQueueState() {
    captureChatSnapshot();
    const target = getChatTarget();
    const folder = target ? target.fullName : '';

    if (!folder) {
        pendingSceneKeys = new Set();
        pendingInlineMsgIds = new Set();
        updateSceneButtonState();
        return;
    }

    try {
        const response = await fetch(
            `/api/emoji-test/queue?folder=${encodeURIComponent(folder)}&_=${Date.now()}`,
            {
                method: 'GET',
                headers: getRequestHeaders({ omitContentType: true }),
                cache: 'no-store',
            },
        );

        if (!response.ok) {
            return;
        }

        const data = await response.json();
        const jobs = Array.isArray(data?.jobs) ? data.jobs : [];

        if (currentFolder && currentFolder !== folder) {
            return;
        }

        pendingSceneKeys = new Set(
            jobs
                .filter(job => job && job.act !== null && job.scene !== null && job.kind !== 'inline')
                .map(job => `${Number(job.act)}-${Number(job.scene)}`),
        );

        pendingInlineMsgIds = new Set(
            jobs
                .filter(job => job && job.kind === 'inline' && job.messageId !== null)
                .map(job => Number(job.messageId)),
        );
    } catch (error) {
        console.debug('EmojiTest: 读取队列状态失败', error);
    }

    updateSceneButtonState();
}

/* ============================ 幕 / 场 与消息按钮 ============================ */

function rebuildSceneMap() {
    sceneImageMap = new Map();

    for (const image of currentImages) {
        if (!image.sceneKey) {
            continue;
        }
        if (!sceneImageMap.has(image.sceneKey)) {
            sceneImageMap.set(image.sceneKey, []);
        }
        sceneImageMap.get(image.sceneKey).push(image);
    }

    for (const list of sceneImageMap.values()) {
        list.sort((a, b) => (a.time - b.time) || (a.sequence - b.sequence));
    }
}

function updateSceneButtonState() {
    $('.emoji_test_scene_btn').each(function () {
        const key = $(this).attr('data-scene-key') || '';
        const images = key ? (sceneImageMap.get(key) || []) : [];
        const pending = !!key && pendingSceneKeys.has(key);
        const active = images.some(image => image.src === currentSrc);

        $(this)
            .toggleClass('emoji_test_scene_btn_has_image', images.length > 0)
            .toggleClass('emoji_test_scene_btn_pending', pending)
            .toggleClass('emoji_test_scene_btn_active', active)
            .toggleClass('emoji_test_scene_btn_empty', !images.length && !pending);

        const parts = [];
        if (images.length) {
            parts.push(`本场剧照 ${images.length} 张`);
        }
        if (pending) {
            parts.push('已在排队生成');
        }
        if (images.length) {
            $(this).attr('title', `${parts.join('｜')}｜左键显示/切换，右键生成`);
        } else if (pending) {
            $(this).attr('title', `${parts.join('｜')}｜左键显示上方最近有剧照的楼层，右键生成`);
        } else {
            $(this).attr('title', '本场暂无剧照｜左键显示上方最近有剧照的楼层｜右键生成');
        }
    });

    // 正文插图按钮：这一楼有没有图、有没有在排队
    const folder = getChatTarget()?.fullName || '';
    const context = getContext();
    const map = settings.inlineIllustrations && typeof settings.inlineIllustrations === 'object'
        ? settings.inlineIllustrations
        : {};

    $('.emoji_test_inline_btn').each(function () {
        const mesid = Number($(this).attr('data-mesid'));
        if (!Number.isFinite(mesid)) {
            return;
        }

        const swipeId = Number(context.chat?.[mesid]?.swipe_id ?? 0) || 0;
        const entry = map[inlineKey(folder, mesid, swipeId)];
        const hasImage = !!(entry && entry.fileName);
        const pending = pendingInlineMsgIds.has(mesid);

        $(this)
            .toggleClass('emoji_test_inline_btn_has_image', hasImage)
            .toggleClass('emoji_test_inline_btn_pending', pending)
            .toggleClass('emoji_test_inline_btn_empty', !hasImage && !pending);

        const parts = [];
        parts.push(hasImage ? '本楼已有正文插图' : '本楼暂无正文插图');
        if (pending) {
            parts.push('已在排队');
        }
        $(this).attr('title', `${parts.join('｜')}｜左键生成/预览，右键重画`);
    });
}

// 本场没有剧照时，往上（楼层号更小）找最近一个本场有剧照的楼层，返回它的剧照数组
function findNearestEarlierSceneImages(mesid) {
    const chat = getContext().chat || [];

    for (let i = Number(mesid) - 1; i >= 0; i--) {
        const message = chat[i];
        if (!message || message.is_user) {
            continue;
        }
        const scene = parseSceneFromMessage(message.mes);
        if (!scene) {
            continue;
        }
        const images = sceneImageMap.get(scene.key) || [];
        if (images.length) {
            return { mesid: i, images };
        }
    }

    return null;
}

// 右键相机按钮：强制把这一场重新丢进生成队列（不受自动入队开关与去重限制）
async function handleSceneButtonContextMenu(event) {
    event.preventDefault();
    event.stopPropagation();

    const button = $(this);
    const mesid = Number(button.attr('data-mesid'));
    if (!Number.isFinite(mesid) || button.data('busy')) {
        return;
    }

    button.data('busy', true).addClass('emoji_test_scene_btn_busy');
    const queued = await enqueueSceneJob(mesid, { force: true });
    button.removeData('busy').removeClass('emoji_test_scene_btn_busy');

    if (queued) {
        button.addClass('emoji_test_scene_btn_queued');
        setTimeout(() => button.removeClass('emoji_test_scene_btn_queued'), 3000);
    }
}

// 正文插图按钮：左键生成（没图时）或预览（有图时），右键清掉重画
async function handleInlineButtonClick(event) {
    event.preventDefault();
    event.stopPropagation();

    const button = $(this);
    const mesid = Number(button.attr('data-mesid'));
    if (!Number.isFinite(mesid) || button.data('busy')) {
        return;
    }

    const target = getChatTarget();
    if (!target) {
        return;
    }

    const context = getContext();
    const swipeId = Number(context.chat?.[mesid]?.swipe_id ?? 0) || 0;
    const entry = settings.inlineIllustrations?.[inlineKey(target.fullName, mesid, swipeId)];

    // 已经有图：先送去右侧大图看，不重复花额度；想换一张走右键
    if (entry && entry.fileName) {
        showImage(spritePathFor(entry.folder || target.fullName, entry.fileName));
        return;
    }

    if (pendingInlineMsgIds.has(mesid)) {
        button.addClass('emoji_test_inline_btn_queued');
        setTimeout(() => button.removeClass('emoji_test_inline_btn_queued'), 1500);
        return;
    }

    button.data('busy', true).addClass('emoji_test_inline_btn_busy');
    const queued = await enqueueInlineJob(mesid, { force: true });
    button.removeData('busy').removeClass('emoji_test_inline_btn_busy');

    if (queued) {
        button.addClass('emoji_test_inline_btn_queued');
        setTimeout(() => button.removeClass('emoji_test_inline_btn_queued'), 3000);
        await refreshQueueState();
    }
}

// 右键：删掉这一楼现有插图并重新排队（改了口径、想换个画面时用）
async function handleInlineButtonContextMenu(event) {
    event.preventDefault();
    event.stopPropagation();

    const button = $(this);
    const mesid = Number(button.attr('data-mesid'));
    if (!Number.isFinite(mesid) || button.data('busy')) {
        return;
    }

    const target = getChatTarget();
    if (!target) {
        return;
    }

    const context = getContext();
    const swipeId = Number(context.chat?.[mesid]?.swipe_id ?? 0) || 0;
    const key = inlineKey(target.fullName, mesid, swipeId);

    button.data('busy', true).addClass('emoji_test_inline_btn_busy');

    if (settings.inlineIllustrations?.[key]) {
        await trashInlineIllustration(key);
    }

    const queued = await enqueueInlineJob(mesid, { force: true });
    button.removeData('busy').removeClass('emoji_test_inline_btn_busy');

    if (queued) {
        button.addClass('emoji_test_inline_btn_queued');
        setTimeout(() => button.removeClass('emoji_test_inline_btn_queued'), 3000);
    }

    await refreshQueueState();
}

function decorateSceneButtons() {
    const chatData = getContext().chat || [];

    $('#chat .mes[mesid]').each(function () {
        const element = $(this);
        const mesid = Number(element.attr('mesid'));
        const message = Number.isFinite(mesid) ? chatData[mesid] : null;

        if (!message || message.is_user) {
            element.find('.emoji_test_scene_btn').remove();
            element.find('.emoji_test_inline_btn').remove();
            return;
        }

        const buttons = element.find('.mes_buttons');
        if (!buttons.length) {
            return;
        }

        const scene = parseSceneFromMessage(message.mes);

        let button = element.find('.emoji_test_scene_btn');
        if (!button.length) {
            button = $('<div class="mes_button emoji_test_scene_btn fa-solid fa-camera"></div>');
            button.on('contextmenu', handleSceneButtonContextMenu);
            // 放在按钮行最左侧，自成一个小圆徽标，避免放大后压住复制/重新生成等按钮
            buttons.prepend(button);
        }

        button.attr('data-mesid', mesid);
        if (scene) {
            button.attr('data-scene-key', scene.key);
        } else {
            button.removeAttr('data-scene-key');
        }

        // 正文插图按钮：紧跟在相机按钮后面，老楼层点一下就能补图
        let inlineButton = element.find('.emoji_test_inline_btn');
        if (!inlineButton.length) {
            inlineButton = $('<div class="mes_button emoji_test_inline_btn fa-solid fa-panorama"></div>');
            inlineButton.on('click', handleInlineButtonClick);
            inlineButton.on('contextmenu', handleInlineButtonContextMenu);
            button.after(inlineButton);
        }
        inlineButton.attr('data-mesid', mesid);
    });

    updateSceneButtonState();
}

function scheduleSceneDecorate() {
    setTimeout(decorateSceneButtons, 60);
}

// AI 回复落地后，把这一场的生成任务丢进队列，交给定时任务生成
async function enqueueSceneJob(mesid, { force = false } = {}) {
    if (!force && !settings.autoEnqueue) {
        return false;
    }

    const target = getChatTarget();
    const context = getContext();
    const messageIndex = Number.isFinite(Number(mesid)) ? Number(mesid) : (context.chat?.length ?? 1) - 1;
    const message = context.chat?.[messageIndex];

    if (!target || !message || message.is_user) {
        return false;
    }

    const infoBlock = extractSceneBlock(message.mes);
    if (!infoBlock) {
        return false;
    }
    const scene = parseSceneFromMessage(infoBlock);
    if (!scene) {
        return false;
    }

    const nameMatch = infoBlock.match(/●\s*([^\s[【｜]+)/);
    const character = nameMatch ? nameMatch[1] : '';

    const key = `${target.fullName}|${messageIndex}|${shortHash(infoBlock)}`;
    const keys = Array.isArray(settings.enqueuedKeys) ? settings.enqueuedKeys : [];

    // 该场已经在队列里排着，就别再重复发一份一样的提示词过去
    const sceneKey = `${scene.act}-${scene.scene}`;
    if (pendingSceneKeys.has(sceneKey)) {
        return false;
    }

    if (!force && keys.includes(key)) {
        return false;
    }

    settings.enqueuedKeys = [...keys, key].slice(-300);
    saveSettingsDebounced();

    try {
        const castRefs = settings.castRefs && typeof settings.castRefs === 'object' ? settings.castRefs : {};
        const characterKey = normalizeCharacterKey(character);
        const castRef = castRefs[character]
            || castRefs[characterKey]
            || Object.entries(castRefs).find(([key]) => normalizeCharacterKey(key) === characterKey)?.[1]
            || null;

        const response = await fetch('/api/emoji-test/enqueue', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                folder: target.fullName,
                chatId: context.chatId || '',
                messageId: messageIndex,
                character,
                act: scene.act,
                scene: scene.scene,
                infoBlock,
                force: force === true,
                reference: castRef && castRef.fileName
                    ? { fileName: castRef.fileName, folder: castRef.folder || target.fullName, path: spritePathFor(castRef.folder || target.fullName, castRef.fileName) }
                    : null,
            }),
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const payload = await response.json().catch(() => null);
        if (payload && payload.deduped) {
            pendingSceneKeys.add(sceneKey);
            updateSceneButtonState();
            return false;
        }

        pendingSceneKeys.add(sceneKey);
        updateSceneButtonState();

        // 右键手动要求出图：记一笔，让定时任务跳过「同组只出两张、其余复制」的限制
        if (force) {
            rememberForceScene(target.fullName, scene.act, scene.scene);
        }

        return true;
    } catch (error) {
        console.error('EmojiTest: 写入生成任务失败', error);
        settings.enqueuedKeys = (settings.enqueuedKeys || []).filter(item => item !== key);
        saveSettingsDebounced();
        return false;
    }
}


/* ============================ 正文插图队列 ============================ */

const inlineJobInflight = new Set();

// AI 回复落地后，把正文也送一份进队列：出图后由配图链按锚点插回正文
// force = true 时跳过自动入队的开关、字数门槛、间隔与内容去重（手动补楼用）
async function enqueueInlineJob(mesid, { force = false } = {}) {
    if (!settings.inlineEnabled && !force) {
        return false;
    }

    const target = getChatTarget();
    const context = getContext();
    const messageIndex = Number.isFinite(Number(mesid)) ? Number(mesid) : (context.chat?.length ?? 1) - 1;
    const message = context.chat?.[messageIndex];

    if (!target || !message || message.is_user) {
        return false;
    }

    // 间隔：默认每楼都送，设成 3 就是每三层楼一张，避免正文被图切碎
    const interval = Math.max(1, Number(settings.inlineInterval) || 1);
    if (!force && interval > 1 && messageIndex % interval !== 0) {
        return false;
    }

    const content = extractStoryContent(message.mes);
    const minChars = Math.max(0, Number(settings.inlineMinChars) || 0);
    if (!force && content.replace(/\s/g, '').length < minChars) {
        return false;
    }

    const swipeId = Number(message.swipe_id ?? 0) || 0;
    const key = `${target.fullName}|${messageIndex}|${swipeId}|${shortHash(content)}`;
    const keys = Array.isArray(settings.enqueuedInlineKeys) ? settings.enqueuedInlineKeys : [];

    if (!force && (inlineJobInflight.has(key) || keys.includes(key))) {
        return false;
    }

    const infoBlock = extractSceneBlock(message.mes);
    const scene = infoBlock ? parseSceneFromMessage(infoBlock) : null;
    const nameMatch = infoBlock.match(/●\s*([^\s[【｜]+)/);
    const character = nameMatch ? nameMatch[1] : '';

    // 这一楼出现、并且有定妆照的角色，把图路径一并带给配图链，省得它再猜名字
    const references = [];
    try {
        const castRefs = settings.castRefs && typeof settings.castRefs === 'object' ? settings.castRefs : {};
        const haystack = `${infoBlock}\n${content}`;
        const seen = new Set();

        const pushRef = (name) => {
            if (!name || references.length >= 3 || seen.has(name)) {
                return;
            }
            const key = normalizeCharacterKey(name);
            const ref = castRefs[name]
                || Object.entries(castRefs).find(([entryName]) => normalizeCharacterKey(entryName) === key)?.[1];
            if (!ref || !ref.fileName) {
                return;
            }
            seen.add(name);
            references.push({
                name,
                folder: ref.folder || target.fullName,
                fileName: ref.fileName,
                path: spritePathFor(ref.folder || target.fullName, ref.fileName),
            });
        };

        pushRef(character);
        for (const entryName of Object.keys(castRefs)) {
            if (haystack.includes(entryName)) {
                pushRef(entryName);
            }
        }
    } catch (error) {
        console.debug('EmojiTest: 收集定妆照失败', error);
    }

    inlineJobInflight.add(key);
    settings.enqueuedInlineKeys = [...keys, key].slice(-300);
    saveSettingsDebounced();

    try {
        const response = await fetch('/api/emoji-test/enqueue-inline', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                folder: target.fullName,
                chatId: context.chatId || '',
                messageId: messageIndex,
                swipeId,
                character,
                act: scene ? scene.act : null,
                scene: scene ? scene.scene : null,
                content,
                infoBlock,
                aspect: settings.inlineAspect || '16:9',
                force: force === true,
                references,
            }),
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const payload = await response.json().catch(() => null);
        return !(payload && payload.deduped);
    } catch (error) {
        console.error('EmojiTest: 写入正文插图任务失败', error);
        settings.enqueuedInlineKeys = (settings.enqueuedInlineKeys || []).filter(item => item !== key);
        saveSettingsDebounced();
        return false;
    } finally {
        inlineJobInflight.delete(key);
    }
}

// 记录「右键强制出图」的幕场，24 小时内有效，供定时任务查用
function rememberForceScene(folder, act, scene) {
    const now = Date.now();
    const list = Array.isArray(settings.forceScenes) ? settings.forceScenes : [];

    settings.forceScenes = list
        .filter(item => item && now - Number(item.at || 0) < 24 * 60 * 60 * 1000)
        .filter(item => !(item.folder === folder && Number(item.act) === Number(act) && Number(item.scene) === Number(scene)))
        .concat([{ folder, act: Number(act), scene: Number(scene), at: now }])
        .slice(-200);

    saveSettingsDebounced();
}

function showImage(src) {
    if (!src) {
        clearDisplay();
        return;
    }

    lensPaused = false;
    hideLens();
    currentSrc = String(src);

    if (settings.displayMode === 'free') {
        $('#emoji-chat-image-holder').hide();
        $('#emoji-free-mode-image').attr('src', currentSrc);
        $('#emoji-free-mode-wrapper').show();
        updateFreeModePosition();
        updateFreeModeSize();
        applyFreeModeStyle();
    } else {
        $('#emoji-free-mode-wrapper').hide();
        $('#emoji-chat-image-holder').show();
        const image = $('#emoji-chat-image');
        image.fadeOut(80, () => {
            image.attr('src', currentSrc);
            image.fadeIn(80);
        });
    }

    updateGalleryActive();
    updateFavoriteButton();
}

// 右侧立绘左下角收藏键：按当前图片是否已收藏切换实心金星
function updateFavoriteButton() {
    const button = $('#emoji-chat-image-star');

    if (!button.length) {
        return;
    }

    const fileName = currentSrc ? fileNameFromSrc(currentSrc) : '';
    const active = fileName ? isFavorite(fileName) : false;

    button.toggleClass('is_active', active);
    button.find('i').attr('class', active ? 'fa-solid fa-star' : 'fa-regular fa-star');

    updateLikeButton();
}

// 右侧立绘左上角喜欢键：按当前图片是否已标记喜欢切换实心紫心，同时给大图镶紫边
function updateLikeButton() {
    const button = $('#emoji-chat-image-like');

    if (!button.length) {
        return;
    }

    const fileName = currentSrc ? fileNameFromSrc(currentSrc) : '';
    const active = fileName ? isLiked(fileName) : false;

    button.toggleClass('is_active', active);
    button.find('i').attr('class', active ? 'fa-solid fa-heart' : 'fa-regular fa-heart');
    $('#emoji-chat-image-holder').toggleClass('is_liked', active);
}

// 缩略图悬浮预览：固定定位的 1.5 倍大图，可越出缩略图框
function showThumbPreview(src, rect) {
    const preview = $('#emoji_test_thumb_preview');

    if (!preview.length || !src || !rect || !rect.width) {
        return;
    }

    const width = rect.width * 1.5;
    const height = rect.height * 1.5;
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    const top = Math.max(8, Math.min(rect.top + rect.height / 2 - height / 2, window.innerHeight - height - 8));

    preview.find('img').attr('src', src);
    preview.css({
        width: `${width}px`,
        height: `${height}px`,
        left: `${left}px`,
        top: `${top}px`,
    }).show();
}

function hideThumbPreview() {
    $('#emoji_test_thumb_preview').hide();
}

function clearDisplay() {
    currentSrc = '';

    lensPaused = false;
    hideLens();
    hideThumbPreview();
    $('#emoji-chat-image').attr('src', '');
    $('#emoji-free-mode-image').attr('src', '');
    $('#emoji-chat-image-holder').hide();
    $('#emoji-free-mode-wrapper').hide();
    updateGalleryActive();
    updateFavoriteButton();
}

function applyDisplayMode() {
    hideLens();
    updateFreeModeSettingsVisibility();
    updateHoverZoomVisibility();

    if (settings.displayMode === 'free') {
        $('#emoji-chat-image-holder').hide();
        if (currentSrc) {
            $('#emoji-free-mode-image').attr('src', currentSrc);
            $('#emoji-free-mode-wrapper').show();
            updateFreeModePosition();
            updateFreeModeSize();
            applyFreeModeStyle();
        } else {
            $('#emoji-free-mode-wrapper').hide();
        }
    } else {
        $('#emoji-free-mode-wrapper').hide();
        if (currentSrc) {
            $('#emoji-chat-image').attr('src', currentSrc);
            $('#emoji-chat-image-holder').show();
        } else {
            $('#emoji-chat-image-holder').hide();
        }
    }
}

async function refreshChatImages({ showLatest = false, focusBaseName = '' } = {}) {
    const target = getChatTarget();
    currentFolder = target ? target.fullName : '';

    if (!target) {
        currentImages = [];
        renderGallery();
        updateFolderInfo();
        toggleDiceButton();
        clearDisplay();
        return;
    }

    try {
        currentImages = await fetchFolderImages(target.fullName);

        // 读取期间聊天被切走了，丢弃这次结果
        if (currentFolder !== target.fullName) {
            return;
        }
    } catch (error) {
        console.error('EmojiTest: 读取聊天图片失败', error);
        currentImages = [];
    }

    renderGallery();
    updateFolderInfo();
    toggleDiceButton();

    if (showLatest) {
        if (currentImages.length) {
            showImage(currentImages[0].src);
        } else {
            clearDisplay();
        }
        return;
    }

    if (focusBaseName) {
        const uploaded = currentImages.find(x => x.baseName.toLowerCase() === focusBaseName.toLowerCase());
        if (uploaded) {
            showImage(uploaded.src);
            return;
        }
    }

    if (currentSrc && currentImages.some(x => x.src === currentSrc)) {
        updateGalleryActive();
        return;
    }

    if (currentImages.length) {
        showImage(currentImages[0].src);
    } else {
        clearDisplay();
    }
}

/* ============================ 正文插图渲染 ============================ */

let inlineRenderTimer = null;

function inlineKey(folder, mesid, swipeId) {
    return `${folder}|${Number(mesid)}|${Number(swipeId) || 0}`;
}

function captureChatSnapshot() {
    const chat = getContext()?.chat;
    chatMessageSnapshot = Array.isArray(chat) ? chat.slice() : [];
}

// oldChat / newChat 的引用对齐：返回 oldIndex -> newIndex（被删楼层为 null）；对不上返回 null
function buildMessageIdMap(oldChat, newChat) {
    if (!Array.isArray(oldChat) || !Array.isArray(newChat) || newChat.length >= oldChat.length) {
        return null;
    }

    const oldIndexByMessage = new Map();
    oldChat.forEach((message, index) => {
        if (message && typeof message === 'object') {
            oldIndexByMessage.set(message, index);
        }
    });

    const map = new Array(oldChat.length).fill(null);
    for (let newIndex = 0; newIndex < newChat.length; newIndex++) {
        const oldIndex = oldIndexByMessage.get(newChat[newIndex]);
        if (oldIndex === undefined || map[oldIndex] !== null) {
            return null;
        }
        map[oldIndex] = newIndex;
    }
    return map;
}

// 已生成的正文插图跟着楼层改到新楼号；被删楼层的登记移除，但图片文件与 meta 里的文件名不动
function remapInlineEntriesAfterDelete(folder, messageIdMap) {
    const map = settings.inlineIllustrations;
    if (!map || typeof map !== 'object') {
        return false;
    }

    const prefix = `${folder}|`;
    const next = {};
    let changed = false;

    for (const [key, entry] of Object.entries(map)) {
        if (!key.startsWith(prefix)) {
            next[key] = entry;
            continue;
        }

        const rest = key.slice(prefix.length);
        const sep = rest.indexOf('|');
        const oldMesid = sep >= 0 ? Number(rest.slice(0, sep)) : NaN;
        const swipePart = sep >= 0 ? rest.slice(sep + 1) : '0';
        const mapped = Number.isInteger(oldMesid) && oldMesid >= 0 && oldMesid < messageIdMap.length
            ? messageIdMap[oldMesid]
            : null;

        if (mapped === null || mapped === undefined) {
            changed = true;
            continue;
        }

        const newKey = inlineKey(folder, mapped, swipePart);
        next[newKey] = entry;
        if (newKey !== key) {
            changed = true;
        }
    }

    if (changed) {
        settings.inlineIllustrations = next;
    }
    return changed;
}

// 入队去重键里也带楼号，同样跟着平移/清掉
function remapDedupeListsAfterDelete(folder, messageIdMap) {
    const prefix = `${folder}|`;

    const remapKey = (key) => {
        if (typeof key !== 'string' || !key.startsWith(prefix)) {
            return key;
        }
        const parts = key.split('|');
        const oldMesid = Number(parts[1]);
        if (!Number.isInteger(oldMesid) || oldMesid < 0 || oldMesid >= messageIdMap.length) {
            return key;
        }
        const mapped = messageIdMap[oldMesid];
        if (mapped === null || mapped === undefined) {
            return null;
        }
        parts[1] = String(mapped);
        return parts.join('|');
    };

    const remapList = (list) => {
        if (!Array.isArray(list)) {
            return { list, changed: false };
        }
        let changed = false;
        const next = [];
        for (const key of list) {
            const mapped = remapKey(key);
            if (mapped === null) {
                changed = true;
                continue;
            }
            if (mapped !== key) {
                changed = true;
            }
            next.push(mapped);
        }
        return { list: next, changed };
    };

    const enqueued = remapList(settings.enqueuedKeys);
    const inline = remapList(settings.enqueuedInlineKeys);
    let changed = false;

    if (enqueued.changed) {
        settings.enqueuedKeys = enqueued.list;
        changed = true;
    }
    if (inline.changed) {
        settings.enqueuedInlineKeys = inline.list;
        changed = true;
    }
    return changed;
}

async function handleMessagesDeleted() {
    const context = getContext();
    const newChat = Array.isArray(context?.chat) ? context.chat : [];
    const oldChat = chatMessageSnapshot;
    chatMessageSnapshot = newChat.slice();
    const target = getChatTarget();
    const folder = target ? target.fullName : '';

    if (folder && oldChat.length > newChat.length) {
        const messageIdMap = buildMessageIdMap(oldChat, newChat);
        if (messageIdMap) {
            const inlineChanged = remapInlineEntriesAfterDelete(folder, messageIdMap);
            const dedupeChanged = remapDedupeListsAfterDelete(folder, messageIdMap);
            if (inlineChanged || dedupeChanged) {
                saveSettingsDebounced();
            }

            try {
                const response = await fetch('/api/emoji-test/message-deleted', {
                    method: 'POST',
                    headers: getRequestHeaders(),
                    body: JSON.stringify({ folder, messageIdMap }),
                });
                if (!response.ok) {
                    console.warn(`EmojiTest: 楼层删除同步接口失败 HTTP ${response.status}（服务端未重启时该接口不存在）`);
                }
            } catch (error) {
                console.warn('EmojiTest: 楼层删除同步请求失败', error);
            }

            await refreshQueueState();
        }
    }

    scheduleSceneDecorate();
    scheduleInlineRender(80);
}

function scheduleInlineRender(delay = 150) {
    if (inlineRenderTimer) {
        clearTimeout(inlineRenderTimer);
    }
    inlineRenderTimer = setTimeout(() => {
        inlineRenderTimer = null;
        renderInlineIllustrations();
    }, delay);
}

// 读配图链写下的结果，登记到设置里；只登记，不动聊天记录
async function refreshInlineResults({ render = true } = {}) {
    const target = getChatTarget();
    if (!target || !settings.inlineEnabled) {
        return;
    }

    const folder = target.fullName;

    try {
        const response = await fetch(
            `/api/emoji-test/inline-results?folder=${encodeURIComponent(folder)}&_=${Date.now()}`,
            {
                method: 'GET',
                headers: getRequestHeaders({ omitContentType: true }),
                cache: 'no-store',
            },
        );

        if (!response.ok) {
            return;
        }

        const data = await response.json();
        const results = Array.isArray(data?.results) ? data.results : [];

        if (!settings.inlineIllustrations || typeof settings.inlineIllustrations !== 'object') {
            settings.inlineIllustrations = {};
        }

        let changed = false;
        const chatLength = Array.isArray(getContext().chat) ? getContext().chat.length : 0;

        // 清掉已不存在楼层的插图登记（已生成的图片文件保留，只是不再显示/不串到新楼）
        if (chatLength > 0) {
            const prefix = `${folder}|`;
            for (const key of Object.keys(settings.inlineIllustrations)) {
                if (!key.startsWith(prefix)) {
                    continue;
                }
                const parts = key.slice(prefix.length).split('|');
                const mesid = Number(parts[0]);
                if (!Number.isInteger(mesid) || mesid < 0 || mesid >= chatLength) {
                    delete settings.inlineIllustrations[key];
                    changed = true;
                }
            }
        }

        for (const item of results) {
            if (!item || !item.fileName || item.missing) {
                continue;
            }
            const itemMesid = Number(item.messageId);
            if (!Number.isInteger(itemMesid) || itemMesid < 0 || (chatLength > 0 && itemMesid >= chatLength)) {
                continue;
            }
            const key = inlineKey(folder, item.messageId, item.swipeId);
            const previous = settings.inlineIllustrations[key];
            if (previous && previous.fileName === item.fileName) {
                continue;
            }
            settings.inlineIllustrations[key] = {
                id: item.id || '',
                fileName: item.fileName,
                folder: item.folder || folder,
                anchor: item.anchor || '',
                placement: item.placement ?? null,
                aspect: item.aspect || '16:9',
                at: Date.now(),
            };
            changed = true;
        }

        if (changed) {
            pruneInlineIllustrations();
            saveSettingsDebounced();
        }

        if (render) {
            scheduleInlineRender(60);
        }
    } catch (error) {
        console.debug('EmojiTest: 读取正文插图结果失败', error);
    }
}

// 设置文件里只留最近的 400 条，避免越攒越大
function pruneInlineIllustrations() {
    const map = settings.inlineIllustrations;
    const keys = Object.keys(map || {});
    if (keys.length <= 400) {
        return;
    }

    keys
        .sort((a, b) => Number(map[a]?.at || 0) - Number(map[b]?.at || 0))
        .slice(0, keys.length - 400)
        .forEach(key => delete map[key]);
}

function normalizeMatchText(value) {
    return String(value || '')
        .replace(/[\s\u3000]+/g, '')
        .replace(/[*_`~#>|]/g, '')
        .replace(/[—–-]{2,}/g, '');
}

// 能承接插图的正文块：段落、列表项、标题、引用、表格单元
function collectTextBlocks($text) {
    const blocks = [];

    $text.find('p, li, h1, h2, h3, h4, h5, h6, blockquote, td').each(function () {
        if ($(this).closest('pre, code, figure.mes_inline_illu').length) {
            return;
        }
        // 只取最内层，避免同一段被 blockquote/p 重复收集
        if ($(this).find('p, li, blockquote').length) {
            return;
        }

        const text = $(this).text().trim();
        if (!text) {
            return;
        }
        // 场景块不是正文，锚点不该落在它上面
        if (/^(●|[『【\[]?\s*第\s*[0-9零〇一二三四五六七八九十百]+\s*幕)/.test(text)) {
            return;
        }

        blocks.push(this);
    });

    if (!blocks.length) {
        $text.children().each(function () {
            if ($(this).text().trim()) {
                blocks.push(this);
            }
        });
    }

    return blocks;
}

function buildInlineFigure(entry, src, key) {
    const ratio = String(entry.aspect || '16:9').includes(':')
        ? String(entry.aspect).replace(':', ' / ')
        : '16 / 9';

    const $figure = $(`
        <figure class="mes_inline_illu" data-inline-illu="${escapeHtml(key)}">
            <div class="mes_inline_illu_frame" style="--illu-ratio: ${escapeHtml(ratio)};">
                <img alt="" loading="lazy">
            </div>
            <button class="mes_inline_illu_close" type="button" title="移除这张插图">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </figure>
    `);

    $figure.find('img')
        .attr('src', src)
        .on('load', () => $figure.addClass('loaded'))
        .on('error', () => $figure.addClass('broken'));

    return $figure;
}

// 双条件定位：锚点原句 + 段落序；都对不上就退到段落序，再不行落到最后一段
function placeInlineFigure($text, $figure, entry) {
    const blocks = collectTextBlocks($text);
    if (!blocks.length) {
        return null;
    }

    const anchorCore = normalizeMatchText(entry.anchor).slice(0, 14);
    const wanted = Number(entry.placement);
    let target = null;

    if (anchorCore) {
        let bestScore = -Infinity;
        blocks.forEach((block, index) => {
            const text = normalizeMatchText($(block).text());
            if (!text || !text.includes(anchorCore)) {
                return;
            }
            const distance = Number.isFinite(wanted) ? Math.abs(index - (wanted - 1)) : 0;
            const score = 100 - distance;
            if (score > bestScore) {
                bestScore = score;
                target = block;
            }
        });
    }

    if (!target) {
        const index = Number.isFinite(wanted) && wanted > 0
            ? Math.min(blocks.length - 1, Math.floor(wanted) - 1)
            : Math.min(blocks.length - 1, 1);
        target = blocks[Math.max(0, index)];
    }

    if (!target) {
        return null;
    }

    $(target).after($figure);
    return $figure[0];
}

// 图迟到时插入，只改 DOM 高度，不抢滚动位置：插在视口上方就把滚动条补回来
function insertKeepingScroll($text, $figure, entry) {
    const chat = $('#chat')[0] || null;
    const viewportTop = chat ? chat.getBoundingClientRect().top : 0;

    const node = placeInlineFigure($text, $figure, entry);
    if (!node) {
        return false;
    }

    // aspect-ratio 已经占好高度，所以这里量到的就是最终高度
    const height = node.offsetHeight || 0;
    const rect = node.getBoundingClientRect();

    if (height > 0 && rect.bottom < viewportTop) {
        if (chat) {
            chat.scrollTop += height;
        } else {
            window.scrollBy(0, height);
        }
    }

    return true;
}

function renderInlineIllustrations() {
    if (!settings.inlineEnabled) {
        return;
    }

    const target = getChatTarget();
    if (!target) {
        return;
    }

    const map = settings.inlineIllustrations;
    if (!map || typeof map !== 'object') {
        return;
    }

    const folder = target.fullName;

    // 这个聊天一张插图都没有、页面上也没有残留，就不用每 5 秒遍历一遍楼层
    const hasEntry = Object.keys(map).some(key => key.startsWith(`${folder}|`));
    if (!hasEntry && !$('#chat figure.mes_inline_illu').length) {
        return;
    }
    const context = getContext();

    $('#chat .mes[mesid]').each(function () {
        const $mes = $(this);
        const mesid = Number($mes.attr('mesid'));
        if (!Number.isFinite(mesid)) {
            return;
        }

        // 滑动分支以聊天数据为准，DOM 上的 swipeid 只作兜底
        const swipeId = Number(context.chat?.[mesid]?.swipe_id ?? $mes.attr('swipeid') ?? 0) || 0;
        const key = inlineKey(folder, mesid, swipeId);

        // 切了分支或换了图：先清掉不属于当前分支的插图
        $mes.find('figure.mes_inline_illu').each(function () {
            if ($(this).attr('data-inline-illu') !== key) {
                $(this).remove();
            }
        });

        const entry = map[key];
        if (!entry || !entry.fileName) {
            return;
        }

        const hasFigure = $mes.find('figure.mes_inline_illu').filter(function () {
            return $(this).attr('data-inline-illu') === key;
        }).length;
        if (hasFigure) {
            return;
        }

        const $text = $mes.find('.mes_text').first();
        if (!$text.length) {
            return;
        }

        const src = spritePathFor(entry.folder || folder, entry.fileName);
        const $figure = buildInlineFigure(entry, src, key);
        insertKeepingScroll($text, $figure, entry);
    });
}

async function trashInlineIllustration(key) {
    const entry = settings.inlineIllustrations?.[key];
    if (!entry) {
        return;
    }

    try {
        await fetch('/api/emoji-test/inline-trash', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                folder: entry.folder,
                fileName: entry.fileName,
                id: entry.id,
            }),
        });
    } catch (error) {
        console.debug('EmojiTest: 移除插图失败', error);
    }

    delete settings.inlineIllustrations[key];
    saveSettingsDebounced();
    $('figure.mes_inline_illu').filter(function () {
        return $(this).attr('data-inline-illu') === key;
    }).remove();
}

/* ============================ 文件夹监听 ============================ */

async function watchCurrentFolder() {
    if (folderWatcherBusy || document.hidden) {
        return;
    }

    const target = getChatTarget();
    if (!target || !currentFolder || currentFolder !== target.fullName) {
        return;
    }

    folderWatcherBusy = true;
    const watchingFolder = target.fullName;

    // 历史楼层是懒加载渲染的，按钮数量对不上时补挂相机按钮
    const mesCount = $('#chat .mes[mesid][is_user="false"]').length;
    const btnCount = $('#chat .emoji_test_scene_btn').length;
    if (btnCount < mesCount) {
        decorateSceneButtons();
    }

    refreshQueueState();

    // 正文插图是迟到到达的，跟文件夹监听同一个节奏去取结果
    refreshInlineResults({ render: false });
    renderInlineIllustrations();

    try {
        const latest = await fetchFolderImages(watchingFolder);

        if (currentFolder !== watchingFolder) {
            return;
        }

        const previous = currentImages;
        const added = latest.filter(item => !previous.some(old => old.src === item.src));
        const removed = previous.length !== latest.length
            || previous.some(old => !latest.some(item => item.src === old.src));

        if (!added.length && !removed) {
            return;
        }

        currentImages = latest;
        renderGallery();
        updateFolderInfo();

        // 新图只进列表，不抢右侧展示：正在看的那张保持不变，避免阅读时画面突然跳
        if (currentSrc && !latest.some(item => item.src === currentSrc)) {
            // 正在看的那张被删掉/移走了，才清空右侧，不会自动换到别的图
            clearDisplay();
        }
    } catch (error) {
        console.debug('EmojiTest: 监听聊天文件夹失败', error);
    } finally {
        folderWatcherBusy = false;
    }
}

function startFolderWatcher() {
    if (folderWatcherTimer) {
        return;
    }

    folderWatcherTimer = setInterval(watchCurrentFolder, FOLDER_WATCH_INTERVAL);

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            watchCurrentFolder();
        }
    });
}

/* ============================ 随机切换 / 上传 / 删除 ============================ */

async function switchToRandomImage() {
    const target = getChatTarget();
    if (!target) {
        return;
    }

    if (currentFolder !== target.fullName || !currentImages.length) {
        await refreshChatImages();
    }

    if (!currentImages.length) {
        return;
    }

    if (currentImages.length === 1) {
        showImage(currentImages[0].src);
        return;
    }

    const candidates = currentImages.filter(x => x.src !== currentSrc);
    const pool = candidates.length ? candidates : currentImages;
    const picked = pool[Math.floor(Math.random() * pool.length)];
    showImage(picked.src);
}

function openFilePicker() {
    if (!getChatTarget()) {
        return;
    }

    const input = $('#emoji_test_upload');
    input.val('');
    input.trigger('click');
}

async function uploadFiles(files) {
    const target = getChatTarget();
    if (!target) {
        return false;
    }

    const fileList = Array.from(files || []).filter(file => file && (!file.type || file.type.startsWith('image/')));
    if (!fileList.length) {
        return false;
    }

    let existingImages = [];
    try {
        existingImages = await fetchFolderImages(target.fullName);
    } catch (error) {
        existingImages = currentFolder === target.fullName ? currentImages : [];
    }

    const occupied = new Set(existingImages.map(x => x.baseName.toLowerCase()));
    let uploadedCount = 0;
    let lastBaseName = '';

    for (const file of fileList) {
        const baseInput = sanitizeName(withoutExtension(file.name), 80) || 'image';
        let baseName = baseInput;
        let index = 2;
        while (occupied.has(baseName.toLowerCase())) {
            baseName = `${baseInput}-${index++}`;
        }
        occupied.add(baseName.toLowerCase());

        const formData = new FormData();
        formData.append('name', target.fullName);
        formData.append('label', baseName);
        const originalName = /\.[^/.]+$/.test(file.name) ? file.name : `${file.name}.png`;
        formData.append('avatar', file, originalName);
        formData.append('spriteName', baseName);

        try {
            const response = await fetch('/api/sprites/upload', {
                method: 'POST',
                headers: getRequestHeaders({ omitContentType: true }),
                body: formData,
                cache: 'no-store',
            });

            if (!response.ok) {
                console.error('EmojiTest: 上传失败', file.name, response.status);
                continue;
            }

            uploadedCount++;
            lastBaseName = baseName;
        } catch (error) {
            console.error('EmojiTest: 上传异常', file.name, error);
        }
    }

    if (!uploadedCount) {
        return false;
    }

    await refreshChatImages({ focusBaseName: lastBaseName });
    return true;
}

async function deleteImage(baseName) {
    const target = getChatTarget();
    if (!target || !baseName) {
        return;
    }

    try {
        const response = await fetch('/api/sprites/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ name: target.fullName, spriteName: baseName }),
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const currentFileName = currentSrc ? fileNameFromSrc(currentSrc) : '';
        if (currentFileName && withoutExtension(currentFileName).toLowerCase() === baseName.toLowerCase()) {
            currentSrc = '';
        }

        await refreshChatImages();
    } catch (error) {
        console.error('EmojiTest: 删除图片失败', error);
    }
}

/* ============================ 设置面板 ============================ */

// 按「幕」分行：每行一幕，行内按场次横排，序号在最后
function groupImagesByAct() {
    const groups = new Map();

    for (const image of currentImages) {
        const scene = parseSceneFromFileName(image.baseName);
        const actKey = scene ? scene.act : -1;

        if (!groups.has(actKey)) {
            groups.set(actKey, []);
        }

        groups.get(actKey).push({
            image,
            scene: scene ? scene.scene : null,
            sequence: image.sequence || 0,
        });
    }

    const rows = [];

    for (const [actKey, items] of groups) {
        items.sort((a, b) => {
            const sa = a.scene ?? 999;
            const sb = b.scene ?? 999;
            if (sa !== sb) {
                return sa - sb;
            }
            return a.sequence - b.sequence;
        });

        rows.push({ act: actKey === -1 ? null : actKey, items });
    }

    rows.sort((a, b) => {
        if (a.act === null) {
            return 1;
        }
        if (b.act === null) {
            return -1;
        }
        return a.act - b.act;
    });

    return rows;
}

function renderGallery() {
    const list = $('#emoji_test_image_list');

    rebuildSceneMap();

    if (!list.length) {
        return;
    }

    list.empty();

    if (!currentImages.length) {
        list.append('<p style="width:100%; text-align:center; color: var(--text-secondary); margin: 10px 0;">当前聊天还没有图片</p>');
        decorateSceneButtons();
        return;
    }

    for (const row of groupImagesByAct()) {
        const rowElement = $(`
            <div class="emoji_test_act_row">
                <div class="emoji_test_act_label">${row.act === null ? '未标幕场' : `第${row.act}幕`}</div>
                <div class="emoji_test_act_scenes"></div>
            </div>
        `);
        const scenes = rowElement.find('.emoji_test_act_scenes');

        row.items.forEach((item, index) => {
            const image = item.image;
            const title = withoutExtension(image.fileName);
            const card = $(`
                <div class="expression_list_item" data-src="${escapeHtml(image.src)}" data-base="${escapeHtml(image.baseName)}" data-file="${escapeHtml(image.fileName)}" data-act="${row.act ?? ''}" data-scene="${item.scene ?? ''}" title="${escapeHtml(image.fileName)}">
                    <div class="expression_list_buttons">
                        <div class="menu_button expression_list_delete" title="删除这张图片">
                            <i class="fa-solid fa-trash"></i>
                        </div>
                    </div>
                    <div class="expression_list_title"><span>${escapeHtml(title)}</span></div>
                    <div class="expression_list_image_container">
                        <img class="expression_list_image" src="${escapeHtml(image.src)}" alt="${escapeHtml(title)}" />
                    </div>
                </div>
            `);

            if (index % 2 === 1) {
                card.addClass('emoji_test_stagger');
            }

            if (isFavorite(image.fileName)) {
                card.addClass('is_favorite');
            }

            if (isLiked(image.fileName)) {
                card.addClass('is_liked');
            }

            scenes.append(card);
        });

        list.append(rowElement);
    }

    updateGalleryActive();
    decorateSceneButtons();
}

function updateFolderInfo() {
    const target = getChatTarget();
    const pathText = $('#emoji_test_folder_path');
    const countText = $('#emoji_test_image_count');

    if (!pathText.length) {
        return;
    }

    if (!target) {
        pathText.text('（未打开聊天）');
        countText.text('');
        return;
    }

    pathText.text(`${target.parent} / ${target.chatFolder}`);
    countText.text(currentImages.length ? `共 ${currentImages.length} 张` : '暂无图片');
}

function updateFreeModeSettingsVisibility() {
    $('#emoji_test_free_mode_settings').toggle(settings.displayMode === 'free');
}

function updateHoverZoomVisibility() {
    const available = settings.displayMode === 'default';
    const enabled = available && settings.hoverZoomEnabled;

    $('#emoji_test_hover_zoom_settings').toggle(available);
    $('#emoji-chat-image-holder').toggleClass('emoji-hover-zoom', enabled);

    if (!enabled) {
        hideLens();
    }
}

function loadSettingsPanel() {
    if ($('#emoji_test_settings_panel').length > 0) {
        return;
    }

    const settingsHtml = `
        <div class="inline-drawer" id="emoji_test_settings_panel">
            <div class="inline-drawer-toggle inline-drawer-header">
                <strong>立绘显示器2.0 · 聊天图片</strong>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div id="emoji_test_no_chat" style="text-align: center; color: var(--text-secondary); padding: 8px 0;">
                    打开一个聊天后即可使用
                </div>
                <div id="emoji_test_open_chat" class="emoji_test_panel">
                    <div class="emoji_test_folder_row">
                        <label title="图片保存在「角色卡文件夹 / 当前聊天子文件夹」，每个聊天各存各的，互不影响">当前聊天的图片文件夹</label>
                        <div id="emoji_test_folder_path">（未打开聊天）</div>
                    </div>
                    <div class="emoji_test_btn_row">
                        <button id="emoji_test_upload_btn" class="emoji_test_action_button emoji_test_btn_primary" title="上传图片到当前聊天文件夹，文件名可手动写成 角色名_第X幕_第Y场_序号">
                            <i class="fa-solid fa-upload"></i>
                            <span>上传</span>
                        </button>
                        <button id="emoji_test_refresh_btn" class="emoji_test_action_button emoji_test_btn_success" title="重新读取当前聊天文件夹里的图片">
                            <i class="fa-solid fa-rotate"></i>
                            <span>刷新</span>
                        </button>
                        <button id="emoji_test_open_folder" class="emoji_test_action_button emoji_test_btn_orange" title="在资源管理器里打开当前聊天的图片文件夹">
                            <i class="fa-solid fa-folder-open"></i>
                            <span>文件夹</span>
                        </button>
                    </div>
                    <div class="emoji_test_check_row">
                        <label class="checkbox_label" for="emoji_test_auto_enqueue" title="AI 回复落地后自动抠出 InfoBlock 写入生成队列；队列由配图链定时任务消费，图片按「角色名_第X幕_第Y场_序号」存到本聊天文件夹。每个 AI 楼层右上角都有相机按钮：左键显示/轮换本场剧照，本场无图时左键显示上方最近有剧照的楼层，右键强制生成该场">
                            <input id="emoji_test_auto_enqueue" type="checkbox" />
                            <span>AI 回复后自动入队</span>
                        </label>
                        <label class="checkbox_label" for="emoji_test_dice_enabled" title="悬浮骰子：左键随机换图，右键上传图片，按住可拖动位置">
                            <input id="emoji_test_dice_enabled" type="checkbox" />
                            <span>显示悬浮骰子</span>
                        </label>
                        <label class="emoji_test_mode_label" title="默认：立绘固定在屏幕右侧随窗口自适应；自由：立绘变成可拖动、可缩放的独立小窗口">
                            <span>显示</span>
                            <select id="emoji_test_display_mode" class="margin0" title="默认：右侧立绘；自由：可拖动缩放的独立窗口">
                                <option value="default">右侧立绘</option>
                                <option value="free">自由窗口</option>
                            </select>
                        </label>
                    </div>
                    <div class="emoji_test_check_row" id="emoji_test_inline_settings">
                        <label class="checkbox_label" for="emoji_test_inline_enabled" title="AI 回复落地后，把整段正文也送一份进插图队列；配图链按横幅规格出图，出图后按锚点自动插回正文对应段落。只贴在显示层，不改动正文与聊天记录">
                            <input id="emoji_test_inline_enabled" type="checkbox" />
                            <span>正文插图入队</span>
                        </label>
                        <label class="emoji_test_mode_label" title="正文去空白后不足这个字数就不送，避免短回复也画一张">
                            <span>最短</span>
                            <input id="emoji_test_inline_min_chars" type="number" min="0" max="4000" step="50" class="margin0" title="最短正文字数">
                        </label>
                        <label class="emoji_test_mode_label" title="每 N 层楼最多一张；1 表示每楼都送，层数按楼层号取模">
                            <span>间隔</span>
                            <input id="emoji_test_inline_interval" type="number" min="1" max="10" step="1" class="margin0" title="每隔几层楼送一张">
                        </label>
                        <label class="emoji_test_mode_label" title="补齐横幅的楼层区间：从第几楼到第几楼，楼层号从 1 数起（1 就是聊天里的第一条），含两端">
                            <span>补楼</span>
                            <input id="emoji_test_inline_from" type="number" min="1" step="1" class="margin0" title="起始楼层（含）">
                            <span>→</span>
                            <input id="emoji_test_inline_to" type="number" min="1" step="1" class="margin0" title="结束楼层（含）">
                        </label>
                        <button id="emoji_test_inline_backfill" class="menu_button margin0" title="给这个区间里还没有正文插图的 AI 楼层排队；已有图、已排队、用户楼层都会跳过，单次最多 30 楼">
                            <i class="fa-solid fa-wand-magic-sparkles"></i>
                            <span>补齐区间</span>
                        </button>
                        <button id="emoji_test_build_cast" class="menu_button margin0" title="从世界书 order=135 的剧本条目里截出「第二部分 世界设定」和「第三部分 角色矩阵」，写成当前聊天文件夹下的 角色档案_定妆源.md，作为新聊天定妆的依据">
                            <i class="fa-solid fa-user-plus"></i>
                            <span>新聊天定妆</span>
                        </button>
                    </div>
                    <div class="emoji_test_check_row" id="emoji_test_hover_zoom_settings">
                        <label class="checkbox_label" for="emoji_test_hover_zoom_enabled" title="鼠标移到立绘上时放大；单击画面暂停、再单击恢复；滚轮可临时调整倍数，离开图片后恢复此处的设置值">
                            <input id="emoji_test_hover_zoom_enabled" type="checkbox" />
                            <span>悬停放大</span>
                        </label>
                        <label class="emoji_test_mode_label" title="局部镜头：圆形放大镜，直径约为图片最小边 70%；整体放大：整张图以鼠标为中心放大，画面裁在原图范围内">
                            <span>模式</span>
                            <select id="emoji_test_hover_zoom_mode" class="margin0" title="局部镜头 / 整体放大">
                                <option value="lens">局部镜头</option>
                                <option value="full">整体放大</option>
                            </select>
                        </label>
                        <label class="emoji_test_mode_label" title="悬停放大倍数 1.2–6；滚轮临时微调，离开图片后恢复此值">
                            <span>倍数</span>
                            <input id="emoji_test_hover_zoom_scale" type="number" min="1.2" max="6" step="0.1" class="margin0" title="悬停放大倍数 1.2–6">
                        </label>
                    </div>
                    <div id="emoji_test_free_mode_settings" style="display: none;">
                        <div class="emoji_test_inline_row">
                            <input id="emoji_test_free_x" type="number" placeholder="X" class="margin0" min="0" title="窗口左边距（像素）">
                            <input id="emoji_test_free_y" type="number" placeholder="Y" class="margin0" min="0" title="窗口上边距（像素）">
                            <input id="emoji_test_free_width" type="number" placeholder="宽" class="margin0" min="100" title="窗口宽度（像素）">
                            <input id="emoji_test_free_height" type="number" placeholder="高" class="margin0" min="100" title="窗口高度（像素）">
                            <button id="emoji_test_reset_position" class="menu_button margin0" title="恢复默认位置和大小">
                                <i class="fa-solid fa-rotate"></i>
                            </button>
                        </div>
                        <div class="emoji_test_inline_row">
                            <span title="自由模式下图片外框的配色与质感">风格</span>
                            <select id="emoji_test_free_mode_style" class="flex1 margin0" title="自由模式图片框风格">
                                <option value="classic">经典</option>
                                <option value="transparent">透明</option>
                                <option value="minimal">简约</option>
                                <option value="dark">深色</option>
                                <option value="neon">霓虹</option>
                                <option value="glass">玻璃</option>
                            </select>
                        </div>
                    </div>
                    <div class="emoji_test_gallery_head">
                        <span class="title_restorable" title="按幕分行：左边竖排标第几幕，右侧横排该幕各场次的剧照；点缩略图切到右侧立绘，悬浮可看全图">当前聊天的图片</span>
                        <span id="emoji_test_image_count"></span>
                    </div>
                    <div id="emoji_test_image_list"></div>
                </div>
            </div>
        </div>
    `;

    const settingsContainer = $('#extensions_settings2').length
        ? $('#extensions_settings2')
        : $('#extensions_settings');
    settingsContainer.append(settingsHtml);
    $('#emoji_test_auto_enqueue').prop('checked', settings.autoEnqueue !== false);
    $('#emoji_test_inline_enabled').prop('checked', settings.inlineEnabled !== false);
    $('#emoji_test_inline_min_chars').val(settings.inlineMinChars ?? 150);
    $('#emoji_test_inline_interval').val(settings.inlineInterval ?? 1);
    // 补楼区间默认填「最近 10 楼」，用户可以自己改成任意起止
    (function initFloorRange() {
        const total = (getContext().chat || []).length || 1;
        const saved = settings.inlineFloorRange || {};
        $('#emoji_test_inline_to').val(Math.min(total, Math.max(1, Number(saved.to) || total)));
        $('#emoji_test_inline_from').val(Math.min(total, Math.max(1, Number(saved.from) || Math.max(1, total - 9))));
    })();
    $('#emoji_test_dice_enabled').prop('checked', settings.randomSwitchBtnEnabled);
    $('#emoji_test_display_mode').val(settings.displayMode === 'free' ? 'free' : 'default');
    $('#emoji_test_free_x').val(settings.freeModePosition?.x ?? 100);
    $('#emoji_test_free_y').val(settings.freeModePosition?.y ?? 100);
    $('#emoji_test_free_width').val(settings.freeModeSize?.width ?? 320);
    $('#emoji_test_free_height').val(settings.freeModeSize?.height ?? 480);
    $('#emoji_test_free_mode_style').val(settings.freeModeStyle ?? 'classic');
    $('#emoji_test_hover_zoom_enabled').prop('checked', settings.hoverZoomEnabled !== false);
    $('#emoji_test_hover_zoom_scale').val(getHoverZoomScale());
    $('#emoji_test_hover_zoom_mode').val(getHoverZoomMode());

    updateFreeModeSettingsVisibility();
    updateHoverZoomVisibility();
    updateFolderInfo();
    renderGallery();

    $('#emoji_test_upload_btn').on('click', () => openFilePicker());
    $('#emoji_test_refresh_btn').on('click', async () => {
        await refreshChatImages();
    });
    $('#emoji_test_open_folder').on('click', () => openChatFolder());

    $('#emoji_test_auto_enqueue').on('change', () => {
        settings.autoEnqueue = $('#emoji_test_auto_enqueue').is(':checked');
        saveSettingsDebounced();
    });

    $('#emoji_test_inline_enabled').on('change', () => {
        settings.inlineEnabled = $('#emoji_test_inline_enabled').is(':checked');
        saveSettingsDebounced();
        if (settings.inlineEnabled) {
            refreshInlineResults();
        }
    });

    $('#emoji_test_inline_min_chars').on('change', () => {
        settings.inlineMinChars = Math.max(0, parseInt($('#emoji_test_inline_min_chars').val(), 10) || 0);
        saveSettingsDebounced();
    });

    $('#emoji_test_inline_interval').on('change', () => {
        settings.inlineInterval = Math.min(10, Math.max(1, parseInt($('#emoji_test_inline_interval').val(), 10) || 1));
        saveSettingsDebounced();
    });

    // 记住上次用的补楼区间
    $('#emoji_test_inline_from, #emoji_test_inline_to').on('change', () => {
        settings.inlineFloorRange = {
            from: Math.max(1, parseInt($('#emoji_test_inline_from').val(), 10) || 1),
            to: Math.max(1, parseInt($('#emoji_test_inline_to').val(), 10) || 1),
        };
        saveSettingsDebounced();
    });

    // 补楼：按楼层区间给还没插图的楼层排队（楼层号从 1 数，含两端）
    $('#emoji_test_inline_backfill').on('click', async function () {
        const button = $(this);
        const label = button.find('span');
        if (button.data('busy')) {
            return;
        }

        const target = getChatTarget();
        if (!target) {
            return;
        }

        const context = getContext();
        const chat = context.chat || [];
        if (!chat.length) {
            return;
        }

        const total = chat.length;
        const rawFrom = parseInt($('#emoji_test_inline_from').val(), 10);
        const rawTo = parseInt($('#emoji_test_inline_to').val(), 10);
        let from = Number.isFinite(rawFrom) ? rawFrom : 1;
        let to = Number.isFinite(rawTo) ? rawTo : total;
        if (from > to) {
            [from, to] = [to, from];
        }
        from = Math.min(total, Math.max(1, from));
        to = Math.min(total, Math.max(1, to));
        $('#emoji_test_inline_from').val(from);
        $('#emoji_test_inline_to').val(to);

        button.data('busy', true).prop('disabled', true);
        label.text('排队中…');

        const map = settings.inlineIllustrations || {};
        const limit = 30;
        let queued = 0;
        let skipped = 0;

        for (let floor = from; floor <= to && queued < limit; floor++) {
            const mesid = floor - 1;
            const message = chat[mesid];
            if (!message || message.is_user) {
                continue;
            }

            const swipeId = Number(message.swipe_id ?? 0) || 0;
            const entry = map[inlineKey(target.fullName, mesid, swipeId)];
            if (entry && entry.fileName) {
                skipped++;
                continue;
            }
            if (pendingInlineMsgIds.has(mesid)) {
                skipped++;
                continue;
            }

            if (await enqueueInlineJob(mesid, { force: true })) {
                queued++;
            } else {
                skipped++;
            }
        }

        button.removeData('busy').prop('disabled', false);
        label.text(queued ? `已排 ${queued} 楼` : '没有可补的楼');
        setTimeout(() => label.text('补齐区间'), 2600);

        if (queued && typeof toastr !== 'undefined') {
            toastr.info(`${from}–${to} 楼：新排 ${queued} 个横幅，跳过 ${skipped} 楼`, '正文插图');
        }

        await refreshQueueState();
    });

    // 新聊天定妆：把世界书 order=135 剧本条目的世界设定与角色矩阵截成档案源
    $('#emoji_test_build_cast').on('click', async function () {
        const button = $(this);
        const label = button.find('span');
        if (button.data('busy')) {
            return;
        }

        const target = getChatTarget();
        if (!target) {
            if (typeof toastr !== 'undefined') {
                toastr.warning('先打开一个聊天', '新聊天定妆');
            }
            return;
        }

        button.data('busy', true).prop('disabled', true);
        label.text('读取世界书…');

        try {
            const context = typeof getContext === 'function' ? getContext() : {};
            const characterId = context?.characterId;
            const boundWorld = context?.characters?.[characterId]?.data?.extensions?.world
                || context?.world_info?.globalSelect
                || '';

            const url = `/api/emoji-test/cast-sources${boundWorld ? `?world=${encodeURIComponent(boundWorld)}` : ''}`;
            const response = await fetch(url);
            const data = await response.json().catch(() => ({}));

            if (!response.ok || !data.success) {
                throw new Error(data.message || `HTTP ${response.status}`);
            }

            const sources = Array.isArray(data.sources) ? data.sources : [];
            if (!sources.length) {
                throw new Error(boundWorld
                    ? `世界书「${boundWorld}」里没有 order=135 且含角色矩阵的条目`
                    : '所有世界书里都没有 order=135 且含角色矩阵的条目');
            }

            if (sources.length === 1) {
                await buildCastArchive(target.fullName, sources[0]);
            } else {
                showCastSourcePicker(sources, target.fullName);
            }
        } catch (error) {
            console.warn('[emoji-test] 读取剧本条目失败', error);
            if (typeof toastr !== 'undefined') {
                toastr.warning(error.message, '新聊天定妆', { timeOut: 5000 });
            }
        } finally {
            button.removeData('busy').prop('disabled', false);
            label.text('新聊天定妆');
        }
    });

    $('#emoji_test_dice_enabled').on('change', () => {
        settings.randomSwitchBtnEnabled = $('#emoji_test_dice_enabled').is(':checked');
        saveSettingsDebounced();
        toggleDiceButton();
    });

    $('#emoji_test_display_mode').on('change', () => {
        settings.displayMode = $('#emoji_test_display_mode').val() === 'free' ? 'free' : 'default';
        saveSettingsDebounced();
        applyDisplayMode();
        updateFreeModeSettingsVisibility();
        updateHoverZoomVisibility();
    });

    $('#emoji_test_free_x, #emoji_test_free_y').on('change', () => {
        settings.freeModePosition = {
            x: Math.max(0, parseInt($('#emoji_test_free_x').val()) || 0),
            y: Math.max(0, parseInt($('#emoji_test_free_y').val()) || 0),
        };
        updateFreeModePosition();
        saveSettingsDebounced();
    });

    $('#emoji_test_free_width, #emoji_test_free_height').on('change', () => {
        settings.freeModeSize = {
            width: Math.max(100, parseInt($('#emoji_test_free_width').val()) || 320),
            height: Math.max(100, parseInt($('#emoji_test_free_height').val()) || 480),
        };
        updateFreeModeSize();
        saveSettingsDebounced();
    });

    $('#emoji_test_reset_position').on('click', () => {
        settings.freeModePosition = { x: 100, y: 100 };
        settings.freeModeSize = { width: 320, height: 480 };
        $('#emoji_test_free_x').val(100);
        $('#emoji_test_free_y').val(100);
        $('#emoji_test_free_width').val(320);
        $('#emoji_test_free_height').val(480);
        updateFreeModePosition();
        updateFreeModeSize();
        saveSettingsDebounced();
    });

    $('#emoji_test_free_mode_style').on('change', () => {
        settings.freeModeStyle = $('#emoji_test_free_mode_style').val() || 'classic';
        applyFreeModeStyle();
        saveSettingsDebounced();
    });

    $('#emoji_test_hover_zoom_enabled').on('change', () => {
        settings.hoverZoomEnabled = $('#emoji_test_hover_zoom_enabled').is(':checked');
        saveSettingsDebounced();
        updateHoverZoomVisibility();
    });

    $('#emoji_test_hover_zoom_mode').on('change', () => {
        settings.hoverZoomMode = $('#emoji_test_hover_zoom_mode').val() === 'full' ? 'full' : 'lens';
        saveSettingsDebounced();
        hideLens();
    });

    // 输入时即时生效，失焦时再规整数值并保存
    $('#emoji_test_hover_zoom_scale').on('input', () => {
        const value = Number($('#emoji_test_hover_zoom_scale').val());
        if (Number.isFinite(value) && value >= 1.2 && value <= 6) {
            settings.hoverZoomScale = value;
            hideLens();
        }
    });

    $('#emoji_test_hover_zoom_scale').on('change', () => {
        const value = Number($('#emoji_test_hover_zoom_scale').val());
        const clamped = Math.min(6, Math.max(1.2, Number.isFinite(value) ? value : 2));
        settings.hoverZoomScale = Math.round(clamped * 10) / 10;
        $('#emoji_test_hover_zoom_scale').val(settings.hoverZoomScale);
        saveSettingsDebounced();
        hideLens();
    });

    // 缩略图悬浮：1.5 倍大图预览，可越出缩略图框看到完整照片
    $(document).on('mouseenter', '#emoji_test_image_list .expression_list_item', function () {
        showThumbPreview($(this).attr('data-src'), this.getBoundingClientRect());
    });
    $(document).on('mouseleave', '#emoji_test_image_list .expression_list_item', hideThumbPreview);
    // 悬浮预览盖住了缩略图，把鼠标移到左上角删除键时先收起预览，让按钮露出来
    $(document).on('mouseenter', '#emoji_test_image_list .expression_list_delete', hideThumbPreview);
    $(document).on('mousedown', '#emoji_test_image_list .expression_list_delete', function (event) {
        event.stopPropagation();
        hideThumbPreview();
    });
    $(document).on('scroll', '#emoji_test_image_list', hideThumbPreview);

    $(document).on('click', '#emoji_test_image_list .expression_list_item', function (event) {
        if ($(event.target).closest('.expression_list_delete').length) {
            return;
        }
        hideThumbPreview();
        const src = $(this).attr('data-src');
        if (src) {
            showImage(src);
        }
    });

    $(document).on('click', '#emoji_test_image_list .expression_list_delete', async function (event) {
        event.preventDefault();
        event.stopPropagation();
        const item = $(this).closest('.expression_list_item');
        const baseName = item.attr('data-base');
        if (baseName) {
            await trashImageByName(baseName);
        }
    });
}

// 右侧立绘左下角收藏键：点一下收藏/取消，缩略图同步金边
function toggleCurrentFavorite() {
    if (!currentSrc) {
        return;
    }

    const fileName = fileNameFromSrc(currentSrc);
    if (!fileName) {
        return;
    }

    const next = !isFavorite(fileName);
    setFavorite(fileName, next);

    const item = $(`#emoji_test_image_list .expression_list_item[data-file="${fileName.replace(/"/g, '\\"')}"]`);
    item.toggleClass('is_favorite', next);

    updateFavoriteButton();
}

// 右侧立绘左上角喜欢键：点一下标记/取消喜欢，缩略图同步紫边；不动定妆参考
function toggleCurrentLike() {
    if (!currentSrc) {
        return;
    }

    const fileName = fileNameFromSrc(currentSrc);
    if (!fileName) {
        return;
    }

    const next = !isLiked(fileName);
    setLiked(fileName, next);

    const item = $(`#emoji_test_image_list .expression_list_item[data-file="${fileName.replace(/"/g, '\\"')}"]`);
    item.toggleClass('is_liked', next);

    updateLikeButton();
}

// 左上角隐藏键：把当前这张图裁成 2:3 头像，写回角色卡
async function applyCurrentImageAsAvatar() {
    const context = getContext();
    const button = $('#emoji-chat-image-avatar');

    if (!currentSrc) {
        return false;
    }

    const character = context?.characters?.[context.characterId];
    const avatarKey = character?.avatar;

    if (!avatarKey) {
        // 群聊或没有选中角色卡时不动，避免写错卡
        console.warn('EmojiTest: 当前不是单人聊天，无法设置角色卡头像');
        button.addClass('is_error');
        setTimeout(() => button.removeClass('is_error'), 900);
        return false;
    }

    try {
        button.addClass('is_busy');

        // 不裁剪、不缩放，原图直传；酒馆显示头像时自己会按原图比例取合适区域
        const sourceBlob = await (await fetch(currentSrc, { cache: 'no-store' })).blob();

        const formData = new FormData();
        formData.append('avatar', sourceBlob, 'avatar.png');
        formData.append('avatar_url', avatarKey);

        const response = await fetch('/api/characters/edit-avatar', {
            method: 'POST',
            headers: getRequestHeaders({ omitContentType: true }),
            body: formData,
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status} ${await response.text().catch(() => '')}`);
        }

        await refreshAvatarCache(avatarKey);

        button.addClass('is_done');
        setTimeout(() => button.removeClass('is_done'), 1200);
        return true;
    } catch (error) {
        console.warn('EmojiTest: 设置角色卡头像失败', error);
        button.addClass('is_error');
        setTimeout(() => button.removeClass('is_error'), 900);
        return false;
    } finally {
        button.removeClass('is_busy');
    }
}

// 头像换了之后，本地缩略图与页面上所有用到该头像的 img 都要重新拉一次
async function refreshAvatarCache(avatarKey) {
    const thumbUrl = `/thumbnail?type=avatar&file=${encodeURIComponent(avatarKey)}`;

    await fetch(thumbUrl, { method: 'GET', cache: 'reload' }).catch(() => {});
    await fetch(`/characters/${encodeURIComponent(avatarKey)}`, { method: 'GET', cache: 'reload' }).catch(() => {});

    document.querySelectorAll('img').forEach((img) => {
        const src = img.getAttribute('src') || '';
        if (src.startsWith(thumbUrl) || src.startsWith(`/characters/${avatarKey}`)) {
            const original = img.src;
            img.src = '';
            img.src = original;
        }
    });
}

async function openChatFolder() {
    const target = getChatTarget();
    if (!target) {
        return;
    }

    try {
        const response = await fetch(
            `/api/emoji-test/open-folder?name=${encodeURIComponent(target.fullName)}`,
            {
                method: 'POST',
                headers: getRequestHeaders(),
            },
        );

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
    } catch (error) {
        console.error('EmojiTest: 打开文件夹失败', error);
    }
}

/* ============================ DOM 元素 ============================ */

function addElements() {
    if (!$('#emoji-chat-image-holder').length) {
        $('body').append(`
            <div id="emoji-chat-image-holder" class="expression-holder" style="display: none; position: fixed; z-index: 3;">
                <img id="emoji-chat-image" class="expression" alt="" />
                <div id="emoji-chat-image-lens" style="display: none; position: absolute; pointer-events: none; z-index: 5; border-radius: 50%; overflow: hidden; background-repeat: no-repeat; background-color: #111; box-sizing: border-box; box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.85), 0 0 0 3px rgba(0, 0, 0, 0.45), 0 8px 20px rgba(0, 0, 0, 0.5);"></div>
                <div id="emoji-chat-image-close" class="expression-image-close" title="关闭并清除当前图片">
                    <i class="fa-solid fa-circle-xmark"></i>
                </div>
                <div id="emoji-chat-image-like" class="expression-image-like" title="喜欢这张（设置面板里镶紫边）">
                    <i class="fa-regular fa-heart"></i>
                </div>
                <div id="emoji-chat-image-avatar" class="expression-image-avatar" title="把这张设为角色卡头像">
                    <i class="fa-solid fa-image-portrait"></i>
                </div>
                <div id="emoji-chat-image-star" class="expression-image-star" title="收藏这张（设置面板里显示金边）">
                    <i class="fa-regular fa-star"></i>
                </div>
                <div id="emoji-chat-image-trash" class="expression-image-trash" title="删除这张（移到 _trash 回收目录）">
                    <i class="fa-solid fa-trash"></i>
                </div>
            </div>
        `);
    }

    if (!$('#emoji_test_thumb_preview').length) {
        $('body').append(`
            <div id="emoji_test_thumb_preview">
                <img alt="" />
            </div>
        `);
    }

    if (!$('#emoji-free-mode-wrapper').length) {
        $('body').append(`
            <div id="emoji-free-mode-wrapper" style="display: none; position: fixed; z-index: 1000; padding: 0; margin: 0;">
                <div id="emoji-free-mode-container" style="position: absolute; width: 320px; height: 480px; background: rgba(0,0,0,0.1); border: 2px solid #4CAF50; border-radius: 8px; cursor: move; overflow: hidden; padding: 0; margin: 0;">
                    <div class="emoji-free-mode-drag-handle" style="position: absolute; top: 0; left: 0; right: 0; height: 24px; background: #4CAF50; cursor: move; display: flex; align-items: center; justify-content: space-between; border-top-left-radius: 6px; border-top-right-radius: 6px; z-index: 2; padding: 0 8px;">
                        <span style="color: white; font-size: 12px; font-weight: bold;">📌</span>
                        <div id="emoji-free-mode-lock-btn" title="锁定/解锁" style="color: white; font-size: 14px; cursor: pointer;">🔓</div>
                    </div>
                    <img id="emoji-free-mode-image" style="width: 100%; height: calc(100% - 24px); object-fit: contain; position: absolute; top: 24px; left: 0; right: 0;" />
                    <div class="emoji-free-mode-resize-handle" style="position: absolute; bottom: 0; right: 0; width: 24px; height: 24px; background: #2E7D32; cursor: nwse-resize; border-bottom-right-radius: 6px; display: flex; align-items: center; justify-content: center; z-index: 2;">
                        <span style="color: white; font-size: 14px;">↘</span>
                    </div>
                </div>
            </div>
        `);
    }

    if (!$('#emoji-random-switch-btn').length) {
        $('body').append(`
            <div id="emoji-random-switch-btn" style="display: none; position: fixed; z-index: 999; width: 48px; height: 48px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 50%; box-shadow: 0 4px 15px rgba(102, 126, 234, 0.4); cursor: move; align-items: center; justify-content: center; font-size: 24px; color: white; user-select: none; transition: transform 0.2s ease, box-shadow 0.2s ease;" title="左键：随机切换图片｜右键：上传图片">
                🎲
            </div>
        `);
    }

    if (!$('#emoji_test_upload').length) {
        $('body').append(`
            <form>
                <input type="file" id="emoji_test_upload" name="emoji_test_upload" accept="image/*" multiple hidden>
            </form>
        `);
    }

    $('#emoji-chat-image-close').on('click', closeExpressionImage);

    // 右下角隐藏的删除按钮：鼠标移上去才显形，点了把图移到 _trash 回收目录
    $('#emoji-chat-image-trash').on('click', trashCurrentImage);

    // 左上角隐藏的「设为角色卡头像」，左下角隐藏的「收藏」
    $('#emoji-chat-image-avatar').on('click', function (event) {
        event.stopPropagation();
        applyCurrentImageAsAvatar();
    });
    $('#emoji-chat-image-star').on('click', function (event) {
        event.stopPropagation();
        toggleCurrentFavorite();
    });
    $('#emoji-chat-image-like').on('click', function (event) {
        event.stopPropagation();
        toggleCurrentLike();
    });

    $('#emoji-chat-image-holder')
        .on('mouseenter', () => { isMouseOverExpression = true; })
        .on('mouseleave', () => { isMouseOverExpression = false; });

    $('#emoji-free-mode-container')
        .on('mouseenter', () => { isMouseOverExpression = true; })
        .on('mouseleave', () => { isMouseOverExpression = false; });

    $('#emoji_test_upload').on('change', async function () {
        const files = Array.from(this.files || []);
        this.value = '';
        if (files.length) {
            await uploadFiles(files);
        }
    });
}

function closeExpressionImage(event) {
    if (event) {
        event.stopPropagation();
    }
    clearDisplay();
}

// 把指定图片移到聊天文件夹下的 _trash 目录，列表与右侧随即不再显示
// 若服务端还没重启、/trash 路由不存在（404/405），退回老接口 /api/sprites/delete 直接删文件，保证按钮一定有效
async function trashImageByName(baseName) {
    const target = getChatTarget();

    if (!target || !baseName) {
        return false;
    }

    const payload = { name: target.fullName, spriteName: baseName };
    let response = null;
    let trashed = false;

    try {
        response = await fetch('/api/emoji-test/trash', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(payload),
        });

        if (response.ok) {
            trashed = true;
        } else if (response.status === 404 || response.status === 405) {
            // 旧进程没有这个路由，退到 sprites/delete（直接删，不进 _trash）
            console.warn('EmojiTest: /trash 不可用（服务端未重启），改用 /api/sprites/delete');
            response = await fetch('/api/sprites/delete', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify(payload),
            });
        }

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
    } catch (error) {
        console.error('EmojiTest: 删除图片失败', error);
        hideThumbPreview();
        return false;
    }

    hideThumbPreview();

    if (currentSrc && withoutExtension(fileNameFromSrc(currentSrc)).toLowerCase() === baseName.toLowerCase()) {
        currentSrc = '';
        clearDisplay();
    }

    // 先在界面里立刻拿掉这张，不用等下一次轮询
    $(`#emoji_test_image_list .expression_list_item[data-base="${baseName.replace(/"/g, '\\"')}"]`).remove();

    await refreshChatImages();
    return trashed;
}

async function trashCurrentImage(event) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }

    const baseName = currentSrc ? withoutExtension(fileNameFromSrc(currentSrc)) : '';
    if (!baseName) {
        return;
    }

    await trashImageByName(baseName);
}

/* ============================ 悬浮骰子 ============================ */

function applyDicePosition() {
    const position = settings.randomSwitchBtnPosition || { x: 200, y: 200 };
    const maxX = Math.max(0, window.innerWidth - 48);
    const maxY = Math.max(0, window.innerHeight - 48);
    const x = Math.min(Math.max(0, Number(position.x) || 0), maxX);
    const y = Math.min(Math.max(0, Number(position.y) || 0), maxY);

    $('#emoji-random-switch-btn').css({
        left: `${x}px`,
        top: `${y}px`,
    });
}

function toggleDiceButton() {
    const button = $('#emoji-random-switch-btn');
    const target = getChatTarget();

    if (settings.enabled && settings.randomSwitchBtnEnabled && target) {
        button.css('display', 'flex').show();
        applyDicePosition();
    } else {
        button.hide();
    }
}

function initializeDiceButton() {
    if (diceInitialized) {
        return;
    }
    diceInitialized = true;

    const button = $('#emoji-random-switch-btn');
    let isDragging = false;
    let moved = false;
    let suppressClick = false;
    let startX = 0;
    let startY = 0;
    let startButtonX = 0;
    let startButtonY = 0;

    const getPosition = () => ({
        x: Number(settings.randomSwitchBtnPosition?.x ?? 200),
        y: Number(settings.randomSwitchBtnPosition?.y ?? 200),
    });

    button.on('mousedown', (event) => {
        if (event.button !== 0) {
            return;
        }

        isDragging = true;
        moved = false;
        startX = event.clientX;
        startY = event.clientY;
        const position = getPosition();
        startButtonX = position.x;
        startButtonY = position.y;
        button.css('transform', 'scale(1.1)');
        event.preventDefault();
        event.stopPropagation();
    });

    $(document).on('mousemove', (event) => {
        if (!isDragging) {
            return;
        }

        const deltaX = event.clientX - startX;
        const deltaY = event.clientY - startY;

        if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) {
            moved = true;
        }

        const newX = Math.max(0, Math.min(window.innerWidth - 48, startButtonX + deltaX));
        const newY = Math.max(0, Math.min(window.innerHeight - 48, startButtonY + deltaY));
        button.css({ left: `${newX}px`, top: `${newY}px` });
    });

    $(document).on('mouseup', () => {
        if (!isDragging) {
            return;
        }

        isDragging = false;
        suppressClick = moved;

        if (moved) {
            settings.randomSwitchBtnPosition = {
                x: parseInt(button.css('left')) || 0,
                y: parseInt(button.css('top')) || 0,
            };
            saveSettingsDebounced();

            setTimeout(() => {
                suppressClick = false;
            }, 300);
        }

        button.css('transform', 'scale(1)');
    });

    button.on('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();

        if (suppressClick) {
            suppressClick = false;
            return;
        }

        await switchToRandomImage();
    });

    // 右键：打开上传图片的界面
    button.on('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openFilePicker();
    });

    button.on('mouseenter', () => {
        if (!isDragging) {
            button.css('transform', 'scale(1.15)');
        }
    });

    button.on('mouseleave', () => {
        if (!isDragging) {
            button.css('transform', 'scale(1)');
        }
    });
}

/* ============================ 自由模式 ============================ */

function initializeFreeModeDrag() {
    const container = $('#emoji-free-mode-container');
    if (!container.length || container.data('drag-ready')) {
        return;
    }
    container.data('drag-ready', true);

    const wrapper = $('#emoji-free-mode-wrapper');
    const dragHandle = $('.emoji-free-mode-drag-handle');
    const resizeHandle = $('.emoji-free-mode-resize-handle');
    const lockButton = $('#emoji-free-mode-lock-btn');

    let isDragging = false;
    let isResizing = false;
    let startX = 0;
    let startY = 0;
    let startWidth = 0;
    let startHeight = 0;

    const updateLockState = () => {
        if (settings.freeModeLocked) {
            lockButton.text('🔒');
            wrapper.css('z-index', '1');
            dragHandle.css('cursor', 'default');
            resizeHandle.css('cursor', 'default');
            container.css('cursor', 'default');
            container.css('border-color', '#888');
        } else {
            lockButton.text('🔓');
            wrapper.css('z-index', '1000');
            dragHandle.css('cursor', 'move');
            resizeHandle.css('cursor', 'nwse-resize');
            container.css('cursor', 'move');
            container.css('border-color', '#4CAF50');
        }
    };

    const startDrag = (event) => {
        if (settings.freeModeLocked) {
            return;
        }
        isDragging = true;
        isResizing = false;
        startX = event.clientX - settings.freeModePosition.x;
        startY = event.clientY - settings.freeModePosition.y;
        event.preventDefault();
        event.stopPropagation();
    };

    const startResize = (event) => {
        if (settings.freeModeLocked) {
            return;
        }
        isResizing = true;
        isDragging = false;
        startX = event.clientX;
        startY = event.clientY;
        startWidth = settings.freeModeSize.width;
        startHeight = settings.freeModeSize.height;
        event.preventDefault();
        event.stopPropagation();
    };

    dragHandle.on('mousedown', startDrag);

    container.on('mousedown', (event) => {
        if (settings.freeModeLocked) {
            return;
        }
        if (!$(event.target).closest('.emoji-free-mode-drag-handle').length &&
            !$(event.target).closest('.emoji-free-mode-resize-handle').length &&
            !$(event.target).closest('#emoji-free-mode-lock-btn').length) {
            startDrag(event);
        }
    });

    resizeHandle.on('mousedown', startResize);

    lockButton.on('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        settings.freeModeLocked = !settings.freeModeLocked;
        updateLockState();
        saveSettingsDebounced();
    });

    $(document).on('mousemove', (event) => {
        if (isDragging) {
            settings.freeModePosition = {
                x: event.clientX - startX,
                y: event.clientY - startY,
            };
            $('#emoji_test_free_x').val(Math.round(settings.freeModePosition.x));
            $('#emoji_test_free_y').val(Math.round(settings.freeModePosition.y));
            updateFreeModePosition();
        }

        if (isResizing) {
            settings.freeModeSize = {
                width: Math.max(100, startWidth + event.clientX - startX),
                height: Math.max(100, startHeight + event.clientY - startY),
            };
            $('#emoji_test_free_width').val(Math.round(settings.freeModeSize.width));
            $('#emoji_test_free_height').val(Math.round(settings.freeModeSize.height));
            updateFreeModeSize();
        }
    });

    $(document).on('mouseup', () => {
        if (isDragging || isResizing) {
            saveSettingsDebounced();
        }
        isDragging = false;
        isResizing = false;
    });

    updateLockState();
}

function updateFreeModePosition() {
    const wrapper = $('#emoji-free-mode-wrapper');
    const container = $('#emoji-free-mode-container');

    wrapper.css({
        left: `${settings.freeModePosition.x}px`,
        top: `${settings.freeModePosition.y}px`,
    });

    container.css({ left: '0px', top: '0px' });
}

function updateFreeModeSize() {
    const wrapper = $('#emoji-free-mode-wrapper');
    const container = $('#emoji-free-mode-container');
    const image = $('#emoji-free-mode-image');

    wrapper.css({
        width: `${settings.freeModeSize.width}px`,
        height: `${settings.freeModeSize.height}px`,
        padding: '0px',
        margin: '0px',
    });

    container.css({
        width: `${settings.freeModeSize.width}px`,
        height: `${settings.freeModeSize.height}px`,
    });

    image.css({
        width: '100%',
        height: `${Math.max(0, settings.freeModeSize.height - 24)}px`,
        objectFit: 'contain',
    });
}

function applyFreeModeStyle() {
    const style = FREE_MODE_STYLES[settings.freeModeStyle] || FREE_MODE_STYLES.classic;
    const container = $('#emoji-free-mode-container');
    const dragHandle = $('.emoji-free-mode-drag-handle');
    const resizeHandle = $('.emoji-free-mode-resize-handle');

    container.css({
        background: style.container.background,
        border: style.container.border,
        borderRadius: style.container.borderRadius,
        boxShadow: style.container.boxShadow,
        backdropFilter: style.container.backdropFilter || 'none',
    });

    dragHandle.css({ background: style.dragHandle.background });
    resizeHandle.css({ background: style.resizeHandle.background });
}

/* ============================ 事件 ============================ */

async function updateSettingsVisibility() {
    const target = getChatTarget();

    if (target) {
        $('#emoji_test_no_chat').hide();
        $('#emoji_test_open_chat').show();
    } else {
        $('#emoji_test_no_chat').show();
        $('#emoji_test_open_chat').hide();
    }

    updateFolderInfo();
}

async function handleChatChanged() {
    currentSrc = '';
    currentImages = [];
    currentFolder = '';
    sceneImageMap = new Map();
    pendingSceneKeys = new Set();

    $('.emoji_test_scene_btn').remove();

    clearDisplay();
    renderGallery();
    await updateSettingsVisibility();

    const target = getChatTarget();
    if (!target) {
        toggleDiceButton();
        return;
    }

    // 打开聊天时，自动显示该聊天文件夹里最新的一张图片
    await refreshChatImages({ showLatest: true });
    await refreshQueueState();

    // 换聊天后把已有插图重新贴回正文
    await refreshInlineResults({ render: false });
    scheduleInlineRender(120);
}

function registerEventListeners() {
    eventSource.on(event_types.APP_READY, async () => {
        await handleChatChanged();
    });

    eventSource.on(event_types.CHAT_CHANGED, async () => {
        await handleChatChanged();
    });

    eventSource.on(event_types.MESSAGE_RECEIVED, (mesid) => {
        captureChatSnapshot();
        scheduleSceneDecorate();
        setTimeout(() => enqueueSceneJob(mesid), 300);
        // 正文也送一份进插图队列，晚一点发，避开剧照那条链
        setTimeout(() => enqueueInlineJob(mesid), 1200);
    });

    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, () => {
        captureChatSnapshot();
        scheduleSceneDecorate();
        scheduleInlineRender(200);
    });

    // 用户楼层、编辑、滑动切换都会改变 chat 数组/对象，及时刷新删楼对齐用的快照
    for (const type of [
        event_types.MESSAGE_SENT,
        event_types.USER_MESSAGE_RENDERED,
        event_types.MESSAGE_EDITED,
        event_types.MESSAGE_UPDATED,
        event_types.MESSAGE_SWIPED,
        event_types.MESSAGE_SWIPE_DELETED,
        event_types.GENERATION_ENDED,
        event_types.MORE_MESSAGES_LOADED,
    ]) {
        if (type) {
            eventSource.on(type, () => captureChatSnapshot());
        }
    }

    // 切滑动分支、重新渲染、编辑消息后，插图要跟着重贴
    eventSource.on(event_types.MESSAGE_SWIPED, () => {
        scheduleInlineRender(120);
    });

    eventSource.on(event_types.MESSAGE_UPDATED, () => {
        scheduleInlineRender(200);
    });

    // 楼层被删：已生成的图片保留；被删楼层的待生成队列任务取消；幸存楼层的楼号与插图登记跟着平移
    eventSource.on(event_types.MESSAGE_DELETED, () => {
        handleMessagesDeleted();
    });

    $(document).on('click', '.mes_inline_illu_frame img', function (event) {
        event.preventDefault();
        const src = $(this).attr('src');
        if (src) {
            showImage(src);
        }
    });

    $(document).on('click', '.mes_inline_illu_close', function (event) {
        event.preventDefault();
        event.stopPropagation();
        const key = $(this).closest('figure.mes_inline_illu').attr('data-inline-illu');
        if (key) {
            trashInlineIllustration(key);
        }
    });

    // 消息头的相机按钮：左键显示本场最新一张 / 再点轮换；本场没图时显示上方最近一个有剧照楼层的图，右键生图
    $(document).on('click', '.emoji_test_scene_btn', function (event) {
        event.preventDefault();
        event.stopPropagation();

        const button = $(this);
        const key = button.attr('data-scene-key');
        let images = key ? (sceneImageMap.get(key) || []) : [];

        // 本场没有剧照：往上就近借最近一个有剧照的楼层（第10层没图 → 依次找第9、8、7…层）
        if (!images.length) {
            const mesid = Number(button.attr('data-mesid'));
            if (!Number.isFinite(mesid)) {
                return;
            }
            const nearby = findNearestEarlierSceneImages(mesid);
            if (!nearby) {
                return;
            }
            images = nearby.images;
        }

        const currentIndex = images.findIndex(image => image.src === currentSrc);
        const nextIndex = currentIndex >= 0
            ? (currentIndex + 1) % images.length
            : images.length - 1;

        showImage(images[nextIndex].src);
    });

    $(document).on('keydown', (event) => {
        if (event.key === 'Escape' && isMouseOverExpression) {
            closeExpressionImage(event);
        }
    });
}

// 老收藏（2.3.0 之前点的）没有登记定妆照，这里按收藏顺序补一遍：同一角色以最后收藏的那张为准
function migrateCastRefs() {
    if (!Array.isArray(settings.favorites) || !settings.favorites.length) {
        return;
    }

    if (!settings.castRefs || typeof settings.castRefs !== 'object') {
        settings.castRefs = {};
    }

    let changed = false;

    for (const key of settings.favorites) {
        const parts = String(key || '').lastIndexOf('/');
        if (parts < 0) {
            continue;
        }

        const folder = key.slice(0, parts);
        const fileName = key.slice(parts + 1);
        const character = characterNameFromFile(fileName);

        if (!character) {
            continue;
        }

        const existing = settings.castRefs[character];
        if (existing && existing.fileName === fileName) {
            continue;
        }

        settings.castRefs[character] = { fileName, folder, updatedAt: Date.now() };
        changed = true;
    }

    if (changed) {
        saveSettingsDebounced();
    }
}

export async function init() {
    if (initialized) {
        return;
    }
    initialized = true;

    getSettings();
    migrateCastRefs();
    addElements();
    initializeHoverZoom();
    initializeFreeModeDrag();
    initializeDiceButton();
    loadSettingsPanel();
    registerEventListeners();
    startFolderWatcher();

    applyDisplayMode();
    toggleDiceButton();
    await updateSettingsVisibility();

    if (getChatTarget()) {
        await refreshChatImages({ showLatest: true });
        await refreshQueueState();
    }

    console.log('EmojiTest: 聊天图片版初始化完成');
}

// 等页面与设置面板容器就绪后再初始化
jQuery(async () => {
    await init();
});
