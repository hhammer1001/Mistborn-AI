/**
 * Win finder: two real last turns where the win was there but got missed,
 * plus the promises it makes (no peeking, no side effects, no false alarms).
 *
 * Run: npx tsx client/src/engine/winFinderTest.ts
 */
import { Game } from "./game";
import { Action, Ally, Funding, Item, resetCardIds, type Card } from "./card";
import { AnvilSecondBot } from "./anvilBot";
import type { Player } from "./player";
import { marketDeckDefs } from "./deck";
import { STARTER_DECKS } from "./data/starterDecks";
import { redealHidden } from "./hiddenCards";
import { findWinningLine } from "./winFinder";
import { actionKey } from "./botTape";
import { snapshotGame } from "./gameSnapshot";

const DEFS = [...STARTER_DECKS, ...marketDeckDefs(true)];
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failed++;
}

function make(name: string): Card {
  const def = DEFS.find((d) => d.name === name);
  if (!def) throw new Error(`no card ${name}`);
  const Kind = { 1: Funding, 2: Action, 3: Ally, 4: Item }[def.cardType as 1 | 2 | 3 | 4];
  return new (Kind as new (d: typeof def) => Card)(def);
}

interface Setup {
  character: string; training: number; atium: number; burns: number;
  hand: string[]; library: string[]; discard: string[]; allies?: string[]; ranks: number[];
}

function position(s: Setup): { game: Game; bot: Player } {
  resetCardIds();
  const game = new Game({
    playerFactories: [(d, g, t, n, c) => new AnvilSecondBot(d, g, t, n, c), (d, g, t, n, c) => new AnvilSecondBot(d, g, t, n, c)],
    chars: ["Shan", s.character], seed: 5, woa: true,
  });
  const bot = game.players[1];
  Object.assign(bot, {
    training: s.training, atium: s.atium, burns: s.burns, curMoney: 0, curBoxings: 0, curMission: 0,
    charAbility1: true, charAbility2: false, charAbility3: false,
  });
  bot.deck.hand = s.hand.map(make);
  bot.deck.cards = s.library.map(make);
  bot.deck.discard = s.discard.map(make);
  bot.allies = (s.allies ?? []).map((n) => make(n) as Ally);
  for (const a of bot.allies) { a.available1 = true; a.available2 = true; }
  game.missions.forEach((m, i) => { m.playerRanks = [0, s.ranks[i]]; });
  game.turncount = 22;
  return { game, bot };
}

const KAR: Setup = {
  character: "Kar", training: 12, atium: 1, burns: 3,
  hand: ["Unveil", "Pinpoint", "Steel Training", "Dominate", "Brawl"],
  library: ["Tin Training"], discard: [], ranks: [11, 4, 12],
};
const ZANE: Setup = {
  character: "Zane", training: 11, atium: 1, burns: 3,
  hand: ["Research", "Tin Training", "Lead", "Funding"], library: [],
  discard: ["Funding", "Funding", "Funding", "Crash", "Soar"], allies: ["Soother"], ranks: [5, 12, 12],
};

for (const [name, setup] of [["Kar: discard to draw the last card", KAR], ["Zane: Lead twice", ZANE]] as const) {
  const { game, bot } = position(setup);
  const before = JSON.stringify(snapshotGame(game));
  const line = findWinningLine(bot, game, bot.availableActions(game));
  check(`${name}: sure win found`, line?.sure === true, JSON.stringify(line?.chance));
  check(`${name}: game untouched by the search`, JSON.stringify(snapshotGame(game)) === before);

  let wins = 0;
  for (let k = 0; k < 10; k++) {
    const { game: g, bot: b } = position(setup);
    redealHidden(g, 1, 500 + k);
    b.takeActions(g);
    if (g.winner === b) wins++;
  }
  check(`${name}: Anvil wins on every deal`, wins === 10, `${wins}/10`);
}

// The answer may only depend on what the bot can see.
{
  const lucky: Setup = { ...KAR, library: ["Tin Training", "Funding", "Funding", "Steel Training"] };
  const answers = new Set<string>();
  for (let k = 0; k < 8; k++) {
    const { game, bot } = position(lucky);
    redealHidden(game, 1, k);
    const line = findWinningLine(bot, game, bot.availableActions(game));
    answers.add(line ? `${actionKey(line.action)} ${line.sure}` : "none");
  }
  check("which card is on top doesn't change whether a win is called sure",
    ![...answers].some((a) => a.endsWith("true")) || answers.size === 1, [...answers].join(" / "));
}

{
  const { game, bot } = position({ ...KAR, ranks: [0, 4, 12] });
  check("out of reach: nothing found", findWinningLine(bot, game, bot.availableActions(game)) === null);
}

if (failed) throw new Error(`${failed} win finder checks failed`);
console.log("Win finder tests passed.");
