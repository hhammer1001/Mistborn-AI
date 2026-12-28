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
import { SquashBot } from "./squashBot";
import { WinFinderConfig } from "./winFinder";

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
  // Full-strength thinking is for the turn being judged. Playing out the rest
  // hundreds of times, both sides skip the win finder and think over a single
  // random deal per move (still without seeing hidden cards).
  const finder = WinFinderConfig.enabled;
  const deals = SquashBot.fairDeals;
  WinFinderConfig.enabled = false;
  SquashBot.fairDeals = 1;
  try {
    let seat = next;
    while (!game.winner) {
      if (++game.turncount > TURN_CAP) return null;
      game.players[seat].playTurn(game);
      seat = 1 - seat;
    }
    return game.winner.turnOrder;
  } finally {
    WinFinderConfig.enabled = finder;
    SquashBot.fairDeals = deals;
  }
}
