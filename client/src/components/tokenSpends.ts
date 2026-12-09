import type { GameAction } from "../types/game";

export interface TokenSpend {
  action: GameAction;
  isFlare: boolean;
  /** Button verb: "Burn", "Flare", or "Flare ×2" when both are offered. */
  verb: string;
}

/** The ways to supply `metal` from its token this turn. Usually
 * one (burn while burn slots remain, flare after); under Duralumin (WoA)
 * both are offered and a flare supplies two copies. The burn comes LAST:
 * menus treat their bottom option as the double-click default, and burning
 * stays the default. Every token-spend button (token column, card / ally /
 * character composites) uses this. */
export function tokenSpends(actions: GameAction[], metal: number): TokenSpend[] {
  const spends = actions.filter((a) => a.code === 5 && a.metalIndex === metal);
  const both = spends.length > 1;
  return spends.sort((a, b) => +(a.type !== "flare_metal") - +(b.type !== "flare_metal")).map((action) => {
    const isFlare = action.type === "flare_metal";
    return { action, isFlare, verb: isFlare ? (both ? "Flare ×2" : "Flare") : "Burn" };
  });
}
