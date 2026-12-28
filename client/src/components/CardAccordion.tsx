import type { RecapCard } from "../hooks/useTurnSideEffects";
import { getCardSprite } from "../data/cardSprites";
import { useUIScale } from "../hooks/useUIScale";
import { Card } from "./Card";

/** Card sizes before UI scaling: upright cards by width, sideways ones (allies)
 *  wider so both print at about the same size. */
const UPRIGHT_W = 190;
const SIDEWAYS_W = 262;
const HEIGHT = 266;
const GAP = 4;
const MAX_WIDTH = 940;
const SCREEN_MARGIN = 90;

const describe = (did: RecapCard["did"]) => {
  const text = did.join(", then ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** A row of cards squeezed into slices, with the active one shown whole. */
export function CardAccordion({ cards, active, onActive }: {
  cards: RecapCard[];
  active: number;
  onActive: (index: number) => void;
}) {
  const scale = useUIScale();
  const widths = cards.map(({ card }) => (getCardSprite(card.name)?.rotated ? SIDEWAYS_W : UPRIGHT_W));
  const all = widths.reduce((sum, w) => sum + w * scale + GAP, -GAP);
  const width = Math.min(all, MAX_WIDTH * scale, window.innerWidth - SCREEN_MARGIN);
  const shown = cards[Math.min(active, cards.length - 1)];

  return (
    <div className="card-accordion">
      <ul style={{ width, height: HEIGHT * scale, gap: GAP }}>
        {cards.map(({ card, did }, i) => {
          const full = widths[i] * scale;
          const open = cards[i] === shown;
          return (
            <li
              key={card.id}
              className={`${open ? "open" : ""}${did.includes("eliminated") ? " eliminated" : ""}${did[0] === "bought" ? " bought" : ""}`}
              style={{ flex: open ? `0 0 ${full}px` : "1 1 0", maxWidth: full }}
              tabIndex={0}
              aria-label={`${card.name}: ${describe(did)}`}
              onPointerEnter={() => onActive(i)}
              onFocus={() => onActive(i)}
            >
              <div className="card-accordion-card">
                {/* As printed: how it was spent this turn is in the caption. */}
                <Card card={{ ...card, burned: false, metalUsed: 0 }} baseWidth={widths[i]} noTypeBorder />
              </div>
              {did[0] === "bought" && <span className="card-accordion-bought" aria-hidden="true">Bought</span>}
              {did.includes("eliminated") && <span className="card-accordion-x" aria-hidden="true">✕</span>}
            </li>
          );
        })}
      </ul>
      <p><strong>{shown.card.name}</strong> <span className={shown.did.includes("eliminated") ? "eliminated" : ""}>{describe(shown.did)}</span></p>
    </div>
  );
}
