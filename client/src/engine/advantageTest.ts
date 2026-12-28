/**
 * advantageTest.ts — checks for the win-chance tools.
 *
 * Run: npx tsx client/src/engine/advantageTest.ts
 *
 * Asserts:
 *  - the win-chance estimate doesn't change when hidden cards are re-dealt
 *  - reading it leaves the game untouched
 *  - a finished game rebuilds from its saved log, and with the bot tape it
 *    still rebuilds after the bot's behavior changes
 *  - undone moves leave the tape
 *  - scoring Anvil's own turn against itself shows no difference
 */

import { GameSession } from "./session";
import { snapshotGame } from "./gameSnapshot";
import { advantage, advantageInput } from "./advantageModel";
import { cloneForPlayout } from "./fairPlayout";
import { redealHidden } from "./hiddenCards";
import { collectTurns, scoreTurn, tallyGap, addTally, EMPTY_TALLY } from "./gameReview";
import { replaySavedMatch, type MatchPlayerRow, type MatchRow } from "./matchReplay";
import { AnvilSecondBot, SpendOverSaveConfig } from "./anvilBot";
import { resetCardIds } from "./card";
import { Rng } from "./rng";
import type { PromptNeeded } from "./prompt";

function assert(cond: unknown, msg: string): void {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exit(1); }
}

/** Play a session with a clumsy random human against Anvil. */
function playRandomHuman(seed: number, woa: boolean, onTurn?: (s: GameSession) => void): GameSession {
  resetCardIds();
  const rng = new Rng(seed);
  const s = new GameSession({
    seed, woa, firstPlayer: (seed % 2) as 0 | 1,
    players: [{ kind: "human", name: "Me", character: "Vin" }, { kind: "bot_anvil", name: "Bot", character: "Prodigy" }],
  });
  for (let step = 0; step < 4000 && s.phase !== "game_over"; step++) {
    const st = s.getState(0) as Record<string, never>;
    switch (s.phase) {
      case "actions": {
        onTurn?.(s);
        const n = (st.availableActions as unknown[]).length;
        s.playAction(0, rng.nextInt(n));
        if (s.canUndo() && rng.next() < 0.1) s.undo();
        break;
      }
      case "damage": s.assignDamage(0, -1); break;
      case "sense_defense": s.resolveSense(0, []); break;
      case "cloud_defense": s.resolveCloud(0, []); break;
      case "ally_defense": s.resolveAllyDefense(0, -1); break;
      case "awaiting_prompt": {
        const prompt = st.prompt as unknown as ReturnType<PromptNeeded["toJSON"]>;
        const opt = prompt.options[rng.nextInt(prompt.options.length)];
        s.respondToPrompt(0, prompt.type, opt ? opt.index : -1);
        break;
      }
    }
  }
  return s;
}

function savedRows(s: GameSession): [MatchRow, MatchPlayerRow[]] {
  const g = s.game;
  const match: MatchRow = {
    id: "test", botStrategy: "anvil", seed: g.seed, woa: g.woa, firstPlayerIndex: s.firstPlayer,
    turnCount: g.turncount, winnerIndex: g.winner!.turnOrder, victoryType: g.victoryType, forfeiter: -1,
    actionLog: JSON.parse(JSON.stringify(s.getSavedActionLog())),
  };
  const players = s.players.map((p, i) => ({
    matchId: "test", playerIndex: i, name: p.name, character: p.character, isBot: i === 1,
    training: p.training, missionRanks: g.missions.map((m) => m.playerRanks[i]),
  }));
  return [match, players];
}

/** `botRngs: false` skips the bots' private random streams, which a taped
 *  replay never consumes because the bot isn't asked to think. */
const canon = (s: GameSession, botRngs = true) => {
  const snap = snapshotGame(s.game);
  return JSON.stringify({ ...snap, cardStates: [...snap.cardStates.entries()], botRngs: botRngs ? snap.botRngs : null });
};
const sortedInput = (x: { idx: number[]; val: number[] }) =>
  JSON.stringify(x.idx.map((i, k) => [i, x.val[k].toFixed(9)]).sort((a, b) => Number(a[0]) - Number(b[0])));

