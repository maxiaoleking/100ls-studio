export type StarCount = 0 | 1 | 2 | 3;

/**
 * Stars 口径与十句结算一致（升级计划 1.3）：按过关率给星，一句没过不亮星。
 * 分母用本课总句数，用「学过的句数」当分母会把只练了三句的课吹成三星。
 */
export function starsFor(passed: number, total: number): StarCount {
  if (total <= 0 || passed <= 0) return 0;
  const rate = passed / total;
  if (rate >= 0.9) return 3;
  if (rate >= 0.7) return 2;
  return 1;
}

export function starsLabel(stars: StarCount, passed: number, total: number): string {
  if (stars === 0) return total > 0 ? "还没有过关的句子" : "暂无字幕句子";
  const pct = total > 0 ? Math.round((passed / total) * 100) : 0;
  return `${"★".repeat(stars)} · 过关 ${pct}%`;
}
