/**
 * Deterministic search budget for bot lookahead.
 *
 * Bots used to stop searching after a wall-clock time (Date.now), so the same
 * position could get a different move on a slower machine or a busier tab,
 * and replays from the seed did not reproduce live games. A SearchBudget
 * counts simulated moves instead: the same position always gets the same
 * amount of search, on any machine.
 *
 * Call `take()` right before each simulated move; it returns false once the
 * budget is spent. A child budget also draws from its parent, so one
 * decision-wide cap can bound several nested searches.
 */
export class SearchBudget {
  /** Re-tuning aid (searchBudgetCalibrate.ts): replaces the step caps with the
   *  old wall-clock limits and reports how far each search got. Never set in
   *  live play. */
  static calibration: {
    ms: Record<string, number>;
    report: (label: string, steps: number, ms: number, timeBound: boolean) => void;
  } | null = null;

  used = 0;
  private readonly start = SearchBudget.calibration ? Date.now() : 0;
  private timeBound = false;

  readonly label: string;
  readonly max: number;
  private readonly parent: SearchBudget | null;
  /** Calibration only: wall-clock limit for this instance (else by label). */
  private readonly calMs?: number;

  constructor(label: string, max: number, parent: SearchBudget | null = null, calMs?: number) {
    this.label = label;
    this.max = max;
    this.parent = parent;
    this.calMs = calMs;
  }

  /** Calibration only: ms since this budget was created. */
  get elapsedMs(): number { return Date.now() - this.start; }

  private calLimit(): number | undefined {
    return this.calMs ?? SearchBudget.calibration?.ms[this.label];
  }

  /** Spend one simulated move. False when this budget (or its parent) is spent. */
  take(): boolean {
    const cal = SearchBudget.calibration;
    if (cal) {
      const ms = this.calLimit();
      if (ms !== undefined && Date.now() - this.start > ms) { this.timeBound = true; return false; }
      if (this.parent && !this.parent.take()) return false;
      this.used++;
      return true;
    }
    if (this.used >= this.max) return false;
    if (this.parent && !this.parent.take()) return false;
    this.used++;
    return true;
  }

  /** True once no further move can be taken. */
  get spent(): boolean {
    const cal = SearchBudget.calibration;
    if (cal) {
      const ms = this.calLimit();
      return (ms !== undefined && Date.now() - this.start > ms) || (this.parent?.spent ?? false);
    }
    return this.used >= this.max || (this.parent?.spent ?? false);
  }

  /** Report usage to the calibration hook; a no-op in live play. */
  done(): void {
    SearchBudget.calibration?.report(this.label, this.used, Date.now() - this.start, this.timeBound);
  }
}

// Step caps, from searchBudgetCalibrate.ts (2026-12-15, 800 Anvil-vs-Anvil
// games, base + WoA). In Node the old clock limits never cut a search short:
// the largest searches were ~640 moves and took <25 ms. The caps sit above
// that, so decisions match what the old code did on a fast machine (and what
// every benchmark measured), while still bounding pathological positions.
// Keep them here so every bot shares one table.
/** ZoomBot / SquashV2Bot: whole decision (old 250 ms backstop). */
export const ZOOM_DECISION_STEPS = 1500;
/** ZoomBot / SquashV2Bot lethal solver (old 50 ms). */
export const ZOOM_LETHAL_STEPS = 1000;
/** Anvil mission-burst solver (old 50 ms). */
export const BURST_STEPS = 1000;
/** Anvil win finder: one search for a winning turn. */
export const WIN_FINDER_STEPS = 3000;
/** Anvil win finder: finishing a line after new cards are seen. */
export const WIN_FINDER_PLAN_STEPS = 200;
