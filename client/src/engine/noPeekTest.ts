/**
 * No bot may use cards it can't see.
 *
 * Plays whole games. Every time a bot decides something, ask it again with
 * only the hidden cards changed (the opponent's hand, both draw piles, the
 * market deck): the answer has to be the same. Covers moves and the choices
 * made while a move resolves.
 *
 * Run: npx tsx client/src/engine/noPeekTest.ts
 */
import { Game, type PlayerFactory } from "./game";
import { resetCardIds } from "./card";
import type { Player } from "./player";
import { createAnvilBot } from "./anvilBot";
import { createHulkX90 } from "./hulkX90Bot";
import { SquashBot } from "./squashBot";
import { SquashV2Bot } from "./squashV2Bot";
import { ZoomBot } from "./zoomBot";
import { SynergyBotPrime } from "./synergyBot";
import { Twonky } from "./bot";
import { withHiddenDealt } from "./hiddenCards";
import { CHARACTERS } from "./types";

type AnyFn = (...args: unknown[]) => unknown;
type Bot = Player & { _simulating?: boolean };

/** Decisions whose arguments and answers only involve cards in plain view.
 *  (eliminateIn answers with a position in hand-then-discard: also visible.) */
const CHOICES = [
  "chooseAction", "assignDamageIn", "senseCheckIn", "killEnemyAllyIn", "eliminateIn", "discardIn",
  "forcedDiscardIn", "pullIn", "seekIn", "pushIn", "refreshIn", "riotIn", "metalPickIn", "confirmIn", "amountIn",
];
const REDEALS = 3;

const BOTS: Record<string, PlayerFactory> = {
  anvil: createAnvilBot as PlayerFactory,
  hulk: createHulkX90 as PlayerFactory,
  squash: (d, g, t, n, c) => new SquashBot(d, g, t, n, c),
  squashV2: (d, g, t, n, c) => new SquashV2Bot(d, g, t, n, c),
  zoom: (d, g, t, n, c) => new ZoomBot(d, g, t, n, c),
  synergy: (d, g, t, n, c) => new SynergyBotPrime(d, g, t, n, c),
  twonky: (d, g, t, n, c) => new Twonky(d, g, t, n, c),
};

let failed = 0;
for (const [kind, make] of Object.entries(BOTS)) {
  let asked = 0;
  const leaks = new Map<string, number>();
  let busy = false;

  const watched: PlayerFactory = (deck, game, seat, name, character) => {
    const bot = make(deck, game, seat, name, character) as Bot;
    const methods = bot as unknown as Record<string, AnyFn>;
    const numbers = () => Object.fromEntries(Object.entries(bot).filter(([, v]) => typeof v === "number"));
    for (const method of CHOICES) {
      const original = methods[method].bind(bot);
      methods[method] = (...args: unknown[]) => {
        if (busy || bot._simulating) return original(...args);
        busy = true;
        try {
          const g = bot.game;
          // Same starting point for every ask, including the bot's own dice.
          const dice = (bot as unknown as { rng?: { clone(): unknown } }).rng;
          const before = numbers();
          const ask = () => {
            Object.assign(bot, before);
            if (dice) (bot as unknown as { rng: unknown }).rng = dice.clone();
            return original(...args);
          };
          const elsewhere: unknown[] = [];
          for (let k = 0; k < REDEALS; k++) {
            elsewhere.push(withHiddenDealt(g, seat, 9000 + k, ask));
          }
          Object.assign(bot, before);
          if (dice) (bot as unknown as { rng: unknown }).rng = dice;
          const answer = original(...args);
          asked++;
          const same = (x: unknown) => x === answer || JSON.stringify(x) === JSON.stringify(answer);
          if (!elsewhere.every(same)) leaks.set(method, (leaks.get(method) ?? 0) + 1);
          return answer;
        } finally {
          busy = false;
        }
      };
    }
    return bot;
  };

  for (let i = 0; i < 4; i++) {
    resetCardIds();
    const chars = [CHARACTERS[(i * 2) % CHARACTERS.length], CHARACTERS[(i * 2 + 5) % CHARACTERS.length]];
    const game = new Game({ playerFactories: [watched, watched], chars, seed: 900 + i, woa: i % 2 === 0 });
    let seat = 0;
    while (!game.winner && game.turncount < 60) {
      game.turncount++;
      game.players[seat].playTurn(game);
      seat = 1 - seat;
    }
  }
  const text = [...leaks].map(([m, n]) => `${m} ×${n}`).join(", ");
  console.log(`${leaks.size ? "FAIL" : "ok  "} ${kind}: ${asked} decisions${text ? `, changed with hidden cards: ${text}` : ""}`);
  if (leaks.size) failed++;
}

if (failed) throw new Error(`${failed} bots used hidden cards`);
console.log("No-peek tests passed.");
