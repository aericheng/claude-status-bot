// 用量警報去重測試：resets_at 抖動（跨秒、跨分鐘）不可重發；真的換視窗才重新計。
// 不連網、不發 Discord。
process.env.WATCHER_NO_MAIN = '1';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { collectAlerts, sameUsageWindow, buildDashboard, readUsageCache } = require('../watcher.js');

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

// ===== 沒有 5 小時視窗（2026-12-10 起 API 回 five_hour: null，當時每輪 tick 都 TypeError 中止） =====
const WEEK_RESET = '2026-12-14T05:00:00.246+00:00';
const noFive = (weekPct) => ({
  five_hour: null,
  seven_day: { utilization: weekPct, resets_at: WEEK_RESET },
  limits: [
    { kind: 'weekly_all', percent: weekPct, resets_at: WEEK_RESET },
    { kind: 'weekly_scoped', percent: 28, resets_at: WEEK_RESET, scope: { model: { display_name: 'Fable' } } },
  ],
});

// 警報：不 throw；只報週用量；舊的 5 小時水位原封不動
const st5 = { usage: { five_hour: { alerted: 100, resetsAt: '2026-12-10T18:20:00' } } };
let r5;
assert.doesNotThrow(() => { r5 = collectAlerts(status, noFive(96), st5, config); }, 'five_hour 為 null 不可 throw');
const texts5 = r5.alerts.filter((a) => a.type === 'usage').map((a) => a.text);
assert.strictEqual(texts5.length, 1, '只報一則（週用量）');
assert.ok(texts5[0].includes('一週限制') && texts5[0].includes('96%'), '報的是週用量 96%');
assert.deepStrictEqual(st5.usage.five_hour, { alerted: 100, resetsAt: '2026-12-10T18:20:00' }, '5 小時水位不動');
assert.strictEqual(usageAlerts(collectAlerts(status, noFive(96), st5, config)), 0, '同一週視窗不重報');

// 事故通知不可被缺少的 5 小時視窗擋掉（12/10–12/11 事故通知全停就是這個原因）
const incident = {
  id: 'inc1',
  name: 'Elevated errors',
  status: 'investigating',
  impact: 'minor',
  shortlink: 'https://example.invalid/inc1',
  created_at: '2026-12-11T01:00:00Z',
  updated_at: '2026-12-11T01:00:00Z',
  incident_updates: [{ id: 'u1', body: 'We are investigating.', created_at: '2026-12-11T01:00:00Z' }],
  components: [],
};
let rInc;
assert.doesNotThrow(() => { rInc = collectAlerts({ incidents: [incident] }, noFive(10), {}, config); });
assert.ok(rInc.alerts.some((a) => a.type !== 'usage'), '有事故時仍產生事故通知');

// 5 小時視窗回來：重置時間不同＝新視窗，水位歸零後照常報
const back = { ...noFive(96), five_hour: { utilization: 85, resets_at: '2026-12-20T07:30:00.1+00:00' } };
const rBack = collectAlerts(status, back, st5, config).alerts.filter((a) => a.type === 'usage');
assert.strictEqual(rBack.length, 1, '5 小時視窗回來後跨閾值會報');
assert.ok(rBack[0].text.includes('5 小時限制') && rBack[0].text.includes('85%'));

// 儀表板：沒有 5 小時視窗就不出現那一行，其餘照常；新資料與舊快取兩條路徑都要對
const dashStatus = { summary: { status: { indicator: 'none' } }, incidents: [] };
const dashText = (d) => JSON.stringify(d);
const fresh = dashText(buildDashboard(dashStatus, noFive(25)));
const stale = dashText(buildDashboard(dashStatus, null, { note: 'token 已過期', stale: { data: noFive(25), at: Date.now() } }));
for (const [name, t] of [['新資料', fresh], ['舊快取', stale]]) {
  assert.ok(!/5h/.test(t), `${name}：不該有 5h 那一行`);
  assert.ok(!/undefined|NaN|null%/.test(t), `${name}：不該出現 undefined／NaN`);
  assert.ok(t.includes('週 **25%**'), `${name}：週用量照常顯示`);
  assert.ok(t.includes('Fable **28%**'), `${name}：Fable 週用量照常顯示`);
}
assert.ok(stale.includes('以上為'), '舊快取路徑會標明資料時間');
assert.ok(!stale.includes('用量資料暫時無法取得'), '有舊快取時不該退回「無法取得」');
assert.ok(/5h \*\*85%\*\*/.test(dashText(buildDashboard(dashStatus, back))), '5 小時視窗在的時候照常顯示');

// 共用快取：five_hour 為 null 仍算有效用量（否則每輪都改打 API、也拿不到舊值）；沒有週用量才算無效
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-cache-'));
try {
  const good = path.join(tmp, 'null-five.json');
  fs.writeFileSync(good, JSON.stringify(noFive(25)));
  const got = readUsageCache(good);
  assert.ok(got && got.data.seven_day.utilization === 25 && got.data.five_hour === null, 'null 的 five_hour 可讀');
  const bad = path.join(tmp, 'no-week.json');
  fs.writeFileSync(bad, JSON.stringify({ five_hour: null, seven_day: null }));
  assert.strictEqual(readUsageCache(bad), null, '沒有週用量＝無效');
  fs.writeFileSync(bad, '{"five_hour":');
  assert.strictEqual(readUsageCache(bad), null, '半截檔＝無效');
  assert.strictEqual(readUsageCache(path.join(tmp, 'missing.json')), null, '檔案不存在＝無效');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('selftest-usage-window OK');
