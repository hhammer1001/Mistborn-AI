/** WoA rating exploration: randomized-policy experiment for the Anvil WoA
 * layer. Every game draws an independent random rating delta for each WoA
 * card (for the Anvil seat under test), plays Anvil vs the seat-opposite
 * reference bot with the expansion on, and logs (deltas, outcome, buys).
 * Because the deltas are randomized, regressing win on them estimates the
 * causal effect of each card's rating on win rate (woaFit.py).
 *
 * Run: npx tsx src/engine/woaExplore.ts <seat first|second> <shard> <games> <seedBase> [centerJson] [halfWidth]
 * Output: JSON lines on stdout.
 */
import { readFileSync } from "fs";
import { Game, type PlayerFactory } from "./game";
import { resetCardIds } from "./card";
import { Player } from "./player";
import { createAnvilBot, setAnvilWoaRatings } from "./anvilBot";
import { createSquashV3Bot } from "./squashV3Bot";
import { createZoomBot } from "./zoomBot";
import { WOA_CARD_NAMES } from "./data/woaDeck";
import { CHARACTERS } from "./types";
import { Rng } from "./rng";

const [seat, shardS, gamesS, seedBaseS, centerPath, halfS] = process.argv.slice(2);
const shard = Number(shardS), games = Number(gamesS), seedBase = Number(seedBaseS);
const center: Record<string, number> = centerPath && centerPath !== "-" ? JSON.parse(readFileSync(centerPath, "utf8")) : {};
const half = Number(halfS ?? 3);
const DEFAULT_CENTER = 2; // base buffer is ~1.5; WoA cards rate ~0 without the layer
const CARDS = [...WOA_CARD_NAMES].sort();
const LEVELS = process.env.WOA_LEVELS ? process.env.WOA_LEVELS.split(",").map(Number) : null;
const KEEP = Number(process.env.WOA_KEEP ?? 0.55);
const BINARY = process.env.WOA_BINARY ? process.env.WOA_BINARY.split(",").map(Number) : null;
const CH = [...CHARACTERS];
const anvilSeat = seat === "first" ? 0 : 1;
const opp: PlayerFactory = (anvilSeat === 0 ? createZoomBot : createSquashV3Bot) as PlayerFactory;

for (let i = 0; i < games; i++) {
  const seed = seedBase + (shard * games + i) * 7919;
  const rng = new Rng(seed ^ 0x5bd1e995);
  const deltas: Record<string, number> = {};
  for (const c of CARDS) {
    // WOA_BINARY="p,on,off": each card independently switched on (rating
    // `on`, a firm buy) with probability p, else `off` (never bought).
    // WOA_LEVELS="l1,l2,...": keep the center rating with prob WOA_KEEP,
    // else jump to a uniformly chosen level (rating-level tuning around a
    // candidate policy, measured in its own context).
    if (LEVELS) {
      const keep = rng.next() < KEEP;
      deltas[c] = keep ? (center[c] ?? DEFAULT_CENTER) : LEVELS[Math.floor(rng.next() * LEVELS.length)];
      continue;
    }
    deltas[c] = BINARY ? (rng.next() < BINARY[0] ? BINARY[1] : BINARY[2])
      : (center[c] ?? DEFAULT_CENTER) + (rng.next() * 2 - 1) * half;
  }
  setAnvilWoaRatings(seat as "first" | "second", deltas);
  resetCardIds();
  const cA = CH[Math.floor(rng.next() * CH.length)];
  let cO = CH[Math.floor(rng.next() * CH.length)];
  if (cO === cA) cO = CH[(CH.indexOf(cA) + 1) % CH.length];
  const factories: [PlayerFactory, PlayerFactory] = anvilSeat === 0 ? [createAnvilBot as PlayerFactory, opp] : [opp, createAnvilBot as PlayerFactory];
  const chars = anvilSeat === 0 ? [cA, cO] : [cO, cA];
  try {
    const g = new Game({ playerFactories: factories, names: anvilSeat === 0 ? ["Anvil", "Opp"] : ["Opp", "Anvil"], chars, seed, woa: true });
    const w = g.play();
    const me = g.players[anvilSeat] as Player;
    const owned: Record<string, number> = {};
    for (const c of [...me.deck.cards, ...me.deck.hand, ...me.deck.discard, ...me.allies]) {
      if (WOA_CARD_NAMES.has(c.name)) owned[c.name] = (owned[c.name] ?? 0) + 1;
    }
    console.log(JSON.stringify({ seed, cA, cO, win: w.name === "Anvil" ? 1 : 0, turns: g.turncount, d: CARDS.map((c) => +deltas[c].toFixed(3)), owned }));
  } catch (e) {
    console.error(`ERR seed ${seed}: ${(e as Error).message}`);
  }
}
