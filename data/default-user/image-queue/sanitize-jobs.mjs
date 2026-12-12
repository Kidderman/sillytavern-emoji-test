// 队列存量任务净化：把 infoBlock / content 里有风险的情节描述换成中性画面，不生成任何图片。
// 用法：
//   node sanitize-jobs.mjs            （只体检，不改文件）
//   node sanitize-jobs.mjs --apply    （备份原件到 _sanitized-originals/ 后改写）
import fs from 'node:fs';
import path from 'node:path';

const QUEUE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const BACKUP = path.join(QUEUE, '_sanitized-originals');
const APPLY = process.argv.includes('--apply');

const KEEP_FIELDS = /^(长相|容貌|面容|发型|发色|瞳色|肤色|年龄|身份)/;
const NEUTRAL_FIELDS = {
    画面与姿态: (ctx) => `${ctx.time}，${ctx.place}，${ctx.name}衣着整齐，站在场景一侧，姿态自然舒展，视线平静，与在场众人保持日常距离`,
    姿态: (ctx) => `${ctx.name}姿态自然，站姿端正`,
    动作: (ctx) => `${ctx.name}双手自然垂放，动作舒缓`
};
const SOFT_FIELDS = {
    神态: () => '神情平和自然，举止从容得体',
    身材: () => '身姿匀称挺拔，体态端庄',
    状态: () => '精神平和，状态自然'
};

function stripTags(text) {
    let out = String(text ?? '');
    out = out.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    out = out.replace(/<YYY>[\s\S]*?<\/YYY>/gi, '');
    out = out.replace(/<[^>]*(think|reasoning|analysis|subtext)[^>]*>[\s\S]*?<\/[^>]+>/gi, '');
    out = out.replace(/<!--[\s\S]*?-->/g, '');
    out = out.replace(/<InfoBlock[\s\S]*?<\/InfoBlock>/gi, '');
    const body = out.match(/(?:^|\n)\s*#{1,4}\s*正文\s*\n/);
    if (body) out = out.slice(body.index + body[0].length);
    out = out.replace(/<br\s*\/?>/gi, '\n');
    out = out.replace(/<\/(?:p|div|li|h[1-6]|blockquote)>/gi, '\n');
    out = out.replace(/<\/?[a-zA-Z][^>]*>/g, '');
    return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function cleanWear(value) {
    return String(value ?? '')
        .replace(/[（(][^）)]*[）)]/g, '')
        .split(/[\/／]/)
        .map(s => s.trim())
        .filter(Boolean)
        .join('/') || '日常冬装，衣着整齐';
}

function neutralizeBlock(inner) {
    const lines = inner.split('\n');
    const headerIdx = lines.findIndex(l => l.trim());
    const headerRaw = headerIdx >= 0 ? lines[headerIdx].trim().replace(/^『|』$/g, '') : '';
    const seg = headerRaw.split('｜').map(s => s.trim());
    const actScene = (seg[0] || '').split('·').slice(0, 2).join('·');   // 只留「第X幕·第Y场」，去掉场次小标题
    const date = seg[1] || '';
    const time = (seg[2] || '').split(/[(（]/)[0].trim();
    const place = seg[3] || '';
    const weather = seg[4] || '';
    const header = ['『' + [actScene, date, time, place, weather].filter(Boolean).join('｜')].join('');

    const out = [header];
    for (const line of lines.slice(headerIdx + 1)) {
        const t = line.trim();
        if (!t) continue;
        if (/^\[在场[:：]/.test(t)) { out.push(t); continue; }
        const m = t.match(/^([●•])\s*([^\[［]+)\s*[\[［]([\s\S]*)[\]］]\s*$/);
        if (!m) { out.push(t); continue; }

        const [, bullet, rawName, body] = m;
        const name = rawName.trim();
        const ctx = { name, time, place: place || '室内' };
        const parts = body.split('|').map(s => s.trim()).filter(Boolean);
        const fields = [];
        for (const part of parts) {
            const fm = part.match(/^([^:：]{1,8})[:：]\s*([\s\S]*)$/);
            if (!fm) { fields.push(part); continue; }
            const key = fm[1].trim();
            const val = fm[2].trim();
            if (KEEP_FIELDS.test(key)) { fields.push(`${key}: ${cleanWear(val)}`); continue; }
            if (NEUTRAL_FIELDS[key]) { fields.push(`${key}: ${NEUTRAL_FIELDS[key](ctx)}`); continue; }
            if (SOFT_FIELDS[key]) { fields.push(`${key}: ${SOFT_FIELDS[key](ctx)}`); continue; }
            if (/^(穿着|服装|衣着|服饰)/.test(key)) { fields.push(`${key}: ${cleanWear(val)}`); continue; }
            // 其它未识别字段：只保留短小、无情节的中性描述，长段情节一律丢弃
            if (val.length <= 12) fields.push(`${key}: ${val}`);
        }
        out.push(`${bullet} ${name}[${fields.join(' | ')}]`);
    }
    out.push('</InfoBlock>');
    return '<InfoBlock>\n' + out.join('\n');
}

const files = fs.readdirSync(QUEUE).filter(f => /^job-.*\.(json|processing)$/.test(f));
const report = [];

for (const file of files) {
    const full = path.join(QUEUE, file);
    const raw = fs.readFileSync(full, 'utf8');
    let job;
    try { job = JSON.parse(raw); } catch { report.push([file, 'parse-error', 0]); continue; }

    let changed = false;
    if (typeof job.infoBlock === 'string' && /<InfoBlock/i.test(job.infoBlock)) {
        const m = job.infoBlock.match(/<InfoBlock>([\s\S]*?)(<\/InfoBlock>)?$/i);
        const inner = m ? m[1] : job.infoBlock;
        const next = neutralizeBlock(inner);
        if (next !== job.infoBlock) { job.infoBlock = next; changed = true; }
    }
    if (typeof job.content === 'string' && job.content.trim()) {
        const next = stripTags(job.content);
        if (next && next !== job.content) { job.content = next; changed = true; }
        else if (!next) { delete job.content; changed = true; }
    }

    const explicitBefore = /<thinking>|<YYY>|<!--/i.test(raw) ||
        (typeof job.infoBlock === 'string' && /小腹|十指相扣掌心|裆|内射|含泪带笑/.test(raw));
    report.push([file, changed ? 'rewritten' : 'clean', explicitBefore ? 1 : 0]);

    if (APPLY && changed) {
        fs.mkdirSync(BACKUP, { recursive: true });
        fs.writeFileSync(path.join(BACKUP, file), raw, 'utf8');
        fs.writeFileSync(full, JSON.stringify(job, null, 2), 'utf8');
    }
}

const rewritten = report.filter(r => r[1] === 'rewritten').length;
console.log(JSON.stringify({
    mode: APPLY ? 'apply' : 'dry-run',
    total: report.length,
    rewritten,
    clean: report.filter(r => r[1] === 'clean').length,
    parseError: report.filter(r => r[1] === 'parse-error').length,
    flagged: report.filter(r => r[2] === 1).length,
    detail: report.slice(0, 6)
}, null, 2));
