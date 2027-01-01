#!/usr/bin/env node
/**
 * 用户反馈处理工作流（仅项目维护者本地使用，直接操作生产 D1 的 feedback 表）。
 *
 * 用法：
 *   npm run feedback:check
 *   npm run feedback:list -- --status all
 *   npm run feedback:update -- <id> --status processing --human-approved --note "用户已确认，正在修复"
 *   npm run feedback:update -- <id> --status fixed --human-approved --note "已修复，等待下一版生效"
 *   npm run feedback:update -- <id> --status rejected --human-approved --note "暂不处理：无法复现"
 *
 * 人工审核闸门：任何反馈都必须先原样给用户本人看并得到明确确认，才能改状态、动代码或顺手处理；
 * 未经确认一律保持 pending，feedback:update 必须显式带 --human-approved。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { FEEDBACK_RESOLUTION_MAX_CHARS, FEEDBACK_STATUSES } from '../src/core/feedback.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER_BIN = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const DB_NAME = 'ai-pet-social';

export const STATUS_LABELS = {
  pending: '待处理',
  processing: '处理中',
  fixed: '已修复',
  rejected: '暂不处理',
};

export const TYPE_LABELS = {
  bug: '问题反馈',
  suggestion: '功能建议',
  other: '其他',
};

export function sqlQuote(value) {
  const s = String(value ?? '');
  if (s.includes('\u0000')) throw new Error('字段包含非法空字符');
  return `'${s.replace(/'/g, "''")}'`;
}

export function validateFeedbackId(id) {
  const value = String(id || '').trim();
  if (!/^fb_[a-z0-9]{6,32}$/i.test(value)) throw new Error(`反馈 id 格式不正确：${value || '(空)'}`);
  return value;
}

export function normalizeWorkflowStatus(value) {
  const s = String(value || '').trim().toLowerCase();
  if (!FEEDBACK_STATUSES.includes(s)) {
    throw new Error(`状态只能是 ${FEEDBACK_STATUSES.join(' / ')}，收到：${value || '(空)'}`);
  }
  return s;
}

export function normalizeWorkflowNote(value) {
  const s = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if ([...s].length > FEEDBACK_RESOLUTION_MAX_CHARS) {
    throw new Error(`处理说明最多 ${FEEDBACK_RESOLUTION_MAX_CHARS} 字`);
  }
  return s;
}

export function buildUpdateFeedbackSql({ id, status, note, nowIso = new Date().toISOString(), approvedByUser = false }) {
  const cleanId = validateFeedbackId(id);
  const cleanStatus = normalizeWorkflowStatus(status);
  const cleanNote = normalizeWorkflowNote(note);
  if (!approvedByUser) {
    throw new Error('反馈必须先给用户本人看完并确认，才能改状态或处理；确认后再加 --human-approved');
  }
  if ((cleanStatus === 'fixed' || cleanStatus === 'rejected') && !cleanNote) {
    throw new Error('标记为「已修复」或「暂不处理」时必须用 --note 写处理说明（用户会在「我的反馈」里看到）');
  }
  return (
    `UPDATE feedback SET status = ${sqlQuote(cleanStatus)}, resolution = ${sqlQuote(cleanNote)}, ` +
    `updated_at = ${sqlQuote(nowIso)} WHERE id = ${sqlQuote(cleanId)}`
  );
}

export function formatShanghaiTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  return d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

export function shortUser(userId) {
  const s = String(userId || '');
  return s.length > 10 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s;
}

export function formatFeedbackRow(row) {
  const status = STATUS_LABELS[row.status] || row.status || '未知状态';
  const type = TYPE_LABELS[row.type] || row.type || '其他';
  const lines = [
    `[${status}] ${row.id} · ${type} · ${formatShanghaiTime(row.created_at)} · 用户 ${shortUser(row.user_id)}`,
    `  内容：${String(row.content || '').replace(/\n/g, ' ')}`,
  ];
  if (row.resolution) lines.push(`  处理说明：${row.resolution}`);
  return lines.join('\n');
}

export function summarizeCounts(rows) {
  const counts = { pending: 0, processing: 0, fixed: 0, rejected: 0 };
  for (const row of rows) {
    if (Object.prototype.hasOwnProperty.call(counts, row.status)) counts[row.status] += 1;
  }
  return counts;
}

export function runD1(sql) {
  if (!sql || typeof sql !== 'string') throw new Error('SQL 不能为空');
  const args = [WRANGLER_BIN, 'd1', 'execute', DB_NAME, '--remote', '--json', '--command', sql];
  const res = spawnSync(process.execPath, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
  });
  if (res.error) throw new Error(`执行 wrangler 失败：${res.error.message}`);
  const stdout = String(res.stdout || '').trim();
  const stderr = String(res.stderr || '').trim();
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    const start = stdout.search(/^[\[{]/m);
    if (start >= 0) {
      try {
        parsed = JSON.parse(stdout.slice(start));
      } catch {
        parsed = null;
      }
    }
  }
  if (res.status !== 0 || !parsed) {
    const detail = parsed && parsed.error && parsed.error.text ? parsed.error.text : `${stderr}\n${stdout}`.trim();
    throw new Error(`D1 命令失败：${String(detail).slice(0, 800)}`);
  }
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!first || first.success === false) {
    const detail = first && first.error ? first.error.text : '未知错误';
    throw new Error(`D1 返回失败：${detail}`);
  }
  return { results: Array.isArray(first.results) ? first.results : [], meta: first.meta || {} };
}

export function fetchAllFeedback() {
  const sql =
    'SELECT id, user_id, content, type, status, resolution, page, app_version, platform, environment_json, day, created_at, updated_at ' +
    'FROM feedback ORDER BY created_at DESC, id DESC LIMIT 300';
  return runD1(sql).results;
}

export function fetchFeedbackById(id) {
  const cleanId = validateFeedbackId(id);
  const sql =
    'SELECT id, user_id, content, type, status, resolution, page, app_version, platform, environment_json, day, created_at, updated_at ' +
    `FROM feedback WHERE id = ${sqlQuote(cleanId)} LIMIT 1`;
  return runD1(sql).results[0] || null;
}

export function parseCliArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
        continue;
      }
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function usage() {
  return [
    '用户反馈处理工作流',
    '',
    '命令：',
    '  check                                 开发前只读核查：列出待人工审核的反馈和状态统计，不直接处理',
    '  list [--status pending|processing|fixed|rejected|all]   列出反馈，默认 all',
    '  show <id>                             查看单条反馈详情',
    '  update <id> --status <状态> --human-approved [--note "处理说明"]   用户本人确认后更新状态',
    '',
    '人工审核：任何反馈都必须先把原文和 id 给用户本人看，等本人明确确认后再处理；未经确认保持 pending，不得顺手修。',
    '状态：pending 待处理（待人工审核）→ processing 处理中 → fixed 已修复 / rejected 暂不处理',
    '标记 fixed / rejected 时必须写 --note，用户会在设置→意见反馈→我的反馈看到。',
    '常用：npm run feedback:check（只查看，先把结果给用户本人过目）',
    '      npm run feedback:update -- <id> --status processing|fixed|rejected --human-approved --note "处理说明"',
  ].join('\n');
}

async function main() {
  const { positional, flags } = parseCliArgs(process.argv.slice(2));
  const command = positional[0] || 'check';
  if (flags.help || command === 'help') {
    console.log(usage());
    return;
  }

  if (command === 'check') {
    const rows = fetchAllFeedback();
    const counts = summarizeCounts(rows);
    const open = rows.filter((r) => r.status === 'pending' || r.status === 'processing');
    console.log(
      `反馈概况：待处理 ${counts.pending} · 处理中 ${counts.processing} · 已修复 ${counts.fixed} · 暂不处理 ${counts.rejected}`,
    );
    if (!open.length) {
      console.log('\n当前没有待人工审核或处理中的反馈。');
    } else {
      console.log(`\n待人工审核的反馈（${open.length} 条）——只查看，不要直接处理：`);
      console.log('请先把下面每条反馈的原文和 id 给用户本人过目，等本人明确确认后再动代码或更新状态；未经确认保持 pending，不得顺手修。');
      for (const row of open) console.log(`\n${formatFeedbackRow(row)}`);
    }
    console.log('\n用户本人确认处理后才可执行：npm run feedback:update -- <id> --status processing|fixed|rejected --human-approved --note "处理说明"');
    return;
  }

  if (command === 'list') {
    const status = flags.status === undefined ? 'all' : String(flags.status).trim().toLowerCase();
    if (status !== 'all' && !FEEDBACK_STATUSES.includes(status)) {
      throw new Error(`--status 只能是 all / ${FEEDBACK_STATUSES.join(' / ')}`);
    }
    const rows = fetchAllFeedback();
    const counts = summarizeCounts(rows);
    console.log(
      `反馈概况：待处理 ${counts.pending} · 处理中 ${counts.processing} · 已修复 ${counts.fixed} · 暂不处理 ${counts.rejected}`,
    );
    const list = status === 'all' ? rows : rows.filter((r) => r.status === status);
    if (!list.length) {
      console.log(`\n没有${status === 'all' ? '' : STATUS_LABELS[status] || status}反馈记录。`);
      return;
    }
    console.log('');
    for (const row of list) console.log(`${formatFeedbackRow(row)}\n`);
    return;
  }

  if (command === 'show') {
    const id = positional[1];
    if (!id) throw new Error('用法：npm run feedback:show -- <id>');
    const row = fetchFeedbackById(id);
    if (!row) throw new Error(`未找到反馈：${id}`);
    console.log(formatFeedbackRow(row));
    console.log(`  页面：${row.page || '-'} · 版本：${row.app_version || '-'} · 平台：${row.platform || '-'}`);
    console.log(`  客户端环境：${row.environment_json || '{}'}`);
    console.log(`  更新时间：${formatShanghaiTime(row.updated_at)}`);
    return;
  }

  if (command === 'update') {
    const id = positional[1];
    if (!id) throw new Error('用法：npm run feedback:update -- <id> --status processing|fixed|rejected --human-approved --note "处理说明"');
    const status = normalizeWorkflowStatus(flags.status);
    const approvedByUser = flags['human-approved'] === true || flags['human-approved'] === 'true' || flags.approvedByUser === true;
    if (!approvedByUser) {
      throw new Error('反馈必须先给用户本人看完并确认，才能改状态或处理；确认后再加 --human-approved');
    }
    let note = normalizeWorkflowNote(flags.note === true ? '' : flags.note);
    if (status === 'processing' && !note) note = '已确认，正在处理中。';
    const before = fetchFeedbackById(id);
    if (!before) throw new Error(`未找到反馈：${id}`);
    const sql = buildUpdateFeedbackSql({ id, status, note, approvedByUser });
    const res = runD1(sql);
    const changed = Number(res.meta && res.meta.changes);
    if (!changed) throw new Error('更新失败：没有行发生变化');
    const after = fetchFeedbackById(id);
    console.log(`已更新 ${id}：${STATUS_LABELS[before.status] || before.status} → ${STATUS_LABELS[status] || status}`);
    if (after) console.log(formatFeedbackRow(after));
    return;
  }

  throw new Error(`未知命令：${command}\n\n${usage()}`);
}

const isMain = (() => {
  try {
    return path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exitCode = 1;
  });
}
