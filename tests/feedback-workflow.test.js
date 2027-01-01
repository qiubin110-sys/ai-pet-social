import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  buildUpdateFeedbackSql,
  formatFeedbackRow,
  normalizeWorkflowNote,
  normalizeWorkflowStatus,
  parseCliArgs,
  sqlQuote,
  summarizeCounts,
  validateFeedbackId,
} from '../scripts/feedback-workflow.mjs';

test('反馈工作流脚本：SQL 转义、状态与处理说明校验', () => {
  assert.equal(sqlQuote("O'Reilly"), "'O''Reilly'");

  assert.equal(validateFeedbackId('fb_7a67417e6c5a'), 'fb_7a67417e6c5a');
  for (const bad of ['', 'fb_xxx', "fb_123456' OR 1=1", 'fb_12345']) {
    assert.throws(() => validateFeedbackId(bad), /格式不正确/);
  }

  assert.equal(normalizeWorkflowStatus('processing'), 'processing');
  assert.throws(() => normalizeWorkflowStatus('done'), /状态只能是/);

  assert.equal(normalizeWorkflowNote('  已修复，已上线。  '), '已修复，已上线。');
  assert.throws(() => normalizeWorkflowNote('说'.repeat(301)), /最多 300 字/);

  assert.match(
    buildUpdateFeedbackSql({
      id: 'fb_7a67417e6c5a',
      status: 'processing',
      note: "已确认，正在修复 '技能取消'",
      nowIso: '2026-12-31T01:00:00.000Z',
      approvedByUser: true,
    }),
    /^UPDATE feedback SET status = 'processing', resolution = '已确认，正在修复 ''技能取消''', updated_at = '2026-12-31T01:00:00\.000Z' WHERE id = 'fb_7a67417e6c5a'$/,
  );
  assert.throws(
    () => buildUpdateFeedbackSql({ id: 'fb_7a67417e6c5a', status: 'processing', note: '' }),
    /必须先给用户本人看完并确认/,
  );
  assert.throws(
    () => buildUpdateFeedbackSql({ id: 'fb_7a67417e6c5a', status: 'fixed', note: '已修复' }),
    /必须先给用户本人看完并确认/,
  );
  assert.throws(
    () => buildUpdateFeedbackSql({ id: 'fb_7a67417e6c5a', status: 'fixed', note: '', approvedByUser: true }),
    /必须用 --note 写处理说明/,
  );
  assert.throws(
    () => buildUpdateFeedbackSql({ id: 'fb_7a67417e6c5a', status: 'rejected', note: '  ', approvedByUser: true }),
    /必须用 --note 写处理说明/,
  );
  assert.doesNotThrow(
    () => buildUpdateFeedbackSql({ id: 'fb_7a67417e6c5a', status: 'processing', note: '', approvedByUser: true }),
  );
  assert.doesNotThrow(
    () => buildUpdateFeedbackSql({ id: 'fb_7a67417e6c5a', status: 'fixed', note: '已修复', approvedByUser: true }),
  );
});

test('反馈工作流脚本：列表格式、统计与参数解析', () => {
  assert.deepEqual(parseCliArgs(['update', 'fb_7a67417e6c5a', '--status', 'fixed', '--human-approved', '--note', '已修复上线']), {
    positional: ['update', 'fb_7a67417e6c5a'],
    flags: { status: 'fixed', 'human-approved': true, note: '已修复上线' },
  });
  assert.deepEqual(parseCliArgs(['list', '--status=all']), {
    positional: ['list'],
    flags: { status: 'all' },
  });

  const row = {
    id: 'fb_7a67417e6c5a',
    user_id: 'usr_0f52b6cda134ddae',
    content: 'AI宠物的本事不能学习，也不能取消。',
    type: 'bug',
    status: 'fixed',
    resolution: '已补上取消技能入口。',
    created_at: '2026-12-30T21:48:00.000Z',
    updated_at: '2026-12-31T01:00:00.000Z',
  };
  const formatted = formatFeedbackRow(row);
  assert.match(formatted, /\[已修复\] fb_7a67417e6c5a · 问题反馈/);
  assert.match(formatted, /用户 usr_…ddae/);
  assert.match(formatted, /内容：AI宠物的本事不能学习，也不能取消。/);
  assert.match(formatted, /处理说明：已补上取消技能入口。/);

  assert.deepEqual(
    summarizeCounts([
      { status: 'pending' },
      { status: 'pending' },
      { status: 'processing' },
      { status: 'fixed' },
      { status: 'unknown' },
    ]),
    { pending: 2, processing: 1, fixed: 1, rejected: 0 },
  );
});

test('反馈工作流脚本：CLI 可独立启动、npm 脚本与工作流文档接线', () => {
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const name of ['feedback:check', 'feedback:list', 'feedback:show', 'feedback:update']) {
    assert.ok(pkg.scripts[name], `缺少 npm 脚本：${name}`);
    assert.match(pkg.scripts[name], /scripts\/feedback-workflow\.mjs/);
  }
  const run = spawnSync(process.execPath, [path.join(root, 'scripts/feedback-workflow.mjs'), '--help'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /用户反馈处理工作流/);
  assert.match(run.stdout, /feedback:update/);
  assert.match(run.stdout, /必须先.*给用户本人看|必须先.*给用户本人/);
  assert.match(run.stdout, /--human-approved/);
  assert.match(run.stdout, /fixed \/ rejected 时必须写 --note/);

  const blocked = spawnSync(
    process.execPath,
    [
      path.join(root, 'scripts/feedback-workflow.mjs'),
      'update',
      'fb_7a67417e6c5a',
      '--status',
      'fixed',
      '--note',
      '已修复',
    ],
    { cwd: root, encoding: 'utf8', timeout: 15000 },
  );
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /必须先给用户本人看完并确认/);

  const doc = path.join(root, 'docs/反馈处理工作流.md');
  assert.ok(fs.existsSync(doc), '需要工作流文档');
  const text = fs.readFileSync(doc, 'utf8');
  assert.match(text, /人工审核/);
  assert.match(text, /用户本人/);
  assert.match(text, /不得.*顺手/);
  assert.match(text, /npm run feedback:check/);
  assert.match(text, /--human-approved/);
  assert.match(text, /pending.*processing.*fixed.*rejected/s);
});
