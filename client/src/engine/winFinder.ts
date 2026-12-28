/**
 * winFinder.ts — "can I complete my third mission this turn?"
 *
 * Anvil scores one action at a time, so it misses turns where ten small
 * plays add up to exactly the points it needs. This searches whole turns
 * instead, but only when the last points are plausibly within reach.
 *
 * It never looks at a hidden card: every search runs on a copy of the game
 * with the unseen cards dealt at random. A line that wins on every deal is a
 * sure win. One that wins on some is a gamble, worth taking only when its
 * chance beats playing on (the advantage model's estimate).
 */

import type { Game } from "./game";
import { copyPlayerState, type Player } from "./player";
import type { PlayerDeck } from "./deck";
import type { GameActionInternal } from "./types";
import { Action, Ally } from "./card";
import { restoreGame, snapshotGame } from "./gameSnapshot";
import { SearchBudget, WIN_FINDER_PLAN_STEPS, WIN_FINDER_STEPS } from "./searchBudget";
import { redealHidden } from "./hiddenCards";
import { actionKey } from "./botTape";
import { advantage } from "./advantageModel";
import { splitSeed } from "./rng";

export const WinFinderConfig = {
  enabled: true,
  /** Also take lines that need luck. */
  gambles: true,
  /** A gamble's win chance must beat playing on by this much. */
  gambleMargin: 0.03,
  /** Deals searched for a line, then deals used to measure it. */
  planDeals: 4,
  checkDeals: 24,
};

export interface WinLine { action: GameActionInternal; chance: number; sure: boolean }

const MAX_GAP = 14;
const MAX_DEPTH = 30;

/** Mission points still needed to finish every mission. */
function pointsNeeded(p: Player, g: Game): number {
  return g.missions.reduce((s, m) => s + Math.max(0, 12 - m.playerRanks[p.turnOrder]), 0);
}

function missionIn(effect: string | undefined, amount: string | undefined): number {
  if (!effect) return 0;
  const amounts = (amount ?? "").split(".");
  return effect.split(".").reduce((s, e, i) => s + (e === "Mi" ? parseInt(amounts[i] ?? "0", 10) || 0 : 0), 0);
}

/** Effects that can lead to mission points without naming any. */
const INDIRECT = /(^|\.)(C|R|A|seek|elimToMi|useOppCard|savantMarket|savantDouble|discardDraw|convince|choose|special\d+)(\.|$)/;

function reach(effect: string | undefined, amount: string | undefined): number {
  return missionIn(effect, amount) + (effect && INDIRECT.test(effect) ? 3 : 0);
}

/** Deliberately generous estimate of the points on offer this turn; only
 *  keeps the search away from turns that are clearly hopeless. */
function pointsInReach(p: Player, g: Game): number {
  let pts = p.curMission;
  for (const c of p.deck.hand) {
    const d = c.def;
    if (c instanceof Action) {
      if (c.burned) continue;
      pts += reach(d.ability1Effect, d.ability1Amount) + reach(d.ability2Effect, d.ability2Amount)
        + reach(d.ability3Effect, d.ability3Amount) + reach(d.burnEffect, d.burnAmount);
    } else if (!(c instanceof Ally)) pts += 2;
  }
  for (const a of p.allies) {
    if (a.available1) pts += reach(a.def.ability1Effect, a.def.ability1Amount);
    if (a.available2) pts += reach(a.def.ability2Effect, a.def.ability2Amount);
  }
  if (p.charAbility1 && p.training >= 5) pts += reach(p.ability1effect, p.ability1amount);
  if (p.charAbility3 && p.training >= 13) pts += reach(p.ability3effect, p.ability3amount);
  if (p.charAbility2 && p.training >= 8) {
    const money = p.curMoney + p.curBoxings + 3;
    pts += Math.max(0, ...g.market.hand.filter((c) => c.cost <= money)
      .map((c) => reach(c.def.ability1Effect, c.def.ability1Amount)));
  }
  return pts;
}

/** Copy of the game with every card `bot` can't see dealt at random. */
function dealt(bot: Player, game: Game, seed: number): { g: Game; p: Player } {
  const Bot = bot.constructor as new (d: PlayerDeck, g: Game, t: number, n?: string, c?: string) => Player;
  const g = game.clone((src, deck, copy, cardMap) => {
    const twin = new Bot(deck, copy, src.turnOrder, src.name, src.character);
    copyPlayerState(twin, src, cardMap);
    (twin as Player & { _simulating?: boolean })._simulating = true;
    return twin;
  });
  redealHidden(g, bot.turnOrder, seed);
  return { g, p: g.players[bot.turnOrder] };
}

function perform(p: Player, g: Game, a: GameActionInternal): void {
  p.performAction(a, g);
  g.drainPendingKills();
}

