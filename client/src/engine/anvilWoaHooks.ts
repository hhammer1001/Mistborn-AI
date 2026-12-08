/**
 * Anvil's Well of Ascension decision policies — the expansion's choice hooks
 * (pickCardIn / metalPickIn / confirmIn) and Item timing. Both Anvil seat
 * classes delegate here (one implementation, CLAUDE.md), and only in WoA
 * games with the layer enabled; otherwise the Player defaults apply.
 *
 * The Player defaults decline almost every optional choice (Covert Soothe's
 * search never eliminates, Electrum never discards, Researcher / Tracker never
 * exchange) and Items auto-play first, which fires Supply Cache's refresh
 * before any metal is spent. These replace them with rating-driven choices.
 */

import type { Player } from "./player";
import type { Game } from "./game";
import { Ally, Funding, Item, type Card } from "./card";
import type { GameActionInternal } from "./types";

export type RateFn = (c: Card) => number;

/** Tunables (A/B harnesses may flip individual policies off). */
export const AnvilWoaHooks = {
  /** Rating-driven card picks (search_elim, electrum, exchanges). */
  picks: true,
  /** Defer Supply Cache until metals are spent, Aluminum until turn end. */
  itemTiming: true,
  /** Rating margin an exchange must clear to be worth the swap. */
  exchangeMargin: 1.0,
};

function lowest(cards: Card[], rate: RateFn): number {
  let best = -1, bestR = Infinity;
  cards.forEach((c, i) => {
    const r = c instanceof Funding ? -1 : rate(c);
    if (r < bestR) { bestR = r; best = i; }
  });
  return best;
}

function highest(cards: Card[], rate: RateFn): number {
  let best = -1, bestR = -Infinity;
  cards.forEach((c, i) => {
    const r = c instanceof Funding ? -1 : rate(c);
    if (r > bestR) { bestR = r; best = i; }
  });
  return best;
}

/** Returns the pick, or undefined to fall back to the Player default. */
export function woaPickCard(bot: Player, kind: string, cards: Card[], optional: boolean, rate: RateFn, buffer: number): number | undefined {
  if (!AnvilWoaHooks.picks || cards.length === 0) return undefined;
  switch (kind) {
    case "search_elim": {
      // Covert Soothe: thin a Funding, else the weakest below-buffer non-ally.
      const deckSize = bot.deck.cards.length + bot.deck.hand.length + bot.deck.discard.length;
      if (deckSize < 7) return -1;
      const f = cards.findIndex((c) => c instanceof Funding);
      if (f >= 0) return f;
      const i = lowest(cards, rate);
      return i >= 0 && !(cards[i] instanceof Ally) && rate(cards[i]) < buffer * 0.5 ? i : -1;
    }
    case "electrum_discard": {
      // Cycle dead weight off the top: Fundings and clearly weak cards.
      const i = cards.findIndex((c) => c instanceof Funding);
      if (i >= 0) return i;
      const j = lowest(cards, rate);
      return j >= 0 && !(cards[j] instanceof Item) && rate(cards[j]) < 0 ? j : -1;
    }
    case "electrum_order":
      return Math.max(0, highest(cards, rate));
    case "exchange_top": {
      // Researcher: we may look at the top card (ongoing). Swap the weakest
      // hand card for it when the top card is clearly better.
      const top = bot.deck.cards[0];
      if (!top) return -1;
      const i = lowest(cards, rate);
      if (i < 0) return -1;
      const give = cards[i] instanceof Funding ? 0 : rate(cards[i]);
      return rate(top) > give + AnvilWoaHooks.exchangeMargin ? i : -1;
    }
    case "exchange_elim_give": {
      // Tracker: give the hand card with the best upgrade available among
      // same-cost eliminated cards (the take pick then grabs the best one).
      const trash = bot.game.market.discard;
      let best = -1, bestGain = AnvilWoaHooks.exchangeMargin;
      cards.forEach((c, i) => {
        const give = c instanceof Funding ? 0 : rate(c);
        for (const t of trash) {
          if (t.cost !== c.cost || t instanceof Funding) continue;
          const gain = rate(t) - give;
          if (gain > bestGain) { bestGain = gain; best = i; }
        }
      });
      return best;
    }
    case "exchange_elim_take":
      return Math.max(0, highest(cards, rate));
    case "traverse_discard":
      // Traverse: a boxing per discard. Fundings refund their money, so only
      // discard cards that can't do anything this turn: never a fresh ally.
      return pickExcludingAllies(bot, cards, (cs) => {
        const i = cs.findIndex((c) => !(c instanceof Funding) && rate(c) < 0);
        return i;
      });
    case "use_any_ally":
    case "market_ally":
    case "elim_top_cost":
    case "search_ally":
      return undefined; // default (most expensive) is reasonable
    default:
      return optional ? undefined : undefined;
  }
}

/** Disciple: count the flared token as the metal that unlocks the most.
 * `others` excludes the flared metal m; unlock(m) is the stay-put value. */
export function woaDiscipleMetal(others: number[], unlock: (m: number) => number): number {
  const flared = [0, 1, 2, 3, 4, 5, 6, 7].find((m) => !others.includes(m)) ?? -1;
  const stay = flared >= 0 ? unlock(flared) : 0;
  let best = -1, bestV = stay + 0.5;
  for (const m of others) {
    const v = unlock(m);
    if (v > bestV) { bestV = v; best = m; }
  }
  return best;
}

/** Discard-effect choices may include allies that entered play this turn
 * and haven't acted (rules change c6836819). Discarding one gives up a
 * permanent ally and undoes its on-play effects just to cycle a card —
 * Anvil never wants that, so it picks among the other choices only. Maps
 * the pick back to an index into the full list. */
export function pickExcludingAllies(bot: Player, choices: Card[], pick: (cs: Card[]) => number): number {
  const keep: number[] = [];
  choices.forEach((c, i) => { if (!(c instanceof Ally && bot.allies.includes(c))) keep.push(i); });
  if (keep.length === choices.length) return pick(choices);
  const j = pick(keep.map((i) => choices[i]));
  return j >= 0 && j < keep.length ? keep[j] : -1;
}

function spentTokens(bot: Player): number {
  let n = 0;
  for (let m = 0; m < 8; m++) if (bot.metalTokens[m] === 2 || bot.metalTokens[m] === 4) n++;
  return n;
}

const DEFER_TO_END = new Set(["Aluminum"]);

/** Item timing for Anvil's chooseAction. `select` is the bot's own pick
 * over non-item actions. Returns the action to play. */
export function woaChooseAction(
  bot: Player,
  actions: GameActionInternal[],
  game: Game,
  select: (as: GameActionInternal[], g: Game) => GameActionInternal,
): GameActionInternal {
  const items = actions.filter((a) => a.type === "play_item");
  if (items.length === 0) return select(actions, game);
  if (!AnvilWoaHooks.itemTiming) return items[0];
  const name = (a: GameActionInternal) => ("card" in a ? a.card.name : "");
  const now = items.find((a) => name(a) !== "Supply Cache" && !DEFER_TO_END.has(name(a)));
  if (now) return now;
  const cache = items.find((a) => name(a) === "Supply Cache");
  if (cache && spentTokens(bot) >= 2) return cache;
  const rest = actions.filter((a) => a.type !== "play_item");
  const pick = rest.length > 0 ? select(rest, game) : null;
  if (!pick || pick.type === "end_actions") return cache ?? items[0];
  return pick;
}
