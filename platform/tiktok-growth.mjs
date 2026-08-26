const HEADER_ALIASES = {
  title: ['動画タイトル', '動画のタイトル', '動画名', 'タイトル', 'title', 'video_title', 'caption', 'キャプション'],
  publishedAt: ['投稿日', '投稿日時', '動画の公開日時', 'date', 'publish_time', 'published_at', 'post_time'],
  views: ['再生数', '動画再生数', '視聴回数', 'views', 'video_views', 'total_views'],
  likes: ['いいね', 'いいね数', '高評価', 'likes', 'like_count'],
  comments: ['コメント', 'コメント数', 'comments', 'comment_count'],
  shares: ['シェア', 'シェア数', '共有', 'shares', 'share_count'],
  saves: ['保存', '保存数', 'saves', 'favorites'],
  averageWatchTime: ['平均視聴時間', '平均再生時間', 'average_watch_time', 'average_time_watched'],
  completionRate: ['完視聴率', 'フル視聴率', '平均再生率', '平均視聴率', 'watched_full_video', 'full_video_watched_rate', 'completion_rate', 'average_percentage_viewed'],
  followersGained: ['新規フォロワー', 'フォロワー増加', 'チャンネル登録者', '獲得したチャンネル登録者', 'follows', 'new_followers', 'followers_gained', 'subscribers_gained'],
  duration: ['動画の長さ', '動画尺', 'duration', 'video_duration'],
};

const normalizeHeader = (value) => String(value ?? '')
  .replace(/^\uFEFF/, '')
  .trim()
  .toLocaleLowerCase('ja-JP')
  .replace(/[\s_-]+/g, '');

const normalizedAliases = Object.fromEntries(Object.entries(HEADER_ALIASES)
  .map(([key, aliases]) => [key, aliases.map(normalizeHeader)]));

