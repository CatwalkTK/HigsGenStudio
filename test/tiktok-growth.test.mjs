import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeTikTokPosts,
  buildGrowthStrategy,
  parseTikTokCsv,
} from '../platform/tiktok-growth.mjs';

const CSV = `動画タイトル,投稿日,再生数,いいね,コメント,シェア,平均視聴時間,完視聴率,新規フォロワー,動画の長さ
"3秒で変わる編集術",2026-08-01,12000,840,52,103,12.4,42%,96,18
"よくある失敗3選",2026-08-05,30000,2400,180,410,19.2,61%,330,24
"制作の裏側",2026-08-09,8000,320,21,35,9.1,28%,24,38`;

test('TikTok CSVの日本語列を正規化して数値化する', () => {
  const posts = parseTikTokCsv(CSV);
  assert.equal(posts.length, 3);
  assert.deepEqual(posts[1], {
    id: 'post-2',
    title: 'よくある失敗3選',
    publishedAt: '2026-08-05',
    views: 30000,
    likes: 2400,
    comments: 180,
    shares: 410,
    saves: 0,
    averageWatchTime: 19.2,
    completionRate: 0.61,
    followersGained: 330,
    duration: 24,
  });
});

test('投稿ログから勝ち動画・成長率・最適尺を算出する', () => {
  const analytics = analyzeTikTokPosts(parseTikTokCsv(CSV));
  assert.equal(analytics.totals.views, 50000);
  assert.equal(analytics.topPosts[0].title, 'よくある失敗3選');
  assert.equal(analytics.bestDuration.label, '16–30秒');
  assert.ok(analytics.engagementRate > 0.08);
  assert.ok(analytics.trendPercent > 0);
});

test('分析から7本の縦型動画企画と実験計画を作る', () => {
  const posts = parseTikTokCsv(CSV);
  const strategy = buildGrowthStrategy(analyzeTikTokPosts(posts), posts, { now: new Date('2026-08-22T00:00:00Z') });
  assert.equal(strategy.plan.length, 7);
  assert.equal(strategy.experiments.length, 3);
  assert.match(strategy.plan[0].brief, /9:16/);
  assert.match(strategy.plan[0].hook, /3秒/);
  assert.equal(strategy.plan[0].status, 'planned');
});

test('必須指標のないCSVを拒否する', () => {
  assert.throws(() => parseTikTokCsv('名前,メモ\n動画A,なし'), /再生数/);
});

test('YouTube Shortsの日本語CSV列も同じ成長分析へ正規化する', () => {
  const posts = parseTikTokCsv(`動画のタイトル,動画の公開日時,視聴回数,高評価,コメント,共有,平均視聴時間,平均再生率,チャンネル登録者,動画の長さ
Shorts A,2026-08-20,18400,920,73,112,0:18,74%,186,0:24`);
  assert.equal(posts[0].views, 18400);
  assert.equal(posts[0].likes, 920);
  assert.equal(posts[0].completionRate, 0.74);
  assert.equal(posts[0].followersGained, 186);
  assert.equal(posts[0].duration, 24);
});

test('YouTube向け戦略はShorts用ブリーフを生成する', () => {
  const posts = parseTikTokCsv(CSV);
  const strategy = buildGrowthStrategy(analyzeTikTokPosts(posts), posts, { platform: 'youtube', now: new Date('2026-08-22T00:00:00Z') });
  assert.match(strategy.plan[0].brief, /YouTube Shorts/);
});
