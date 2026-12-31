/**
 * burnLedger.ts — which of a turn's burns and flares were ever used.
 *
 * Burning a metal only matters if something runs on it: a card's ability, an
 * ally or character ability, or an effect of the burn itself. Bots often burn
 * leftover metals at the end of a turn because it's free; the game review
 * leaves those out, along with a refresh that only undoes such a flare.
 */

import type { Ally, Action } from "./card";
import type { Player } from "./player";
import type { GameActionInternal } from "./types";

const ATIUM = 8, COPPER = 3, ZINC = 4;

const BURNS = new Set<GameActionInternal["type"]>(["burn_metal", "burn_card", "flare_metal", "use_atium"]);

interface Burn {
  used: boolean;
  /** Per metal: units a card can still spend. */
  units: number[];
  /** Per metal: how much this counts as burning it, for allies and characters. */
  counts: number[];
  /** Unused, it costs nothing later either. */
  free: boolean;
}

/** A card discarded to refresh a metal flared this same turn. */
interface Refresh { flare: Burn; cardId: number }

/** `wasted` did nothing and still cost something (a spent flare, atium);
 *  `idle` made no difference at all. */
export type MoveUse = "used" | "wasted" | "idle";

/** Everything a burn's own effect could change, besides metals and atium. */
function footprint(p: Player): string {
  return [
    p.curMoney, p.curDamage, p.curMission, p.curBoxings, p.curHealth, p.training, p.burns,
    p.deck.hand.length, p.deck.discard.length, p.deck.cards.length, p.allies.length, p.woa.eliminated,
    p.game.players.map((o) => o.curHealth), p.game.missions.map((m) => m.playerRanks),
  ].join();
}

export class BurnLedger {
  private burns: Burn[] = [];
  private readonly refreshes: Refresh[] = [];
  /** One entry per action seen: the burn it made or undid, or null. */
  private readonly moves: (Burn | null)[] = [];
  /** This turn's flare of each metal, until refreshed. */
  private readonly flares = new Map<number, Burn>();

  /** Perform one of `p`'s actions and note what it burned or used. Records
   *  nothing if `perform` throws (it needs a prompt and will be re-run). */
  run(p: Player, action: GameActionInternal, perform: () => void): void {
    const available = [...p.metalAvailable], burned = [...p.metalBurned];
    const kingBlocks = p.game.players.some((o) => o !== p && o.hasAlly("King"));
    const spend = action.type === "use_metal" ? (action.card as Action).nextMetal : -1;
    const before = footprint(p);

    // Scheme pays for everything burning, so it uses all of it.
    let countedAll = false;
    const damagePerBurning = p.damagePerBurning;
    p.damagePerBurning = (n) => { countedAll = true; damagePerBurning.call(p, n); };
    try {
      perform();
    } finally {
      delete (p as Partial<Player>).damagePerBurning; // back to the class method
    }

    switch (action.type) {
      case "use_metal": {
        const paid = available[spend] > 0 ? spend : ATIUM;
        const from = this.pick((b) => b.units[paid] > 0);
        if (from) {
          from.used = true;
          from.units[paid] -= 1;
          // Atium spent as another metal counts as burning that metal too.
          if (paid !== spend) from.counts[spend] += 1;
        }
        available[paid] -= 1;
        if (paid !== spend) burned[spend] += 1;
        break;
      }
      case "ally_ability_1": this.need((action.card as Ally).metal, 1); break;
      case "ally_ability_2": this.need((action.card as Ally).metal, 2); break;
      case "char_ability_1": this.need(parseInt(p.ability1metal), 1); break;
      case "char_ability_3": this.need(ATIUM, 1); break;
    }
    if (kingBlocks && (action.type === "ally_ability_1" || action.type === "ally_ability_2")) {
      const lifts = this.pick((b) => b.counts[COPPER] + b.counts[ZINC] > 0);
      if (lifts) lifts.used = true;
    }
    // A refresh card that leaves the discard pile again (pulled, drawn,
    // reshuffled) was worth discarding, and so was the flare that allowed it.
    for (const r of this.refreshes) {
      if (!p.deck.discard.some((c) => c.id === r.cardId)) r.flare.used = true;
    }
    if (action.type === "refresh_metal") {
      const flare = this.flares.get(action.metalIndex);
      if (flare) {
        flare.free = true;
        this.flares.delete(action.metalIndex);
        this.refreshes.push({ flare, cardId: action.card.id });
      }
      this.moves.push(flare ?? null);
      return;
    }
    if (countedAll) for (const b of this.burns) b.used = true;

    // Whatever this action added. A card's effect can burn or flare too.
    const units = p.metalAvailable.map((n, m) => Math.max(0, n - available[m]));
    const counts = p.metalBurned.map((n, m) => Math.max(0, n - burned[m]));
    const isBurn = BURNS.has(action.type);
    let burn: Burn | null = null;
    if (isBurn || units.some((n) => n > 0) || counts.some((n) => n > 0)) {
      const hasEffect = action.type === "burn_card" && !!action.card.burnEffect;
      const free = action.type === "burn_card" || (action.type === "burn_metal" && action.metalIndex !== ATIUM);
      burn = { used: hasEffect || footprint(p) !== before, units, counts, free };
      this.burns.push(burn);
      if (action.type === "flare_metal") this.flares.set(action.metalIndex, burn);
    }
    this.moves.push(isBurn ? burn : null);
  }

  /** What came of each action seen, in order. Other moves count as used. */
  uses(): MoveUse[] {
    return this.moves.map((b) => (b === null || b.used ? "used" : b.free ? "idle" : "wasted"));
  }

  /** A burn that fits, preferring one already in use. */
  private pick(fits: (b: Burn) => boolean): Burn | undefined {
    const fitting = this.burns.filter(fits);
    return fitting.find((b) => b.used) ?? fitting[0];
  }

  /** An ability that needs `metal` burned `times` over. */
  private need(metal: number, times: number): void {
    const fitting = this.burns.filter((b) => b.counts[metal] > 0);
    let have = 0;
    for (const b of [...fitting.filter((x) => x.used), ...fitting.filter((x) => !x.used)]) {
      if (have >= times) break;
      b.used = true;
      have += b.counts[metal];
    }
  }
}
