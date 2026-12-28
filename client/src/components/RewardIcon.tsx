/**
 * RewardIcon — renders a mission/training reward as an extracted game icon
 * with an optional numeric overlay.
 *
 * Usage:
 *   <RewardIcon code="D" amount={2} size={24} />
 *   <RewardIcon code="B" size={18} />        // no number overlay
 */

const ICON_MAP: Record<string, { src: string; label: string }> = {
  D:  { src: "swords",    label: "Damage" },
  M:  { src: "coin",      label: "Money" },
  H:  { src: "heal",      label: "Heal" },
  Mi: { src: "mission",   label: "Mission" },
  C:  { src: "draw_1",    label: "Draw" },
  E:  { src: "eliminate",  label: "Eliminate" },
  A:  { src: "atium",     label: "Atium" },
  R:  { src: "refresh_2", label: "Refresh" },
  B:  { src: "burn",    label: "Burn" },
  K:  { src: "__kill__",   label: "Kill Ally" },
  T:  { src: "cloak_1",   label: "Train" },
  Pc: { src: "draw_1",    label: "+Draw" },
  Pd: { src: "swords",    label: "+Damage" },
  Pm: { src: "coin",      label: "+Money" },
  Bx: { src: "boxing",    label: "Boxing" },
  // Well of Ascension mission top-tier abilities
  fadrex:   { src: "cloak_1",  label: "Fadrex City (Permanent): once per turn, pay 2 boxings to train 1" },
  urteau:   { src: "eliminate_1", label: "Urteau (Permanent): once per turn, when you flare a metal, you may eliminate a card" },
  well:     { src: "draw_1",   label: "The Well (Permanent): once per turn, discard a card to draw a card" },
  homeland: { src: "__ally__", label: "The Homeland (One-time): search the Market deck for an Ally and put it into play" },
};

/** Mission top-tier abilities that are permanent (shown with the P badge). */
const PERMANENT_PERKS = new Set(["fadrex", "urteau", "well"]);
/** Mission top-tier abilities (permanent or one-time): the icon stands for
 *  the ability, so no amount overlay; the tooltip is the printed text. */
const MISSION_ABILITIES = new Set([...PERMANENT_PERKS, "homeland"]);

/** Icons that have pre-baked number variants (e.g. swords_1.png, coin_2.png) */
const NUMBERED_VARIANTS: Record<string, number[]> = {
  swords:    [1, 2, 3, 6],
  coin:      [1, 2, 3],
  heal:      [1, 2, 4, 6],
  mission:   [1],
  eliminate: [1, 2],
};

/** Default icon file to use when no numbered variant matches */
const DEFAULT_FILE: Record<string, string> = {
  swords:    "swords_1",
  coin:      "coin_1",
  heal:      "heal_2",
  mission:   "mission_1",
  eliminate: "eliminate_1",
};

function iconPath(base: string, amount?: number): string {
  const variants = NUMBERED_VARIANTS[base];
  if (variants && amount && variants.includes(amount)) {
    return `/cards/icons/${base}_${amount}.png`;
  }
  const fallback = DEFAULT_FILE[base] ?? base;
  return `/cards/icons/${fallback}.png`;
}

interface Props {
  /** Reward code from the game engine (D, M, H, C, E, A, R, B, K, T, Pc, Pd, Pm) */
  code: string;
  /** Numeric amount — used to pick a numbered icon variant or display as overlay */
  amount?: number;
  /** Icon diameter in px (default 24) */
  size?: number;
  className?: string;
}

export function RewardIcon({ code, amount, size = 24, className }: Props) {
  const entry = ICON_MAP[code];
  if (!entry) {
    return (
      <span
        className={`reward-icon reward-icon-fallback ${className ?? ""}`}
        style={{ width: size, height: size, fontSize: size * 0.5 }}
        title={`${code} ${amount ?? ""}`}
      >
        {code}
      </span>
    );
  }

  // The Homeland: no ally icon file — a labelled badge like Kill Ally's.
  if (code === "homeland") {
    return (
      <span
        className={`reward-icon reward-icon-fallback ${className ?? ""}`}
        style={{ width: size, height: size, fontSize: size * 0.4 }}
        title={entry.label}
      >
        Ally
      </span>
    );
  }

  // Special rendering for Kill Ally — red "K" circle
  if (code === "K") {
    return (
      <span
        className={`reward-icon reward-icon-kill ${className ?? ""}`}
        style={{ width: size, height: size, fontSize: size * 0.55 }}
        title="Kill Ally — Destroy an opponent's Ally"
      >
        K
      </span>
    );
  }

  const variants = NUMBERED_VARIANTS[entry.src];
  const hasVariant = variants && amount && variants.includes(amount);
  const src = iconPath(entry.src, amount);

  // Show numeric overlay when there's an amount but no pre-baked variant
  // Burn icon already has "+1" baked in
  const showOverlay = amount !== undefined && amount > 0 && !hasVariant
    && !(code === "B" && amount === 1) && !MISSION_ABILITIES.has(code);
  const isPermanent = (code.startsWith("P") && code.length === 2) || PERMANENT_PERKS.has(code);
  const overlayText = showOverlay ? `${amount}` : null;
  const n = amount ?? 1;
  const permTitle =
    code === "Pm" ? `Gain ${n} money at the start of each turn` :
    code === "Pd" ? `Deal ${n} damage at the start of each turn` :
    code === "Pc" ? `Draw ${n === 1 ? "an extra card" : `${n} extra cards`} when drawing your hand` :
    MISSION_ABILITIES.has(code) ? entry.label :
    null;

  return (
    <span
      className={`reward-icon ${className ?? ""}`}
      style={{ width: size, height: size }}
      title={permTitle ?? `${entry.label}${amount ? ` ${amount}` : ""}`}
    >
      <img
        src={src}
        alt={entry.label}
        className="reward-icon-img"
        width={size}
        height={size}
        draggable={false}
      />
      {overlayText && (
        <span className="reward-icon-number" style={{ fontSize: size * 0.65 }}>
          {overlayText}
        </span>
      )}
      {/* Permanent marker — big white "P" next to the number so Pd/Pm/Pc
          are visually distinct from the one-time versions. Always shown
          (regardless of numbered-variant vs overlay rendering). */}
      {isPermanent && (
        <span
          className="reward-icon-perm-badge"
          style={{ fontSize: size * 0.7 }}
        >
          P
        </span>
      )}
    </span>
  );
}
