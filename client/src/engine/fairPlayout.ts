/**
 * fairPlayout.ts — "who is winning?" answered by playing the game out.
 *
 * From one position, deal every card the player can't see at random, let
 * Anvil play both sides to the end, and count wins. Used by the game review.
 *
 * Fairness matters more than it looks: keeping even one hidden card as it
 * really fell (the opponent's hand, your next draw, a market card that a buy
 * turned over) credits a decision with luck it couldn't have known about.
 */

import type { Game } from "./game";
import { copyPlayerState, type Player } from "./player";
import { AnvilSecondBot } from "./anvilBot";
import { Ally, Funding } from "./card";
import { shuffle } from "./deck";
import { Rng, splitSeed } from "./rng";

/** Anvil's strongest class, allowed to run from either seat. */
class PlayoutAnvil extends AnvilSecondBot {
  protected override get seatGateOk(): boolean { return true; }
}

const TURN_CAP = 200;

/** Copy a game with Anvil in both seats. */
export function cloneForPlayout(game: Game): Game {
  return game.clone((src, deck, g, cardMap) => {
    const bot = new PlayoutAnvil(deck, g, src.turnOrder, src.name, src.character);
    copyPlayerState(bot, src, cardMap);
    return bot;
  });
}

/** Re-deal everything `seat` can't see. `knownMarket`: ids of market cards
 *  that were visible when the turn began; any others were turned over during
 *  the turn and are drawn again. */
export function redealHidden(game: Game, seat: number, seed: number, knownMarket?: Set<number>): void {
  const stream = (label: string) => new Rng(splitSeed(seed, label));
  const mine = game.decks[seat];
  const theirs = game.decks[1 - seat];
  const market = game.market;

  let redraw = 0;
  if (knownMarket) {
    const fresh = market.hand.filter((c) => !knownMarket.has(c.id));
    market.hand = market.hand.filter((c) => knownMarket.has(c.id));
    market.cards.push(...fresh);
    redraw = fresh.length;
  }
  shuffle(market.cards, stream("market"));
  market.hand.push(...market.cards.splice(0, redraw));

  const handSize = theirs.hand.length;
  const pool = [...theirs.hand, ...theirs.cards];
  shuffle(pool, stream("opponent"));
  theirs.hand = pool.splice(0, handSize);
  theirs.cards = pool;
  // Allies and Funding wait in hand until their owner's next turn starts.
  for (const c of theirs.hand) c.pending = c instanceof Ally || c instanceof Funding;
  for (const c of theirs.cards) c.pending = false;

  shuffle(mine.cards, stream("own"));

  const later = stream("later");
  game.gameRng = later;
  market.rng = later;
  for (const d of game.decks) d.rng = later;
  game.botRngs = game.botRngs.map((_, i) => stream(`bot_${i}`));
}

/** Damage and cleanup after a player's last action. */
export function resolveTurnEnd(game: Game, player: Player): void {
  if (game.winner) return;
  player.assignDamage(game);
  game.attack(player);
  player.curDamage = 0;
}

/** Anvil finishes the turn in progress for `seat`. */
export function anvilFinishesTurn(game: Game, seat: number): void {
  const player = game.players[seat];
  player.takeActions(game);
  resolveTurnEnd(game, player);
}

/** Anvil plays both sides until someone wins. Returns the winning seat, or
 *  null if the game never ends. `next` is the seat whose turn comes next. */
export function playToEnd(game: Game, next: number): number | null {
  let seat = next;
  while (!game.winner) {
    if (++game.turncount > TURN_CAP) return null;
    game.players[seat].playTurn(game);
    seat = 1 - seat;
  }
  return game.winner.turnOrder;
}
