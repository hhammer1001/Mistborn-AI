import type { CardDef } from "../types";

/**
 * Well of Ascension expansion market cards (37 cards: 32 unique + 4×
 * Duralumin, 2× Supply Cache, 2× Atium Bead). Shuffled into the base market
 * deck when the expansion is enabled.
 *
 * Metal indices: 0 pewter, 1 tin, 2 bronze, 3 copper, 4 zinc, 5 brass,
 * 6 iron, 7 steel, 8 atium, -1 none (Item cards).
 *
 * New effect codes are implemented in Player (see the "Well of Ascension"
 * section of player.ts). `text` is the printed card text for tooltips.
 */

const PEWTER = 0, TIN = 1, BRONZE = 2, COPPER = 3, ZINC = 4, BRASS = 5, IRON = 6, STEEL = 7, ATIUM = 8;

const actions: CardDef[] = [
  {
    cardType: 2, name: "Traverse", cost: 6, metal: IRON, expansion: "woa",
    ability1Effect: "discardForBx", ability1Amount: "0",
    ability2Effect: "bxDraw", ability2Amount: "6", ability2Metal: IRON,
    burnEffect: "Bx", burnAmount: "1",
    text: [
      { label: "Iron", text: "Discard any number of cards. Gain a boxing for each card discarded." },
      { label: "+ Iron", text: "Spend up to 6 boxings, then draw a card for each boxing spent." },
      { label: "Burn", text: "Gain a boxing." },
    ],
  },
  {
    cardType: 2, name: "Pinpoint", cost: 6, metal: TIN, expansion: "woa",
    ability1Effect: "Mi.revealFunding", ability1Amount: "2.0",
    ability2Effect: "useOppCard", ability2Amount: "0", ability2Metal: BRONZE,
    text: [
      { label: "Tin", text: "Mission 2. All opponents must tell you how many Funding cards they have in their hand." },
      { label: "+ Bronze", text: "Reveal and use the top ability of a random card in an opponent's hand, then return it to their hand." },
    ],
  },
  {
    cardType: 2, name: "Convince", cost: 4, metal: ZINC, expansion: "woa",
    ability1Effect: "M.convince", ability1Amount: "1.0",
    ability2Effect: "M.C", ability2Amount: "2.1", ability2Metal: ZINC,
    burnEffect: "M", burnAmount: "1",
    text: [
      { label: "Zinc", text: "Money 1. You may put the next card you acquire this turn on top of your deck." },
      { label: "+ Zinc", text: "Money 2. Draw a card." },
      { label: "Burn", text: "Money 1." },
    ],
  },
  {
    cardType: 2, name: "Atium Duel", cost: 9, metal: ATIUM, expansion: "woa",
    ability1Effect: "atiumDuel", ability1Amount: "0",
    ability2Effect: "atiumDuelAgain", ability2Amount: "0", ability2Metal: ATIUM,
    text: [
      { label: "Atium", text: "Reveal the top 3 cards of the Market deck and resolve the top effect of each, then eliminate them." },
      { label: "+ Atium", text: "Complete their effects a second time." },
    ],
  },
  {
    cardType: 2, name: "Barrage", cost: 4, metal: STEEL, expansion: "woa",
    ability1Effect: "coinshot", ability1Amount: "2",
    ability2Effect: "coinshot", ability2Amount: "1", ability2Metal: STEEL,
    burnEffect: "D", burnAmount: "2",
    text: [
      { label: "Steel", text: "Coinshot 2: pay up to 2 boxings, gain 3 damage for each spent." },
      { label: "+ Steel", text: "Coinshot 1: pay up to 1 boxing, gain 3 damage for each spent." },
      { label: "Burn", text: "Damage 2." },
    ],
  },
  {
    cardType: 2, name: "Intrude", cost: 2, metal: TIN, expansion: "woa",
    ability1Effect: "Mi", ability1Amount: "1",
    activeEffect: "sense", activeAmount: "2", reactFlare: TIN, reactDraw: 1,
    burnEffect: "Mi", burnAmount: "1",
    text: [
      { label: "Tin", text: "Mission 1." },
      { label: "React 1", text: "Play off turn when an opponent advances a mission: flare Tin, then reduce their mission by 2 and draw a card." },
      { label: "Burn", text: "Mission 1." },
    ],
  },
  {
    cardType: 2, name: "Snatch", cost: 4, metal: IRON, expansion: "woa",
    ability1Effect: "choose", ability1Amount: "(Bx/1/stealBx/1)",
    ability2Effect: "refreshForce", ability2Amount: "0", ability2Metal: TIN,
    burnEffect: "D", burnAmount: "2",
    text: [
      { label: "Iron", text: "Gain a boxing, OR take a boxing from each targeted opponent." },
      { label: "+ Tin", text: "Refresh a metal. Each targeted opponent must flare the metal you refreshed." },
      { label: "Burn", text: "Damage 2." },
    ],
  },
  {
    cardType: 2, name: "Incite Anarchy", cost: 5, metal: ZINC, expansion: "woa",
    ability1Effect: "useAnyAlly", ability1Amount: "0",
    ability2Effect: "marketAlly", ability2Amount: "0", ability2Metal: IRON,
    text: [
      { label: "Zinc", text: "Gain the benefit of the top ability of any player's Ally that is in play." },
      { label: "+ Iron", text: "Activate the top ability of any Ally in the Market, then eliminate it." },
    ],
  },
  {
    cardType: 2, name: "Targeted Silence", cost: 5, metal: BRONZE, expansion: "woa",
    ability1Effect: "seek", ability1Amount: "5",
    ability2Effect: "elimTopCost", ability2Amount: "5", ability2Metal: BRASS,
    text: [
      { label: "Bronze", text: "Seek 5: use the top effect of an Action card in the Market costing 5 or less." },
      { label: "+ Brass", text: "Use the top ability of an eliminated card costing 5 or less." },
    ],
  },
  {
    cardType: 2, name: "Covert Soothe", cost: 3, metal: BRASS, expansion: "woa",
    ability1Effect: "E", ability1Amount: "1",
    ability2Effect: "searchElim", ability2Amount: "0", ability2Metal: COPPER,
    text: [
      { label: "Brass", text: "Soothe: eliminate up to 1 card." },
      { label: "+ Copper", text: "You may search your deck for a card, eliminate it, then shuffle your deck." },
    ],
  },
  {
    cardType: 2, name: "Scheme", cost: 4, metal: BRONZE, expansion: "woa",
    ability1Effect: "perBurning", ability1Amount: "1",
    ability2Effect: "flareAll", ability2Amount: "0", ability2Metal: BRONZE,
    text: [
      { label: "Bronze", text: "Gain 1 damage per metal token or card you are currently burning." },
      { label: "+ Bronze", text: "Flare a metal. Every other player must flare that metal as well." },
    ],
  },
  {
    cardType: 2, name: "Pewter Drag", cost: 4, metal: PEWTER, expansion: "woa",
    ability1Effect: "H", ability1Amount: "2",
    ability2Effect: "healToDmg", ability2Amount: "0", ability2Metal: PEWTER,
    burnEffect: "D", burnAmount: "2",
    text: [
      { label: "Pewter", text: "Heal 2." },
      { label: "+ Pewter", text: "Gain damage equal to the amount of healing you've gained this turn." },
      { label: "Burn", text: "Damage 2." },
    ],
  },
  {
    cardType: 2, name: "Lead", cost: 5, metal: BRASS, expansion: "woa",
    ability1Effect: "E", ability1Amount: "2",
    ability2Effect: "elimToMi", ability2Amount: "1", ability2Metal: BRASS,
    burnEffect: "T", burnAmount: "1",
    text: [
      { label: "Brass", text: "Soothe 2: eliminate up to 2 cards." },
      { label: "+ Brass", text: "For each card you've eliminated this turn, gain 1 mission." },
      { label: "Burn", text: "Train 1." },
    ],
  },
  {
    cardType: 2, name: "Reinforced Shot", cost: 6, metal: STEEL, expansion: "woa",
    ability1Effect: "coinshot", ability1Amount: "2",
    ability2Effect: "coinshotBonus", ability2Amount: "2", ability2Metal: PEWTER,
    text: [
      { label: "Steel", text: "Coinshot 2: pay up to 2 boxings, gain 3 damage for each spent." },
      { label: "+ Pewter", text: "For each boxing you've spent on Coinshot abilities this turn, gain 2 damage." },
    ],
  },
  {
    cardType: 2, name: "Without a Trace", cost: 4, metal: COPPER, expansion: "woa",
    ability1Effect: "choose", ability1Amount: "(discardDraw/2/forceFlareOrDiscard/0)",
    ability2Effect: "choose", ability2Amount: "(C/1/drawPerOppLoss/0)", ability2Metal: STEEL,
    burnEffect: "Mi", burnAmount: "1",
    text: [
      { label: "Copper", text: "Discard 2 cards then draw 2 cards, OR each targeted opponent must flare a metal of their choice or discard a card." },
      { label: "+ Steel", text: "Draw one card, OR draw a card for each card discarded and/or metal flared by opponents this turn." },
      { label: "Burn", text: "Mission 1." },
    ],
  },
  {
    cardType: 2, name: "Research", cost: 4, metal: COPPER, expansion: "woa",
    ability1Effect: "Mi.savantDouble", ability1Amount: "2.0",
    ability2Effect: "savantMarket", ability2Amount: "0", ability2Metal: COPPER,
    burnEffect: "Mi", burnAmount: "1",
    text: [
      { label: "Copper", text: "Mission 2. Double all the Savant (burn) effects you use this turn." },
      { label: "+ Copper", text: "Use all Savant (burn) effects currently in the Market." },
      { label: "Burn", text: "Mission 1." },
    ],
  },
  {
    cardType: 2, name: "Terrify", cost: 4, metal: PEWTER, expansion: "woa",
    ability1Effect: "M.D", ability1Amount: "2.2",
    ability2Effect: "M.D", ability2Amount: "2.2", ability2Metal: ZINC,
    text: [
      { label: "Pewter", text: "Money 2, Damage 2." },
      { label: "+ Zinc", text: "Money 2, Damage 2." },
    ],
  },
];

