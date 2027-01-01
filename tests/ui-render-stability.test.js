import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const css = fs.readFileSync(path.join(root, 'src/web/styles.css'), 'utf8');

function ruleBody(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}'));
  assert.ok(match, `missing CSS rule: ${selector}`);
  return match[1];
}

test('前端渲染稳定性：不使用全页毛玻璃与整页切换位移动画，避免 Android WebView 局部裁切', () => {
  // Android WebView 在多个全屏遮罩/滚动卡片叠加 backdrop-filter 时会出现 tile 漏画、卡片被竖切
  assert.equal(/backdrop-filter(?!\s*:\s*none)/.test(css), false, '样式表不应再使用 backdrop-filter');
  const activeView = ruleBody(css, '.view.active');
  assert.ok(!/animation\s*:/.test(activeView), '.view.active 不应做整页动画');
  assert.ok(!/transform\s*:/.test(activeView), '.view.active 不应保留 transform 合成层');
});

test('前端渲染稳定性：关闭的弹层与抽屉必须彻底不参与渲染', () => {
  for (const selector of ['.sheet-mask', '.drawer-mask']) {
    const body = ruleBody(css, selector);
    assert.match(body, /visibility\s*:\s*hidden/, `${selector} 关闭时应 visibility:hidden`);
    const openBody = ruleBody(css, `${selector}.open`);
    assert.match(openBody, /visibility\s*:\s*visible/, `${selector}.open 打开时应恢复可见`);
  }
  const sheetMask = ruleBody(css, '.sheet-mask');
  assert.match(sheetMask, /pointer-events\s*:\s*none/);
  assert.match(sheetMask, /transition\s*:[^;]*visibility\s+0s\s+linear/, '关闭动画结束后再隐藏，保留退场过渡');
});

test('前端渲染稳定性：卡片与底栏保持可读的实色近似背景，不依赖实时模糊', () => {
  assert.match(css, /--card:\s*rgba\(255,\s*255,\s*255,\s*0\.84\)/);
  const tabbar = ruleBody(css, '.tabbar');
  assert.match(tabbar, /background:\s*rgba\(255,\s*255,\s*255,\s*0\.92\)/);
});
