/**
 * advantageDataGen.ts — self-play positions for the advantage model.
 *
 * Captures the player to move at random decision points (turn starts are
 * over-sampled) and labels each with whether that player went on to win.
 * Half the games include the Well of Ascension. To cover decks Anvil
 * wouldn't build itself, some games open with random moves mixed in;
 * positions are only recorded once both sides are playing properly again, so
 * the labels stay honest.
 *
 * Run:  npx tsx client/src/engine/advantageDataGen.ts <shard> <shards> <games> <outDir>
 * Output: <outDir>/adv_<shard>.bin — Float32 records:
 *   [game, label, woa, turnStart, oldModel, n, idx × n, val × n]
 */

import { closeSync, mkdirSync, openSync, writeSync } from "fs";
import { Game, type PlayerFactory } from "./game";
import type { Player } from "./player";
import { resetCardIds } from "./card";
import { createAnvilBot } from "./anvilBot";
import { createSquashV3Bot } from "./squashV3Bot";
import { CHARACTERS } from "./types";
import { Rng, splitSeed } from "./rng";
import { advantageInput } from "./advantageModel";
import { winProb } from "./valueModel";

const [shard, shards, games] = process.argv.slice(2, 5).map(Number);
const outDir = process.argv[5];
mkdirSync(outDir, { recursive: true });
const fd = openSync(`${outDir}/adv_${shard}.bin`, "w");

const TURN_START_RATE = 0.25;
const MID_TURN_RATE = 0.025;

type Row = { seat: number; head: number[]; idx: number[]; val: number[] };

function capture(factory: PlayerFactory, rows: Row[], rng: Rng, randomUntil: number): PlayerFactory {
  return (deck, game, seat, name, character) => {
    const p = factory(deck, game, seat, name, character);
    const choose = p.chooseAction.bind(p);
    let lastTurn = -1;
    p.chooseAction = (actions, g) => {
      if ((p as Player & { _simulating?: boolean })._simulating) return choose(actions, g);
      const turnStart = g.turncount !== lastTurn;
      lastTurn = g.turncount;
      if (g.turncount <= randomUntil) {
        if (rng.next() < 0.15) return actions[rng.nextInt(actions.length)];
      } else if (rng.next() < (turnStart ? TURN_START_RATE : MID_TURN_RATE)) {
        const x = advantageInput(p, g);
        rows.push({ seat, head: [g.woa ? 1 : 0, turnStart ? 1 : 0, winProb(p, g, 1)], ...x });
      }
      return choose(actions, g);
    };
    return p;
  };
}

const t0 = Date.now();
let written = 0;
for (let i = shard; i < games; i += shards) {
  const rng = new Rng(splitSeed(i, "advantage"));
  const pick = () => CHARACTERS[rng.nextInt(CHARACTERS.length)];
  const c0 = pick();
  let c1 = pick();
  while (c1 === c0) c1 = pick();
  const randomUntil = rng.next() < 0.4 ? 1 + rng.nextInt(10) : 0;
  const opponent = rng.next() < 0.15 ? createSquashV3Bot : createAnvilBot;
  const first = rng.nextInt(2);
  const rows: Row[] = [];
  resetCardIds();
  try {
    const game = new Game({
      playerFactories: [capture(opponent, rows, rng, randomUntil), capture(createAnvilBot, rows, rng, randomUntil)],
      chars: [c0, c1], firstPlayer: first, seed: splitSeed(i, "advantage-game"), woa: i % 2 === 0,
    });
    let seat = first;
    while (!game.winner && game.turncount < 200) {
      game.turncount++;
      game.players[seat].playTurn(game);
      seat = 1 - seat;
    }
    if (!game.winner) continue;
    const won = game.winner.turnOrder;
    for (const r of rows) {
      writeSync(fd, new Uint8Array(Float32Array.from([
        i, r.seat === won ? 1 : 0, ...r.head, r.idx.length, ...r.idx, ...r.val,
      ]).buffer));
      written++;
    }
  } catch (e) {
    console.error(`game ${i}: ${(e as Error).message}`);
  }
}
closeSync(fd);
console.log(`shard ${shard}: ${written} positions in ${((Date.now() - t0) / 60000).toFixed(1)}m`);