const items: CardDef[] = [
  {
    cardType: 4, name: "Electrum", cost: 5, metal: -1, expansion: "woa",
    ability1Effect: "electrum", ability1Amount: "0",
    text: [{ label: "Play", text: "Look at the top 5 cards of your deck. Discard any of them, then put the rest back in any order." }],
  },
  {
    cardType: 4, name: "Gold", cost: 4, metal: -1, expansion: "woa",
    ability1Effect: "choose", ability1Amount: "(M/3/peekDeck/0)",
    text: [{ label: "Play", text: "Money 3, OR look through your deck without rearranging it." }],
  },
  {
    cardType: 4, name: "Aluminum", cost: 4, metal: -1, expansion: "woa",
    ability1Effect: "aluminum", ability1Amount: "0",
    text: [{ label: "Play", text: "Flare any number of metals. For each metal flared, eliminate up to 2 cards." }],
  },
  {
    cardType: 4, name: "Supply Cache", cost: 3, metal: -1, expansion: "woa",
    ability1Effect: "R.elimSelfOptional", ability1Amount: "2.0",
    text: [{ label: "Play", text: "Refresh 2 metals. You may eliminate this card." }],
  },
  {
    cardType: 4, name: "Atium Bead", cost: 4, metal: -1, expansion: "woa",
    ability1Effect: "A.elimSelf", ability1Amount: "1.0",
    text: [{ label: "Play", text: "Gain an atium token. Eliminate this card." }],
  },
  {
    cardType: 4, name: "Duralumin", cost: 3, metal: -1, expansion: "woa",
    ability1Effect: "choose", ability1Amount: "(topdeckSelf/0/duralumin/0)",
    text: [{ label: "Play", text: "Put this card back on top of your deck, OR metal tokens you flare this turn count as 2 copies of their metal type." }],
  },
];

