/**
 * hiddenCards.ts — deal the cards a player can't see at random.
 *
 * Bots think by playing moves out on the game, so whatever cards are really
 * there are cards they get to see. Every search therefore runs on a random
 * deal: the bots' own (withHiddenDealt), Anvil's win finder and the game
 * review's playouts.
 */

import type { Game } from "./game";
import { Ally, Funding, type Card } from "./card";
import { shuffle } from "./deck";
import type { Player } from "./player";
import { Rng, splitSeed } from "./rng";

const byId = (a: Card, b: Card) => a.id - b.id;

/** Shuffle a pile from a fixed starting order, so the result can't depend on
 *  how the hidden cards really lie. `keepTop`: the owner may look at it. */
function redeal(pile: Card[], rng: Rng, keepTop: boolean): Card[] {
  const top = keepTop ? pile.slice(0, 1) : [];
  const rest = pile.slice(top.length).sort(byId);
  shuffle(rest, rng);
  return [...top, ...rest];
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
  const player = game.players[seat];
  // Tracker and Researcher let their owner look at a top card at any time.
  market.cards = redeal(market.cards, stream("market"), redraw === 0 && player.hasAlly("Tracker"));
  market.hand.push(...market.cards.splice(0, redraw));

  const handSize = theirs.hand.length;
  const pool = redeal([...theirs.hand, ...theirs.cards], stream("opponent"), false);
  theirs.hand = pool.splice(0, handSize);
  theirs.cards = pool;
  // Allies and Funding wait in hand until their owner's next turn starts.
  for (const c of theirs.hand) c.pending = c instanceof Ally || c instanceof Funding;
  for (const c of theirs.cards) c.pending = false;

  mine.cards = redeal(mine.cards, stream("own"), player.hasAlly("Researcher"));

  const later = stream("later");
  game.gameRng = later;
  market.rng = later;
  for (const d of game.decks) d.rng = later;
  game.botRngs = game.botRngs.map((_, i) => stream(`bot_${i}`));
}

/** Run `fn` with the hidden cards dealt at random, then put every card and
 *  random stream back exactly as it was. `fn` must leave the visible game as
 *  it found it. */
export function withHiddenDealt<T>(game: Game, seat: number, seed: number, fn: () => T): T {
  const market = game.market;
  const decks = game.decks.map((d) => ({ hand: [...d.hand], cards: [...d.cards], rng: d.rng }));
  const pending = game.decks.flatMap((d) => [...d.hand, ...d.cards]).map((c) => [c, c.pending] as const);
  const marketCards = [...market.cards];
  const { gameRng, botRngs } = game;
  const marketRng = market.rng;
  const bots = game.players as (Player & { rng?: Rng })[];
  const playerRngs = bots.map((p) => p.rng);

  redealHidden(game, seat, seed);
  bots.forEach((p, i) => { if (p.rng) p.rng = game.botRngs[i]; });
  try {
    return fn();
  } finally {
    game.decks.forEach((d, i) => { d.hand = decks[i].hand; d.cards = decks[i].cards; d.rng = decks[i].rng; });
    for (const [c, was] of pending) c.pending = was;
    market.cards = marketCards;
    market.rng = marketRng;
    game.gameRng = gameRng;
    game.botRngs = botRngs;
    bots.forEach((p, i) => { if (playerRngs[i]) p.rng = playerRngs[i]; });
  }
}
