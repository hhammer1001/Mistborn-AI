import { useEffect, useState } from "react";
import type { GamePrompt, GameState, PromptOption, CardData } from "../types/game";
import { Card } from "./Card";
import { effectLabel } from "../data/abilityText";


const METAL_DISPLAY: Record<string, string> = {
  pewter: "Pewter", tin: "Tin", bronze: "Bronze", copper: "Copper",
  zinc: "Zinc", brass: "Brass", iron: "Iron", steel: "Steel",
};

function optionLabel(opt: PromptOption): string {
  if (opt.source === "skip") return "Skip";
  if (opt.metal) return METAL_DISPLAY[opt.metal as string] ?? String(opt.metal);
  if (opt.effect && opt.amount !== undefined) {
    return effectLabel(String(opt.effect), String(opt.amount));
  }
  if (opt.name) {
    const source = opt.source && opt.source !== "skip" ? ` (${opt.source})` : "";
    const cost = opt.cost !== undefined ? ` — cost ${opt.cost}` : "";
    return `${opt.name}${cost}${source}`;
  }
  return `Option ${opt.index}`;
}

function optionHighlightColor(
  opt: PromptOption,
  card: CardData,
  prompt: GamePrompt,
  gameState: GameState
): "gold" | "green" {
  if (opt.highlightColor === "gold" || opt.highlightColor === "green") {
    return opt.highlightColor;
  }
  if (prompt.type === "soar") {
    const me = gameState.myPlayerIndex ?? 0;
    const player = gameState.players[me];
    const cost = opt.cost ?? card.cost;
    return cost <= player.money ? "green" : "gold";
  }
  return "gold";
}

interface Props {
  prompt: GamePrompt;
  gameState: GameState;
  /** A number answers one option; an array of cardIds answers a multi-pick
   *  prompt (`prompt.multi`) all at once. */
  onRespond: (promptType: string, value: number | number[]) => void;
}

/** Find the CardData for a given cardId by searching all visible locations. */
function findCard(cardId: number, gameState: GameState): CardData | undefined {
  // players are serialized in their original order, so "you" depends on
  // perspective — in MP you may be player 1. Looking up by hardcoded index
  // would search the opponent's zones and miss your own discard.
  const me = gameState.myPlayerIndex ?? 0;
  const you = gameState.players[me];
  const opp = gameState.players[1 - me];
  const byId = (c: CardData) => c.id === cardId;
  return (
    you.hand.find(byId) ||
    you.discard.find(byId) ||
    you.allies.find(byId) ||
    opp?.allies.find(byId) ||
    gameState.market.hand.find(byId) ||
    gameState.market.discard.find(byId)
  );
}

export function PromptDialog({ prompt, gameState, onRespond }: Props) {
  // Multi-pick: cards toggle on/off (picked ones stay visible, glowing
  // green with a check) and Confirm sends them all.
  const multiMax = prompt.multi?.max ?? 0;
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => { setPicked([]); }, [prompt]);
  const togglePick = (cardId: number) =>
    setPicked((cur) =>
      cur.includes(cardId) ? cur.filter((id) => id !== cardId)
      : cur.length < multiMax ? [...cur, cardId]
      : cur);
  const choose = (opt: PromptOption) => {
    if (multiMax > 0 && opt.cardId !== undefined) togglePick(opt.cardId as number);
    else onRespond(prompt.type, opt.index);
  };

  // Split card options from other options (skip, effect, metal, etc.)
  const cardOptions = prompt.options.filter(
    (o) => o.cardId !== undefined && o.source !== "skip"
  );
  const otherOptions = prompt.options.filter(
    (o) => (o.cardId === undefined || o.source === "skip") && !(multiMax > 0 && o.source === "skip")
  );

  const hasCardGrid = cardOptions.length > 0;

  return (
    <div className="prompt-overlay">
      <div className={`prompt-dialog${hasCardGrid ? " prompt-dialog-grid" : ""}`}>
        <div className="prompt-title">{prompt.context || "Choose"}</div>

        {hasCardGrid && (
          <div className="prompt-card-grid">
            {cardOptions.map((opt) => {
              // Prefer the live card in gameState (so visual state like
              // metalUsed / burned is current). Fall back to the snapshot
              // the engine attached to the option — needed when the
              // referenced card is in market.cards (a hidden zone the
              // findCard helper doesn't search), e.g. for the post-buy
              // refill that lands there after _restoreSnapshot rolls a
              // buy_eliminate's seek/push prompt back.
              const card = findCard(opt.cardId as number, gameState) ?? (opt.card as CardData | undefined);
              if (!card) {
                // Last-resort fallback: card not visible and no snapshot
                // attached — show as a labeled button.
                return (
                  <button
                    key={opt.index}
                    className="prompt-option-btn"
                    onClick={() => choose(opt)}
                  >
                    {picked.includes(opt.cardId as number) ? "✓ " : ""}{optionLabel(opt)}
                  </button>
                );
              }
              const isPicked = multiMax > 0 && picked.includes(opt.cardId as number);
              const full = multiMax > 0 && !isPicked && picked.length >= multiMax;
              return (
                <div
                  key={opt.index}
                  className={`prompt-card-choice${isPicked ? " picked" : ""}${full ? " unavailable" : ""}`}
                >
                  <Card
                    card={card}
                    highlighted
                    highlightColor={isPicked ? "green" : optionHighlightColor(opt, card, prompt, gameState)}
                    baseWidth={130}
                    onClick={() => choose(opt)}
                  />
                  {isPicked && <div className="prompt-card-picked-badge">✓</div>}
                  {opt.source && !["hand", "market", "choice", "info"].includes(opt.source as string) && (
                    <div className="prompt-card-source">{opt.source}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {otherOptions.length > 0 && (
          <div className="prompt-options">
            {otherOptions.map((opt) => (
              <button
                key={opt.index}
                className={`prompt-option-btn${opt.source === "skip" ? " prompt-skip" : ""}`}
                onClick={() => choose(opt)}
              >
                {optionLabel(opt)}
              </button>
            ))}
          </div>
        )}

        {multiMax > 0 && (
          <div className="prompt-options">
            <button
              className={`prompt-option-btn${picked.length === 0 ? " prompt-skip" : ""}`}
              onClick={() => onRespond(prompt.type, picked)}
            >
              {picked.length === 0 ? "Skip" : `Confirm (${picked.length})`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
