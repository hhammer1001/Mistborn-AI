/**
 * Per-turn bookkeeping for Well of Ascension mechanics. Kept as one plain,
 * JSON-safe object on Player so every snapshot / restore / clone path copies
 * it the same way (session.ts, gameSnapshot.ts and copyPlayerState all call
 * cloneWoaTurn — add new fields here, not in those files).
 *
 * Reset at the start of the owner's actions (end_actions → freshWoaTurn).
 */
export interface WoaTurnState {
  /** Boxings spent on Coinshot abilities this turn (Reinforced Shot). */
  coinshotSpent: number;
  /** Cards this player eliminated from their own collection this turn (Lead). */
  eliminated: number;
  /** Healing gained this turn (Pewter Drag). */
  healed: number;
  /** Cards discarded + metals flared by opponents because of this player's
   *  effects this turn (Without a Trace). */
  oppLoss: number;
  /** Research: Savant (burn) effects resolve twice this turn. */
  savantDouble: boolean;
  /** Duralumin: flared tokens count as two copies of their metal. */
  duralumin: boolean;
  /** Convince: the next card acquired may go on top of the deck. */
  convince: boolean;
  /** Disciple: the once-per-turn "flare as any metal" has been used. */
  discipleUsed: boolean;
  /** Boxings bought this turn (Bodyguard). */
  boxingsBought: number;
  /** Bodyguard's extra boxing already granted this turn. */
  bodyguardPaid: boolean;
  /** Atium Duel: ids of the market cards revealed by ability 1. */
  duelCardIds: number[];
  /** Where the Item whose effect is resolving ends up: "stay" leaves it in
   *  the zone it was used from (market / eliminated pile). */
  itemDest: "discard" | "top" | "elim" | "stay";
  /** Once-per-turn mission perks used this turn (Fadrex City, Urteau, The Well). */
  fadrexUsed: boolean;
  /** Game turn (game.turncount) on which Urteau's perk was last used. Its
   *  "once per turn" spans opponents' turns too (forced flares), so it's
   *  keyed by turn number rather than a flag reset at this player's turn end. */
  urteauTurn: number;
  wellUsed: boolean;
  /** Ally ids in play when this player's previous turn ended. Anything in
   *  play now that isn't listed came into play this turn (discardable while
   *  unused). Set by Player.endTurnCleanup, not reset with the rest. */
  alliesAtLastTurnEnd: number[];
  /** Allies in play whose ability was used this turn (by themselves, a Riot
   *  or Incite Anarchy) or whose ongoing effect triggered. They can't be
   *  discarded. */
  usedAllyIds: number[];
}

export function freshWoaTurn(): WoaTurnState {
  return {
    coinshotSpent: 0,
    eliminated: 0,
    healed: 0,
    oppLoss: 0,
    savantDouble: false,
    duralumin: false,
    convince: false,
    discipleUsed: false,
    boxingsBought: 0,
    bodyguardPaid: false,
    duelCardIds: [],
    itemDest: "discard",
    alliesAtLastTurnEnd: [],
    usedAllyIds: [],
    fadrexUsed: false,
    urteauTurn: -1,
    wellUsed: false,
  };
}

export function cloneWoaTurn(s: WoaTurnState): WoaTurnState {
  return {
    ...s, duelCardIds: [...s.duelCardIds],
    alliesAtLastTurnEnd: [...s.alliesAtLastTurnEnd], usedAllyIds: [...s.usedAllyIds],
  };
}