function testHiddenInfo(): void {
  let positions = 0;
  for (const [seed, woa] of [[11, false], [12, true], [13, true]] as const) {
    playRandomHuman(seed, woa, (s) => {
      if (positions++ % 7) return;
      const before = canon(s);
      const value = advantage(s.players[0], s.game);
      assert(value !== null && value > 0 && value < 1, `estimate available (${value})`);
      assert(canon(s) === before, "reading the estimate leaves the game untouched");
      const base = cloneForPlayout(s.game);
      for (let k = 0; k < 3; k++) {
        const g = cloneForPlayout(s.game);
        redealHidden(g, 0, 1000 * positions + k);
        assert(sortedInput(advantageInput(g.players[0], g)) === sortedInput(advantageInput(base.players[0], base)),
          "estimate ignores the opponent's hand and every draw pile's order");
      }
    });
  }
  console.log(`OK estimate uses only visible information (${positions} positions)`);
}

function testTape(): void {
  let brokeWithoutTape = 0, games = 0;
  for (let seed = 21; seed < 33; seed++) {
    const s = playRandomHuman(seed, seed % 2 === 0);
    if (!s.game.winner) continue;
    games++;
    const [match, players] = savedRows(s);
    const same = replaySavedMatch(match, players);
    assert(same.ok, `seed ${seed}: replay with tape (${same.reason})`);
    assert(canon(same.session!, false) === canon(s, false), `seed ${seed}: replay ends in the identical state`);

    // Change how the bot plays, as an update would.
    const margin = AnvilSecondBot.valueVetoMargin;
    const chars = [...SpendOverSaveConfig.chars], woaChars = [...SpendOverSaveConfig.woaChars];
    AnvilSecondBot.valueVetoMargin = 0.01;
    SpendOverSaveConfig.chars.clear(); SpendOverSaveConfig.woaChars.clear();
    try {
      const changed = replaySavedMatch(match, players);
      assert(changed.ok, `seed ${seed}: tape survives a bot change (${changed.reason})`);
      const untaped = { ...match, actionLog: match.actionLog!.filter((e) => e.type !== "bot_tape") };
      if (!replaySavedMatch(untaped, players).ok) brokeWithoutTape++;
    } finally {
      AnvilSecondBot.valueVetoMargin = margin;
      chars.forEach((c) => SpendOverSaveConfig.chars.add(c)); woaChars.forEach((c) => SpendOverSaveConfig.woaChars.add(c));
    }
  }
  assert(games >= 8 && brokeWithoutTape > 0, `the bot change was a real one (${brokeWithoutTape}/${games})`);
  console.log(`OK bot tape: ${games} games rebuild after a bot change (${brokeWithoutTape} would not without it)`);
}

function testReviewNull(): void {
  const s = playRandomHuman(41, true);
  const [match, players] = savedRows(s);
  const { ok, reason, turns } = collectTurns(match, players, 0);
  assert(ok && turns.length > 2, `turns collected (${reason})`);
  // Swap in Anvil's own turn as "yours": the scorer should see no gap.
  let total = EMPTY_TALLY;
  for (const t of turns.slice(0, 8)) {
    const g = cloneForPlayout(t.start);
    const p = g.players[0];
    let end = g;
    for (;;) {
      const a = p.chooseAction(p.availableActions(g), g);
      if (a.type === "end_actions") { end = cloneForPlayout(g); break; }
      p.performAction(a, g);
      g.drainPendingKills();
      if (g.winner) break;
    }
    if (g.winner) continue;
    const targets: number[] = [];
    p.performAction(p.availableActions(g).find((a) => a.type === "end_actions")!, g);
    const pick = p.assignDamageIn.bind(p);
    p.assignDamageIn = (ts) => { const v = pick(ts); targets.push(v); return v; };
    p.assignDamage(g);
    total = addTally(total, scoreTurn({ ...t, end, damage: targets }, 0, 0, 10));
  }
  const { gap, se } = tallyGap(total);
  assert(total.anvil > 0 && total.anvil < total.samples, "the null test covers undecided positions");
  assert(Math.abs(gap) < 3.5 * Math.max(se, 0.01), `Anvil vs itself shows no gap (${gap.toFixed(3)} ± ${se.toFixed(3)})`);
  console.log(`OK review null test: ${(gap * 100).toFixed(1)} ± ${(se * 100).toFixed(1)} points over ${total.samples} deals`);
}

testHiddenInfo();
testTape();
testReviewNull();
console.log("All advantage tests passed");
