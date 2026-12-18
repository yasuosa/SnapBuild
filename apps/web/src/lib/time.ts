export type TimeGroupKey = 'today' | 'week' | 'older';

export const TIME_GROUP_LABELS: Record<TimeGroupKey, string> = {
  today: '今天',
  week: '近 7 天',
  older: '更早',
};

export function getTimeGroup(timestamp: number, now = Date.now()): TimeGroupKey {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  if (timestamp >= startOfToday.getTime()) {
    return 'today';
  }
  const sevenDaysAgo = startOfToday.getTime() - 6 * 24 * 60 * 60 * 1000;
  if (timestamp >= sevenDaysAgo) {
    return 'week';
  }
  return 'older';
}

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

export function formatClockTime(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
