export type BallColorType = 'color' | 'yellow';

export type BiomboState = 'IDLE' | 'SHUFFLING' | 'WAITING' | 'PICKING' | 'FINISHED';

export interface BiomboConfig {
  id: string;
  title: string;
  ballAmount: number;
  resultCount: number;
  ballType: BallColorType;
  displayKind?: 'number' | 'multiplier';
  customResult?: number[];
}

export interface BiomboEventPayload {
  biomboId: string;
  ballNumber: number;
  extractedList: number[];
  state: BiomboState;
}

export function generateBiomboResults(config: BiomboConfig): number[] {
  const safeCount = Math.max(1, Math.min(config.resultCount || 1, config.ballAmount || 1));
  const custom = Array.isArray(config.customResult) ? config.customResult.slice() : [];
  const pool = Array.from({ length: config.ballAmount }, (_, index) => index % 10);
  const availableCounts = new Map<number, number>();
  pool.forEach((value) => availableCounts.set(value, (availableCounts.get(value) ?? 0) + 1));

  if (custom.length > 0) {
    const normalized = custom
      .map((value) => Math.round(Number(value)))
      .filter((value) => Number.isFinite(value) && availableCounts.has(value))
      .slice(0, safeCount);
    const customCounts = new Map<number, number>();
    const withinAvailableCounts = normalized.every((value) => {
      const count = (customCounts.get(value) ?? 0) + 1;
      customCounts.set(value, count);
      return count <= (availableCounts.get(value) ?? 0);
    });

    if (normalized.length === safeCount && withinAvailableCounts) {
      return normalized.sort((a, b) => a - b);
    }
  }

  const draws: number[] = [];

  while (draws.length < safeCount && pool.length > 0) {
    const index = Math.floor(Math.random() * pool.length);
    const selected = pool.splice(index, 1)[0];
    draws.push(selected);
  }

  return draws.sort((a, b) => a - b);
}