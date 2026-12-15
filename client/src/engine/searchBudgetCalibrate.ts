/**
 * searchBudgetCalibrate.ts — how much search did the old wall-clock limits
 * allow? Plays Anvil-vs-Anvil sessions with SearchBudget.calibration set
 * (old ms limits, no step caps) and reports, per search, the steps used and
 * how often the clock cut it short. Use it to (re)pick the step caps in
 * searchBudget.ts.
 *
 * Run: npx tsx src/engine/searchBudgetCalibrate.ts <games> [woa]
 */
import { GameSession } from "./session";
import { resetCardIds } from "./card";
import { SearchBudget } from "./searchBudget";

const games = Number(process.argv[2] ?? 20);
const woa = process.argv[3] === "woa";
const CHARS = woa
  ? ["Kelsier", "Shan", "Vin", "Marsh", "Prodigy", "Empress", "Zane", "Kar", "Elend"]
  : ["Kelsier", "Shan", "Vin", "Marsh", "Prodigy"];

type Stat = { n: number; bound: number; steps: number[]; ms: number[] };
const stats = new Map<string, Stat>();
SearchBudget.calibration = {
  ms: { "zoom.decision": 250, "zoom.lethal": 50, "v2.decision": 250, "v2.lethal": 50, "anvil.burst": 50 },
  report(label, steps, ms, timeBound) {
    let s = stats.get(label);
    if (!s) stats.set(label, (s = { n: 0, bound: 0, steps: [], ms: [] }));
    s.n++; if (timeBound) s.bound++;
    s.steps.push(steps); s.ms.push(ms);
  },
};

const t0 = Date.now();
for (let i = 0; i < games; i++) {
  resetCardIds();
  new GameSession({
    seed: 1000 + i, firstPlayer: (i % 2) as 0 | 1, woa,
    players: [
      { kind: "bot_anvil", name: "A", character: CHARS[i % CHARS.length] },
      { kind: "bot_anvil", name: "B", character: CHARS[(i * 3 + 1) % CHARS.length] },
    ],
  });
}
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0; };
console.log(`${games} games${woa ? " (WoA)" : ""} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
for (const [label, s] of [...stats].sort()) {
  const boundSteps = s.steps.filter((_, i) => s.ms[i] > (SearchBudget.calibration!.ms[label] ?? Infinity));
  console.log(`${label.padEnd(14)} n=${s.n} clockCut=${s.bound} steps p50=${pct(s.steps, .5)} p99=${pct(s.steps, .99)} max=${Math.max(...s.steps)}`
    + `  ms p50=${pct(s.ms, .5)} p99=${pct(s.ms, .99)} max=${Math.max(...s.ms)}`
    + (boundSteps.length ? `  steps when cut: ${boundSteps.slice(0, 12).join(",")}` : ""));
}
