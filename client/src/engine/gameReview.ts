/**
 * gameReview.ts — turn-by-turn review of a finished match.
 *
 * For each of the player's turns: replay to the start of the turn, then many
 * times over compare "you play the turn as you did" with "Anvil plays this
 * turn", dealing the same random hidden cards to both and letting Anvil
 * finish the game. That gives the player's win chance before and after each
 * turn (the graph) and what each turn cost or gained (the list).
 */

import { BurnLedger, type MoveUse } from "./burnLedger";
import type { Game } from "./game";
import type { GameActionInternal } from "./types";
import { METAL_NAMES } from "./types";
import { replaySavedMatch, type MatchPlayerRow, type MatchRow } from "./matchReplay";
import {
  anvilFinishesTurn, cloneForPlayout, playToEnd, resolveTurnEnd,
} from "./fairPlayout";
import type { Player } from "./player";
import { redealHidden } from "./hiddenCards";
import { splitSeed } from "./rng";

/** One move of a turn, as the review lists it. */
export interface Move {
  text: string;
  /** Whether anything came of it, for burns, flares and refreshes. */
  use: MoveUse;
}

/** One of the player's turns, ready to be scored. */
export interface TurnPosition {
  turn: number;
  /** Moves the player made, in order. */
  yours: Move[];
  start: Game;
  /** Just before the turn ended (or the final state if it ended the game). */
  end: Game;
  /** Targets picked in the damage step (-1 = done, -2 = no damage to face). */
  damage: number[];
  marketAtStart: Set<number>;
}

export interface TurnTally {
  samples: number;
  /** Wins (a never-ending game counts half). */
  yours: number;
  anvil: number;
  /** Sum of squared per-deal differences, for the error bar. */
  diffSq: number;
}

/** `anvil` leaves out metals it burned and never used, and refreshes that only undo that. */
export interface TurnInfo { turn: number; yours: string[]; anvil: string[]; sameMoves: boolean }

export interface CollectedMatch { ok: boolean; reason?: string; turns: TurnPosition[] }

export const EMPTY_TALLY: TurnTally = { samples: 0, yours: 0, anvil: 0, diffSq: 0 };

export function addTally(a: TurnTally, b: TurnTally): TurnTally {
  return {
    samples: a.samples + b.samples, yours: a.yours + b.yours,
    anvil: a.anvil + b.anvil, diffSq: a.diffSq + b.diffSq,
  };
}

/** Your turn minus Anvil's turn, in win chance, with its standard error. */
export function tallyGap(t: TurnTally): { gap: number; se: number } {
  if (t.samples === 0) return { gap: 0, se: 1 };
  const gap = (t.yours - t.anvil) / t.samples;
  return { gap, se: Math.sqrt(Math.max(t.diffSq / t.samples - gap * gap, 0) / t.samples) };
}

/** Listed in the order a turn usually runs, which is also how the review sorts moves. */
const VERB: Partial<Record<GameActionInternal["type"], string>> = {
  burn_metal: "Burn", burn_card: "Burn", flare_metal: "Flare", refresh_metal: "Refresh with", use_atium: "Atium as",
  use_metal: "Use", play_item: "Play", ally_ability_1: "Ally", ally_ability_2: "Ally",
  char_ability_1: "Character ability I", char_ability_3: "Character ability III",
  mission_fadrex: "Fadrex City perk", mission_well: "The Well perk",
  use_boxing: "Spend a boxing", buy_boxing: "Bank a boxing",
  buy: "Buy", buy_with_boxings: "Buy", buy_eliminate: "Buy & eliminate", buy_elim_boxings: "Buy & eliminate",
  advance_mission: "Advance",
};
const VERB_ORDER = [...new Set(Object.values(VERB))];

export function describeMove(a: GameActionInternal): string {
  const target = "card" in a ? a.card.name : "mission" in a ? a.mission.name
    : "metalIndex" in a ? METAL_NAMES[a.metalIndex] : "";
  return [VERB[a.type] ?? a.type, target].filter(Boolean).join(" ");
}

/** Collapse repeats: ["Advance X","Advance X"] -> ["Advance X ×2"]. */
export function condenseMoves(moves: string[]): string[] {
  const counts = new Map<string, number>();
  for (const m of moves) counts.set(m, (counts.get(m) ?? 0) + 1);
  return [...counts].map(([m, n]) => (n > 1 ? `${m} ×${n}` : m));
}

export interface ComparedMove {
  name: string;
  count: number;
  /** The other list doesn't have this move at all. */
  unique: boolean;
}

/** Sort condensed moves by kind, then name, and mark what `other` lacks. */
export function compareMoves(moves: string[], other: string[]): ComparedMove[] {
  const parse = (text: string) => {
    const [, name, n] = /^(.*?)(?: ×(\d+))?$/.exec(text)!;
    return { name, count: Number(n ?? 1) };
  };
  const rank = (name: string) => {
    const verb = VERB_ORDER.filter((v) => name === v || name.startsWith(`${v} `)).sort((a, b) => b.length - a.length)[0];
    return verb ? VERB_ORDER.indexOf(verb) : VERB_ORDER.length;
  };
  const theirs = new Set(other.map((text) => parse(text).name));
  return moves.map(parse)
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))
    .map((m) => ({ ...m, unique: !theirs.has(m.name) }));
}

