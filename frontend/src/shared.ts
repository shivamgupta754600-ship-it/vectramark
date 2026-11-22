// Small cross-page handoff: Strategy Lab results feed the Prop Eval simulator.

export interface StrategyStats {
  source: string;
  win_rate: number;
  reward_risk: number;
  trades_per_day: number;
}

const KEY = "vectramark.strategyStats";

export function saveStrategyStats(stats: StrategyStats): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(stats));
  } catch {
    /* storage unavailable */
  }
}

export function loadStrategyStats(): StrategyStats | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as StrategyStats) : null;
  } catch {
    return null;
  }
}
