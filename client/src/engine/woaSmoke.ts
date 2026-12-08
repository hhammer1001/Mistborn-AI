/** Smoke test: bot-vs-bot games with the Well of Ascension expansion in the
 *  market. Verifies every expansion card resolves without throwing or
 *  looping, and reports how often each one was actually played.
 *
 *  Run: npx tsx src/engine/woaSmoke.ts [gamesPerPairing]
 */

import { Game, type PlayerFactory } from "./game";
import { resetCardIds, Action, Ally, Item } from "./card";
import { Player } from "./player";
import { createAnvilBot } from "./anvilBot";
import { createHulkX90 } from "./hulkX90Bot";
import { Twonky } from "./bot";
import { RandomBot } from "./randomBot";
import { SquashBot } from "./squashBot";
import { ZoomBot } from "./zoomBot";
import { SynergyBotPrime } from "./synergyBot";
import { WOA_CARD_NAMES } from "./data/woaDeck";
import { CHARACTERS } from "./types";
import type { GameActionInternal } from "./types";

const argv = (globalThis as unknown as { process?: { argv: string[] } }).process?.argv ?? [];
const GAMES = Number(argv[2] ?? 6);

const BOTS: Record<string, PlayerFactory> = {
  anvil: createAnvilBot,
  hulk: createHulkX90,
  twonky: (d, g, t, n, c) => new Twonky(d, g, t, n, c),
  random: (d, g, t, n, c) => new RandomBot(d, g, t, n, c),
  squash: (d, g, t, n, c) => new SquashBot(d, g, t, n, c),
  zoom: (d, g, t, n, c) => new ZoomBot(d, g, t, n, c),
  synergy: (d, g, t, n, c) => new SynergyBotPrime(d, g, t, n, c),
};

// Count real (non-simulated) plays of expansion cards and guard against
// runaway turns.
const played = new Map<string, number>();
let actionsThisTurn = 0;
const origPerform = Player.prototype.performAction;
Player.prototype.performAction = function (this: Player, action: GameActionInternal, game: Game) {
  const sim = (this as Player & { _simulating?: boolean })._simulating;
  if (!sim) {
    if (++actionsThisTurn > 3000) throw new Error(`runaway turn: ${action.type}`);
    if (action.type === "end_actions") actionsThisTurn = 0;
    const card = "card" in action ? action.card : null;
    const fires =
      (action.type === "use_metal" || action.type === "play_item" ||
       action.type === "ally_ability_1" || action.type === "ally_ability_2");
    if (card && fires && WOA_CARD_NAMES.has(card.name)) {
      played.set(card.name, (played.get(card.name) ?? 0) + 1);
    }
  }
  return origPerform.call(this, action, game);
};

let total = 0, errs = 0, timeouts = 0, totalTurns = 0;
const bought = new Map<string, number>();
const botNames = Object.keys(BOTS);
for (let bi = 0; bi < botNames.length; bi++) {
  const a = botNames[bi];
  const b = botNames[(bi + 1) % botNames.length];
  for (let s = 0; s < GAMES; s++) {
    resetCardIds();
    actionsThisTurn = 0;
    const chars = [CHARACTERS[(s * 3) % CHARACTERS.length], CHARACTERS[(s * 5 + 1) % CHARACTERS.length]];
    try {
      const game = new Game({
        playerFactories: [BOTS[a], BOTS[b]], names: [a, b], chars, seed: 9000 + s * 17 + bi, woa: true,
      });
      game.play();
      total++;
      totalTurns += game.turncount;
      if (game.victoryType === "T") timeouts++;
      for (const p of game.players) {
        for (const c of [...p.deck.cards, ...p.deck.hand, ...p.deck.discard, ...p.allies]) {
          if (WOA_CARD_NAMES.has(c.name)) bought.set(c.name, (bought.get(c.name) ?? 0) + 1);
        }
      }
    } catch (e) {
      errs++;
      if (errs <= 8) console.error(`ERR ${a} vs ${b} seed ${s}: ${(e as Error).stack?.split("\n").slice(0, 4).join(" | ")}`);
    }
  }
}

console.log(`games=${total} errors=${errs} turn-limit=${timeouts} avgTurns=${(totalTurns / Math.max(1, total)).toFixed(1)}`);
const names = [...WOA_CARD_NAMES].sort();
for (const n of names) {
  console.log(`${n.padEnd(18)} owned-at-end=${String(bought.get(n) ?? 0).padStart(3)}  abilities-fired=${played.get(n) ?? 0}`);
}
void Action; void Ally; void Item;