const splitCsv = (text) => {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const input = String(text ?? '').replace(/\r\n?/g, '\n');
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '"') {
      if (quoted && input[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) {
      row.push(cell.trim()); cell = '';
    } else if (char === '\n' && !quoted) {
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = []; cell = '';
    } else cell += char;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
};

const numericValue = (value) => {
  const normalized = String(value ?? '').replace(/[,，\s]/g, '').replace(/[^0-9.+-]/g, '');
  const number = Number(normalized);
  return Number.isFinite(number) ? number : 0;
};

const durationValue = (value) => {
  const text = String(value ?? '').trim();
  if (!text.includes(':')) return Math.max(0, numericValue(text));
  return text.split(':').map(Number).reduce((total, part) => total * 60 + (Number.isFinite(part) ? part : 0), 0);
};

const rateValue = (value) => {
  const text = String(value ?? '').trim();
  const number = numericValue(text);
  return Math.max(0, Math.min(1, text.includes('%') || number > 1 ? number / 100 : number));
};

const round = (value, digits = 4) => Number(Number(value || 0).toFixed(digits));

export const parseTikTokCsv = (text) => {
  if (String(text ?? '').length > 5 * 1024 * 1024) throw new Error('CSVは5MB以下にしてください');
  const rows = splitCsv(text);
  if (rows.length < 2) throw new Error('TikTokログのデータ行がありません');
  const headers = rows[0].map(normalizeHeader);
  const indexes = Object.fromEntries(Object.entries(normalizedAliases).map(([key, aliases]) => [
    key,
    headers.findIndex((header) => aliases.includes(header)),
  ]));
  if (indexes.views < 0) throw new Error('再生数（views）列が必要です');
  const cell = (row, key) => indexes[key] < 0 ? '' : row[indexes[key]];
  return rows.slice(1).map((row, index) => ({
    id: `post-${index + 1}`,
    title: cell(row, 'title') || `TikTok動画 ${index + 1}`,
    publishedAt: cell(row, 'publishedAt'),
    views: Math.max(0, numericValue(cell(row, 'views'))),
    likes: Math.max(0, numericValue(cell(row, 'likes'))),
    comments: Math.max(0, numericValue(cell(row, 'comments'))),
    shares: Math.max(0, numericValue(cell(row, 'shares'))),
    saves: Math.max(0, numericValue(cell(row, 'saves'))),
    averageWatchTime: Math.max(0, numericValue(cell(row, 'averageWatchTime'))),
    completionRate: rateValue(cell(row, 'completionRate')),
    followersGained: Math.max(0, numericValue(cell(row, 'followersGained'))),
    duration: durationValue(cell(row, 'duration')),
  })).filter((post) => post.views > 0 || post.title);
};

const durationBand = (duration) => duration <= 15 ? '0–15秒' : duration <= 30 ? '16–30秒' : duration <= 60 ? '31–60秒' : '60秒超';
const average = (items, property) => items.length ? items.reduce((sum, item) => sum + Number(item[property] || 0), 0) / items.length : 0;

export const analyzeTikTokPosts = (posts = []) => {
  const safePosts = posts.filter((post) => Number(post.views) >= 0);
  const totals = safePosts.reduce((result, post) => ({
    views: result.views + Number(post.views || 0),
    likes: result.likes + Number(post.likes || 0),
    comments: result.comments + Number(post.comments || 0),
    shares: result.shares + Number(post.shares || 0),
    saves: result.saves + Number(post.saves || 0),
    followersGained: result.followersGained + Number(post.followersGained || 0),
  }), { views: 0, likes: 0, comments: 0, shares: 0, saves: 0, followersGained: 0 });
  const ranked = [...safePosts].sort((left, right) => right.views - left.views);
  const chronological = [...safePosts].sort((left, right) => String(left.publishedAt).localeCompare(String(right.publishedAt)));
  const split = Math.max(1, Math.floor(chronological.length / 2));
  const earlierViews = average(chronological.slice(0, split), 'views');
  const recentViews = average(chronological.slice(split), 'views') || earlierViews;
  const bands = [...safePosts.reduce((map, post) => {
    const label = durationBand(Number(post.duration || 0));
    if (!map.has(label)) map.set(label, []);
    map.get(label).push(post);
    return map;
  }, new Map())].map(([label, items]) => ({
    label,
    posts: items.length,
    averageViews: round(average(items, 'views'), 0),
    completionRate: round(average(items, 'completionRate')),
  })).sort((left, right) => right.averageViews - left.averageViews);
  return {
    posts: safePosts.length,
    totals,
    averageViews: round(average(safePosts, 'views'), 0),
    engagementRate: round(totals.views ? (totals.likes + totals.comments + totals.shares + totals.saves) / totals.views : 0),
    completionRate: round(average(safePosts.filter((post) => post.completionRate > 0), 'completionRate')),
    followerConversionRate: round(totals.views ? totals.followersGained / totals.views : 0),
    trendPercent: round(earlierViews ? ((recentViews - earlierViews) / earlierViews) * 100 : 0, 1),
    topPosts: ranked.slice(0, 3),
    durationBands: bands,
    bestDuration: bands[0] ?? { label: '16–30秒', posts: 0, averageViews: 0, completionRate: 0 },
  };
};

const addDays = (date, days) => {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  result.setUTCHours(days % 2 === 0 ? 11 : 10, days % 2 === 0 ? 30 : 0, 0, 0);
  return result.toISOString();
};

export const buildGrowthStrategy = (analytics, posts = [], { now = new Date(), platform = 'tiktok' } = {}) => {
  const winner = analytics.topPosts[0] ?? posts[0] ?? { title: '視聴者の悩みを解決する動画', views: 0 };
  const duration = analytics.bestDuration.label === '0–15秒' ? 15 : analytics.bestDuration.label === '31–60秒' ? 45 : 24;
  const hooks = [
    '3秒だけください。結論から見せます',
    '知らないと損するポイントはこれ',
    '実は、ほとんどの人が逆にやっています',
    '結果が変わった瞬間を見てください',
    'コメントで一番多かった質問に答えます',
    '保存してあとで真似してください',
    '7日間試して分かったことを公開します',
  ];
  const formats = ['勝ち動画の続編', '失敗→解決', 'ビフォー／アフター', '舞台裏', 'コメント返信', '3ステップ解説', '検証結果'];
  const platformLabel = platform === 'youtube' ? 'YouTube Shorts' : platform === 'both' ? 'TikTok・YouTube Shorts' : 'TikTok';
  const plan = hooks.map((hook, index) => {
    const title = index === 0 ? `「${winner.title}」の続編` : `${formats[index]}｜${winner.title}`;
    return {
      id: `idea-${index + 1}`,
      title,
      hook,
      format: formats[index],
      duration,
      cta: index % 2 === 0 ? '続きが見たい人はフォロー' : '役立ったら保存して試す',
      publishAt: addDays(now, index + 1),
      status: 'planned',
      brief: `${platformLabel}向け9:16・${duration}秒。冒頭3秒のフックは「${hook}」。${formats[index]}形式で「${winner.title}」の勝ち要素を再現し、最後は明確なCTAで締める。テンポの速い字幕と2〜3秒ごとの画面変化を入れる。`,
    };
  });
  const trend = Number(analytics.trendPercent || 0);
  return {
    generatedAt: new Date(now).toISOString(),
    objective: 'フォロワー純増と再現可能な視聴維持率を同時に伸ばす',
    weeklyTarget: Math.max(7, Math.round(Number(analytics.totals.followersGained || 0) * 1.2)),
    insights: [
      `最高再生は「${winner.title}」の${Number(winner.views || 0).toLocaleString('ja-JP')}回。構成をシリーズ化する。`,
      `${analytics.bestDuration.label}が平均${Number(analytics.bestDuration.averageViews || 0).toLocaleString('ja-JP')}再生で最も強い。次の7本はこの尺を基準にする。`,
      trend >= 0 ? `直近の平均再生は前半比${trend.toFixed(1)}%成長。勝ち筋を崩さず投稿頻度を上げる。` : `直近の平均再生は前半比${Math.abs(trend).toFixed(1)}%減。フックと完視聴率を優先して再検証する。`,
    ],
    experiments: [
      { label: 'Hook A/B', hypothesis: '結論先出しで3秒離脱を抑える', metric: '完視聴率', target: Math.max(0.35, analytics.completionRate * 1.1) },
      { label: 'Series', hypothesis: '勝ち動画の続編で再訪を増やす', metric: 'フォロー転換率', target: Math.max(0.005, analytics.followerConversionRate * 1.15) },
      { label: 'CTA', hypothesis: '保存CTAで二次拡散を増やす', metric: 'エンゲージ率', target: Math.max(0.06, analytics.engagementRate * 1.1) },
    ],
    plan,
  };
};

export const DEMO_TIKTOK_POSTS = parseTikTokCsv(`動画タイトル,投稿日,再生数,いいね,コメント,シェア,保存,平均視聴時間,完視聴率,新規フォロワー,動画の長さ
最初の3秒で離脱を止める方法,2026-08-02,18200,1310,86,220,410,13.1,48%,146,21
よくある動画編集の失敗3選,2026-08-06,42600,3850,244,680,920,20.4,68%,512,27
AI動画の制作ビフォーアフター,2026-08-10,33700,2710,168,512,735,17.8,59%,366,24
コメント質問に15秒で回答,2026-08-14,24100,1960,203,305,480,11.2,54%,278,15
撮影なしでショートを作る裏側,2026-08-18,51900,4820,391,905,1220,22.6,72%,743,29`);