const allies: CardDef[] = [
  {
    cardType: 3, name: "Hostage", cost: 4, metal: STEEL, health: 3, defenseType: "D", expansion: "woa",
    ability1Effect: "coinshot", ability1Amount: "1",
    text: [
      { label: "Steel", text: "Coinshot 1: pay up to 1 boxing, gain 3 damage for each spent." },
      { label: "Ongoing", text: "Defender: opponents may not target your health or your non-Defender Allies." },
    ],
  },
  {
    cardType: 3, name: "Researcher", cost: 4, metal: COPPER, health: 4, expansion: "woa",
    ability1Effect: "exchangeTop", ability1Amount: "0",
    text: [
      { label: "Copper", text: "Exchange a card in your hand for the top card of your deck." },
      { label: "Ongoing", text: "You may look at the top card of your deck at any time." },
    ],
  },
  {
    cardType: 3, name: "Tracker", cost: 4, metal: TIN, health: 3, expansion: "woa",
    ability1Effect: "exchangeElim", ability1Amount: "0",
    text: [
      { label: "Tin", text: "Exchange a card in your hand for an eliminated card of the same cost." },
      { label: "Ongoing", text: "You may look at the top card of the Market deck at any time." },
    ],
  },
  {
    cardType: 3, name: "Disciple", cost: 6, metal: ATIUM, health: 3, expansion: "woa",
    ability1Effect: "T.Mi", ability1Amount: "1.1",
    text: [
      { label: "Atium", text: "Train 1, Mission 1." },
      { label: "Ongoing", text: "One metal token that you flare each turn may count as any other non-Atium metal type for that turn." },
    ],
  },
  {
    cardType: 3, name: "King", cost: 4, metal: BRASS, health: 2, expansion: "woa",
    ability1Effect: "E", ability1Amount: "1",
    text: [
      { label: "Brass", text: "Soothe 1: eliminate up to 1 card." },
      { label: "Ongoing", text: "Opponents who are not burning Zinc or Copper on their turn cannot use any of their Ally abilities." },
    ],
  },
  {
    cardType: 3, name: "Bodyguard", cost: 3, metal: IRON, health: 2, expansion: "woa",
    ability1Effect: "pull", ability1Amount: "1",
    text: [
      { label: "Iron", text: "Pull 1: move a card from your discard pile to the top of your deck." },
      { label: "Ongoing", text: "When you buy 2 or more boxings in one turn, take an extra boxing." },
    ],
  },
  {
    cardType: 3, name: "Senator", cost: 4, metal: ZINC, health: 3, expansion: "woa",
    ability1Effect: "riot", ability1Amount: "1",
    ability2Effect: "searchAlly", ability2Amount: "0",
    text: [
      { label: "Zinc", text: "Riot 1: activate the top ability of one of your Allies that hasn't been Rioted this turn." },
      { label: "+ Zinc", text: "Search your discard pile or deck for an Ally and put it into play, then shuffle your deck." },
    ],
  },
  {
    cardType: 3, name: "Koloss", cost: 5, metal: PEWTER, health: 3, expansion: "woa",
    ability1Effect: "D", ability1Amount: "2",
    text: [
      { label: "Pewter", text: "Damage 2." },
      { label: "Ongoing", text: "When you flare Pewter, draw a card." },
    ],
  },
  {
    cardType: 3, name: "Revolutionary", cost: 3, metal: BRONZE, health: 2, expansion: "woa",
    ability1Effect: "choose", ability1Amount: "(elimToMarketTop/0/forceCopperOrDiscard/0)",
    text: [
      { label: "Bronze", text: "Put an eliminated card on top of the Market deck, OR each targeted opponent must either flare Copper or discard 1 card." },
    ],
  },
];

const COPIES: Record<string, number> = { Duralumin: 4, "Supply Cache": 2, "Atium Bead": 2 };

/** Every Well of Ascension market card, duplicates expanded (37 total). */
export const WOA_DECK: CardDef[] = [...actions, ...items, ...allies].flatMap((def) =>
  Array.from({ length: COPIES[def.name] ?? 1 }, () => def),
);

/** Names of every expansion card (unique). */
export const WOA_CARD_NAMES: ReadonlySet<string> = new Set(WOA_DECK.map((d) => d.name));