/** Metals that would power something the player holds, with the points at stake. */
function metalUses(p: Player): number[] {
  const uses = new Array(9).fill(0);
  const add = (m: number, v: number) => { if (m >= 0 && m < 9) uses[m] = Math.max(uses[m], v); };
  for (const c of p.deck.hand) {
    if (!(c instanceof Action) || c.burned) continue;
    const d = c.def;
    const slots = [[d.ability1Effect, d.ability1Amount], [d.ability2Effect, d.ability2Amount], [d.ability3Effect, d.ability3Amount]];
    for (let s = c.metalUsed; s < c.capacity; s++) add(c.slotMetal(s + 1), 0.5 + reach(slots[s]?.[0], slots[s]?.[1]));
  }
  for (const a of p.allies) {
    if (a.available1) add(a.metal, 0.5 + reach(a.def.ability1Effect, a.def.ability1Amount));
    if (a.available2) add(a.metal, 0.5 + reach(a.def.ability2Effect, a.def.ability2Amount));
  }
  if (p.charAbility1 && p.training >= 5) add(parseInt(p.ability1metal, 10), 0.5 + reach(p.ability1effect, p.ability1amount));
  if (p.charAbility3 && p.training >= 13) add(8, 0.5 + reach(p.ability3effect, p.ability3amount));
  return uses;
}

/** A move is one or more identical actions (advancing to the next reward). */
interface Move { action: GameActionInternal; times: number; score: number }

const FREE_GAIN = /^(Mi|M|D|H|T)(\.(Mi|M|D|H|T))*$/;

function moves(p: Player, g: Game): Move[] {
  const out: Move[] = [];
  const seen = new Set<string>();
  const uses = metalUses(p);
  const idx = p.turnOrder;
  for (const a of p.availableActions(g)) {
    let score = 0;
    let times = 1;
    switch (a.type) {
      case "advance_mission": {
        // Only worth doing early for a reward; the win itself is checked apart.
        const rank = a.mission.playerRanks[idx];
        const tier = a.mission.tiers.find((t) => t.threshold > rank);
        if (!tier) continue;
        times = tier.threshold - rank;
        if (times > p.curMission) continue;
        const first = Math.max(...a.mission.playerRanks) < tier.threshold;
        score = 1 + reach(tier.reward, "0") + (first ? reach(tier.firstReward, "0") : 0);
        break;
      }
      case "use_metal": {
        const d = a.card.def;
        const slot = [[d.ability1Effect, d.ability1Amount], [d.ability2Effect, d.ability2Amount], [d.ability3Effect, d.ability3Amount]][a.card.metalUsed];
        score = 4 + 2 * reach(slot?.[0], slot?.[1]);
        break;
      }
      case "ally_ability_1": case "ally_ability_2": case "char_ability_1": case "char_ability_3": {
        const [eff, amt] = a.type === "ally_ability_1" ? [a.card.def.ability1Effect, a.card.def.ability1Amount]
          : a.type === "ally_ability_2" ? [a.card.def.ability2Effect, a.card.def.ability2Amount]
          : a.type === "char_ability_1" ? [p.ability1effect, p.ability1amount] : [p.ability3effect, p.ability3amount];
        // Costs nothing and only adds: no need to consider anything else first.
        if (eff && FREE_GAIN.test(eff)) return [{ action: a, times: 1, score: 0 }];
        score = 4 + reach(eff, amt);
        break;
      }
      case "burn_metal": case "flare_metal": case "use_atium":
        if (uses[a.metalIndex] === 0) continue;
        score = 2 + uses[a.metalIndex] - (a.type === "use_atium" ? 0.5 : 0);
        break;
      case "burn_card": {
        const gain = missionIn(a.card.def.burnEffect, a.card.def.burnAmount);
        if (uses[a.metalIndex] === 0 && gain === 0) continue;
        score = gain * 1.5 + uses[a.metalIndex];
        break;
      }
      case "refresh_metal":
        if (uses[a.metalIndex] === 0) continue;
        score = uses[a.metalIndex] - 1;
        break;
      case "buy_eliminate": case "buy_elim_boxings": {
        const r = reach(a.card.def.ability1Effect, a.card.def.ability1Amount);
        if (r === 0) continue;
        score = 2 + r;
        break;
      }
      case "play_item": score = 3; break;
      case "mission_well": score = 2; break;
      default: continue; // plain buys, banking and ending the turn never win it
    }
    const key = actionKey(a);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ action: a, times, score });
  }
  return out.sort((x, y) => y.score - x.score);
}

function stateKey(p: Player, g: Game): string {
  return [
    p.deck.hand.map((c) => c.id + (c instanceof Action ? (c.burned ? "b" : "") + c.metalUsed : "")).sort().join(","),
    p.allies.map((a) => `${a.id}${+a.available1}${+a.available2}`).join(","),
    p.metalTokens.join(""), p.metalAvailable.join(","), p.metalBurned.join(","),
    p.curMission, p.curMoney, p.curBoxings, p.atium, p.burns, p.training,
    +p.charAbility1, +p.charAbility2, +p.charAbility3, p.woa.eliminated,
    p.deck.cards.length, p.deck.discard.length, g.market.cards.length,
    g.missions.map((m) => m.playerRanks[p.turnOrder]).join(","),
  ].join("|");
}

