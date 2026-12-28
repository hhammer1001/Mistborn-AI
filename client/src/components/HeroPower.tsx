import { CHARACTER_DEFS } from "../engine/data/characters";
import { MINISTRY_METALS } from "../data/ministrySigils";
import { describeEffect } from "../data/abilityText";
import { useUIScale } from "../hooks/useUIScale";
import { RewardIcon } from "./RewardIcon";

/** A hero's first ability in the cards' own symbols: the metal to burn, then
 *  what it gives. Pull and discard-draw have no symbol, so they read as they
 *  do on the card. */
export function HeroPower({ hero }: { hero: string }) {
  const size = Math.max(24, Math.round(34 * useUIScale()));
  const def = CHARACTER_DEFS[hero];
  if (!def) return null;
  const metal = MINISTRY_METALS[def.ability1Metal];
  const effects = def.ability1Effect.split(".");
  const amounts = def.ability1Amount.split(".").map(Number);
  const text = `Burn ${metal.label.toLowerCase()}: ${describeEffect(def.ability1Effect, def.ability1Amount)}`;

  return (
    <span className="hero-power" role="img" aria-label={text} title={text}>
      <img src={metal.flat} alt="" width={size} height={size} />
      <span className="hero-power-colon">:</span>
      {effects.map((code, i) =>
        code === "pull" ? <span key={code} className="hero-power-word">Pull {amounts[i]}</span>
        : code === "discardDraw" ? (
          <span key={code} className="hero-power-text">Discard {amounts[i]}, then <RewardIcon code="C" size={size} /></span>
        )
        : <RewardIcon key={code} code={code} size={size}
            // One is what these two symbols already mean.
            amount={(code === "R" || code === "Bx") && amounts[i] === 1 ? undefined : amounts[i]} />)}
    </span>
  );
}