/** Collects a turn's moves as they are performed. */
class MoveLog {
  private readonly ledger = new BurnLedger();
  private readonly texts: string[] = [];

  perform(p: Player, action: GameActionInternal, run: () => void): void {
    const text = describeMove(action);
    this.ledger.run(p, action, run); // throws when it needs a prompt; re-run later
    this.texts.push(text);
  }

  moves(): Move[] {
    const uses = this.ledger.uses();
    return this.texts.map((text, i) => ({ text, use: uses[i] }));
  }
}

export function collectTurns(m: MatchRow, mps: MatchPlayerRow[], seat: 0 | 1): CollectedMatch {
  const turns: TurnPosition[] = [];
  let cur: TurnPosition | null = null;
  let log = new MoveLog();

  const { ok, reason, session } = replaySavedMatch(m, mps, {
    onStart: (s) => {
      const me = s.players[seat];
      const perform = me.performAction.bind(me);
      me.performAction = (action, game) => {
        if (!cur || game !== s.game || cur.turn !== game.turncount) { perform(action, game); return; }
        log.perform(me, action, () => perform(action, game));
        cur.yours = log.moves();
      };
      const endActions = me.endActions.bind(me);
      me.endActions = () => {
        if (cur?.turn === s.game.turncount) { cur.end = cloneForPlayout(s.game); cur.damage = []; }
        return endActions();
      };
    },
    onEvent: (s, ev) => {
      const g = s.game;
      if (ev.type === "damage" && ev.playerIndex === seat && cur?.turn === g.turncount) {
        const target = ev.args.targetIndex as number;
        if (target >= -2) cur.damage.push(target);
        return;
      }
      if (ev.type === "forfeit" || s.phase !== "actions" || s.activePlayer !== seat || cur?.turn === g.turncount) return;
      const start = cloneForPlayout(g);
      log = new MoveLog();
      cur = {
        turn: g.turncount, yours: [], start, end: start, damage: [],
        marketAtStart: new Set(g.market.hand.map((c) => c.id)),
      };
      turns.push(cur);
    },
  });
  if (!ok || !session) return { ok: false, reason, turns: [] };

  const last = turns[turns.length - 1];
  if (last && last.end === last.start) {
    // The game stopped mid-turn: a win on the spot counts, a forfeit doesn't.
    if (session.game.winner && session.game.victoryType !== "F") last.end = cloneForPlayout(session.game);
    else turns.pop();
  }
  return { ok: true, turns };
}

/** What Anvil would do from the same start, seeing only what you saw. */
export function anvilTurn(pos: TurnPosition, seat: 0 | 1): Move[] {
  const g = cloneForPlayout(pos.start);
  const p = g.players[seat];
  const log = new MoveLog();
  while (!g.winner) {
    const action = p.chooseAction(p.availableActions(g), g);
    if (action.type === "end_actions") break;
    log.perform(p, action, () => p.performAction(action, g));
    g.drainPendingKills();
  }
  return log.moves();
}

export function turnInfo(pos: TurnPosition, seat: 0 | 1): TurnInfo {
  const anvil = anvilTurn(pos, seat);
  const texts = (moves: Move[]) => moves.map((m) => m.text);
  const matters = (moves: Move[]) => texts(moves.filter((m) => m.use !== "idle")).sort().join();
  return {
    turn: pos.turn, yours: condenseMoves(texts(pos.yours)),
    anvil: condenseMoves(texts(anvil.filter((m) => m.use === "used"))),
    sameMoves: matters(pos.yours) === matters(anvil),
  };
}

/** Finish the player's own turn the way they did: end it, then hit the
 *  targets they hit. */
function finishYourTurn(g: Game, seat: 0 | 1, damage: number[]): void {
  if (g.winner) return;
  const p = g.players[seat];
  const end = p.availableActions(g).find((a) => a.type === "end_actions");
  if (!end) throw new Error("no end action");
  p.performAction(end, g);
  g.drainPendingKills();
  const queue = [...damage];
  p.assignDamageIn = () => {
    const target = queue.shift() ?? -1;
    if (target === -2) { p.curDamage = 0; return -1; }
    return target;
  };
  resolveTurnEnd(g, p);
  delete (p as Partial<typeof p>).assignDamageIn; // back to Anvil's own method
}

/** Score samples [from, to) of a turn. Sample k uses the same deal for both. */
export function scoreTurn(pos: TurnPosition, seat: 0 | 1, from: number, to: number): TurnTally {
  const tally = { ...EMPTY_TALLY };
  const value = (winner: number | null) => (winner === null ? 0.5 : winner === seat ? 1 : 0);
  for (let k = from; k < to; k++) {
    const seed = splitSeed(pos.turn * 100_003 + k, "review");
    const mine = cloneForPlayout(pos.end);
    if (!mine.winner) {
      redealHidden(mine, seat, seed, pos.marketAtStart);
      finishYourTurn(mine, seat, pos.damage);
    }
    const bot = cloneForPlayout(pos.start);
    redealHidden(bot, seat, seed);
    anvilFinishesTurn(bot, seat);

    const a = value(playToEnd(mine, 1 - seat));
    const b = value(playToEnd(bot, 1 - seat));
    tally.samples++;
    tally.yours += a;
    tally.anvil += b;
    tally.diffSq += (a - b) ** 2;
  }
  return tally;
}