/** Spend mission points on unfinished missions until the game is won. */
function cashIn(p: Player, g: Game, plan: string[]): boolean {
  while (!g.winner && p.curMission > 0) {
    const a = p.availableActions(g).find((x) => x.type === "advance_mission");
    if (!a) break;
    perform(p, g, a);
    plan.push(actionKey(a));
  }
  return g.winner === p;
}

/** Depth-first search for a winning line from here. On success the game is
 *  left won and `plan` holds the line; otherwise both are unchanged. */
function search(p: Player, g: Game, plan: string[], seen: Set<string>, budget: SearchBudget, depth: number): boolean {
  if (g.winner) return g.winner === p;
  const key = stateKey(p, g);
  if (depth <= 0 || seen.has(key)) return false;
  seen.add(key);
  const length = plan.length;
  const before = snapshotGame(g);
  if (p.curMission >= pointsNeeded(p, g)) {
    if (cashIn(p, g, plan)) return true;
    plan.length = length;
    restoreGame(g, before);
  }
  for (const move of moves(p, g)) {
    if (!budget.take()) return false;
    const k = actionKey(move.action);
    try {
      let action: GameActionInternal | undefined = move.action;
      for (let i = 0; i < move.times && action && !g.winner; i++) {
        perform(p, g, action);
        plan.push(k);
        if (i + 1 < move.times) action = p.availableActions(g).find((a) => actionKey(a) === k);
      }
      if (search(p, g, plan, seen, budget, depth - 1)) return true;
    } catch {
      // A line the simulation can't play is not a line.
    }
    plan.length = length;
    restoreGame(g, before);
  }
  return false;
}

/** Play `plan` on this deal. "sure" = the line itself wins; "found" = it
 *  needed a different finish once the new cards were known. */
function tryPlan(p: Player, g: Game, plan: string[], adapt: boolean): "sure" | "found" | null {
  try {
    for (const key of plan) {
      const a = p.availableActions(g).find((x) => actionKey(x) === key);
      if (!a) break;
      perform(p, g, a);
      if (g.winner) return g.winner === p ? "sure" : null;
    }
    if (!adapt) return null;
    const budget = new SearchBudget("anvil.win", WIN_FINDER_PLAN_STEPS);
    return search(p, g, [], new Set(), budget, MAX_DEPTH) ? "found" : null;
  } catch {
    return null;
  }
}

/** Everything that can change what a player knows this turn. */
function knowledge(p: Player, g: Game): string {
  return [g.turncount, p.deck.cards.length, p.deck.discard.length, p.deck.hand.length, g.market.cards.length].join();
}

/** Where the last search came up empty: spending known cards can't create a
 *  win the full search didn't see, so wait for something new. */
const emptyAt = new WeakMap<Player, string>();

/** The first action of a line that wins the game this turn, if one is worth
 *  playing. Deterministic: the same position always gives the same answer. */
export function findWinningLine(bot: Player, game: Game, actions: GameActionInternal[]): WinLine | null {
  const cfg = WinFinderConfig;
  if (!cfg.enabled || actions.length < 2) return null;
  const needed = pointsNeeded(bot, game);
  if (needed > MAX_GAP || pointsInReach(bot, game) < needed) return null;

  const known = knowledge(bot, game);
  if (emptyAt.get(bot) === known) return null;

  const seed = (k: number, label: string) => splitSeed(game.turncount * 1009 + k, label);
  const plans = new Map<string, string[]>();
  for (let k = 0; k < cfg.planDeals; k++) {
    const { g, p } = dealt(bot, game, seed(k, "win-plan"));
    const plan: string[] = [];
    if (search(p, g, plan, new Set(), new SearchBudget("anvil.win", WIN_FINDER_STEPS), MAX_DEPTH)) {
      plans.set(plan.join(";"), plan);
    }
  }
  if (plans.size === 0) { emptyAt.set(bot, known); return null; }

  const first = (plan: string[]) => actions.find((a) => actionKey(a) === plan[0]);
  let best: WinLine | null = null;
  for (const plan of plans.values()) {
    const action = first(plan);
    if (!action) continue;
    let sure = true;
    let wins = 0;
    for (let k = 0; k < cfg.checkDeals; k++) {
      const { g, p } = dealt(bot, game, seed(k, "win-check"));
      const result = tryPlan(p, g, plan, cfg.gambles);
      if (result) wins++;
      if (result !== "sure") {
        sure = false;
        if (!cfg.gambles) break;
      }
    }
    const chance = wins / cfg.checkDeals;
    if (sure) return { action, chance, sure };
    if (!best || chance > best.chance) best = { action, chance, sure };
  }
  if (!cfg.gambles || !best) return null;
  const playOn = advantage(bot, game) ?? 1;
  return best.chance >= playOn + cfg.gambleMargin ? best : null;
}
