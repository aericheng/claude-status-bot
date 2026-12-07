// 用量警報去重測試：resets_at 抖動（跨秒、跨分鐘）不可重發；真的換視窗才重新計。
// 不連網、不發 Discord。
process.env.WATCHER_NO_MAIN = '1';
const assert = require('assert');
const { collectAlerts, sameUsageWindow } = require('../watcher.js');

assert.strictEqual(sameUsageWindow('2026-12-02T07:29:59', '2026-12-02T07:30:00'), true, '跨分鐘抖動＝同一視窗');
assert.strictEqual(sameUsageWindow('2026-12-02T07:29:59', '2026-12-02T12:30:00'), false, '差 5 小時＝新視窗');
assert.strictEqual(sameUsageWindow('null', '2026-12-02T07:30:00'), false, '解析不出 → 字串比對');
assert.strictEqual(sameUsageWindow('null', 'null'), true, '兩邊都 null → 相同');

const status = { incidents: [] };
const config = { usageThresholds: [80, 85, 90, 95, 100] };
const usageAt = (pct, resets) => ({
  five_hour: { utilization: pct, resets_at: resets },
  seven_day: { utilization: 10, resets_at: '2026-12-07T05:01:00.123456+00:00' },
});
const usageAlerts = (r) => r.alerts.filter((a) => a.type === 'usage').length;

const state = {};
// 重現 2026-12-02 的 log：同一個 100%，重置時間在 :29:59 與 :30:00 之間來回
const jitter = [
  '2026-12-02T07:29:59.871234+00:00',
  '2026-12-02T07:30:00.012345+00:00',
  '2026-12-02T07:29:59.503211+00:00',
  '2026-12-02T07:30:00.224411+00:00',
];
const counts = jitter.map((r) => usageAlerts(collectAlerts(status, usageAt(100, r), state, config)));
assert.deepStrictEqual(counts, [1, 0, 0, 0], '同一視窗的 100% 只報一次');

// 新視窗（5 小時後）：水位歸零，低用量不報，再跨閾值才報
assert.strictEqual(usageAlerts(collectAlerts(status, usageAt(5, '2026-12-02T12:30:00.5+00:00'), state, config)), 0);
assert.strictEqual(usageAlerts(collectAlerts(status, usageAt(82, '2026-12-02T12:29:59.9+00:00'), state, config)), 1);
assert.strictEqual(usageAlerts(collectAlerts(status, usageAt(84, '2026-12-02T12:30:00.1+00:00'), state, config)), 0);
assert.strictEqual(usageAlerts(collectAlerts(status, usageAt(91, '2026-12-02T12:30:00.1+00:00'), state, config)), 1);

// 舊版 state（截到秒的字串）接得上，不會因升級多報一次
const legacy = { usage: { five_hour: { alerted: 100, resetsAt: '2026-12-02T07:29:59' } } };
assert.strictEqual(
  usageAlerts(collectAlerts(status, usageAt(100, '2026-12-02T07:30:00.3+00:00'), legacy, config)),
  0,
  '舊 state 不重報',
);

console.log('selftest-usage-window OK');
