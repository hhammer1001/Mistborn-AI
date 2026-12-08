import { useState, useCallback, useEffect, useRef, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import type { CardData, GameAction, PlayerData } from "../types/game";
import { Card } from "./Card";
import { METAL_ICONS } from "../data/metalIcons";
import { useHorizontalScroll } from "../hooks/useHorizontalScroll";
import { copyLabelsForHand, nameWithCopy } from "../utils/copyLabels";

const ATIUM_ICON_SRC = "/cards/atium%20token.png";

function InlineMetalChoice({ onChoose }: { onChoose: (metalIndex: number) => void }) {
  return (
    <div className="inline-metal-choice">
      {METAL_NAMES.map((name, i) => {
        const icon = i < 8 ? METAL_ICONS[name]?.flat : ATIUM_ICON_SRC;
        return (
          <button
            key={i}
            className="hand-action-btn"
            onClick={(e) => { e.stopPropagation(); onChoose(i); }}
            title={`Burn as ${name}`}
          >
            {icon && <img className="hand-action-metal-icon" src={icon} alt="" draggable={false} />}
            <span>{name}</span>
          </button>
        );
      })}
    </div>
  );
}

const METAL_NAMES = ["pewter", "tin", "bronze", "copper", "zinc", "brass", "iron", "steel", "atium"];
const ATIUM_ICON = "/cards/atium%20token.png";

function metalIcon(metalIndex: number): string | undefined {
  if (metalIndex === 8) return ATIUM_ICON;
  const name = METAL_NAMES[metalIndex];
  return name ? METAL_ICONS[name]?.flat : undefined;
}

/** A composite action that fires two sequential API actions */
export interface CompositeAction {
  textBefore: string;
  textAfter: string;
  metalIcon?: string;
  title: string;
  isFlare?: boolean;
  firstActionIndex: number;
  /** Declarative spec for the follow-up action. Used by both local play and
   *  multiplayer guest→host dispatch (serializable). */
  secondMatch: { code: number; cardIds?: number[] };
}

type BottomMenuOption =
  | { type: "action"; actionIndex: number }
  | { type: "composite"; firstActionIndex: number; secondMatch: CompositeAction["secondMatch"] };

interface Props {
  cards: CardData[];
  actions: GameAction[];
  player: PlayerData;
  onAction: (index: number) => void;
  onCompositeAction: (firstIndex: number, secondMatch: { code: number; cardIds?: number[] }) => void;
  deckSize?: number;
  discardSize?: number;
}

interface CardGroup {
  card: CardData;
  count: number;
  allIds: number[];
}

function groupCards(cards: CardData[]): CardGroup[] {
  const groups: CardGroup[] = [];
  // Only Funding stacks — every other card type renders as its own slot so
  // identical action/ally copies stay individually addressable for actions
  // like burn-this-copy-not-that-one.
  let fundingIdx: number | null = null;

  for (const card of cards) {
    if (card.type === "funding" && fundingIdx !== null) {
      groups[fundingIdx].count++;
      groups[fundingIdx].allIds.push(card.id);
    } else {
      if (card.type === "funding") fundingIdx = groups.length;
      groups.push({ card, count: 1, allIds: [card.id] });
    }
  }
  return groups;
}

/** Given an Action card's raw slots + current metalUsed, describe what the
 *  NEXT metal addition will do. Examples:
 *    "Ability"          — single-ability card, metal triggers
 *    "Ability 2"        — multi-ability card, metal triggers ability 2
 *    "Ability (1/2)"    — single ability card with gap progress
 *    "+1 toward Ability 2 (1/2)" — multi-ability, gap progress
 *  Returns null if the card has no defined abilities at all. */
function nextAbilityLabel(card: CardData): string | null {
  const slots = card.abilitySlots ?? [];
  const activeSlotPositions: number[] = [];
  for (let i = 0; i < slots.length; i++) {
    if (slots[i]) activeSlotPositions.push(i + 1); // 1-indexed
  }
  if (activeSlotPositions.length === 0) return null;

  const used = card.metalUsed ?? 0;
  const nextPos = used + 1;
  const nextIdx = activeSlotPositions.findIndex((s) => s >= nextPos);
  if (nextIdx === -1) return null;
  const targetSlot = activeSlotPositions[nextIdx];
  const abilityName = activeSlotPositions.length === 1 ? "Ability" : `Ability ${nextIdx + 1}`;

  if (targetSlot === nextPos) return abilityName;

  const prevTrigger = nextIdx > 0 ? activeSlotPositions[nextIdx - 1] : 0;
  const total = targetSlot - prevTrigger;
  const progress = nextPos - prevTrigger;
  return `+1 toward ${abilityName} (${progress}/${total})`;
}

function actionLabel(a: GameAction, card?: CardData): { text: string; metalIcon?: string; suffix?: string } {
  switch (a.code) {
    case 2: {
      const metalName = a.metalIndex !== undefined ? METAL_NAMES[a.metalIndex] : undefined;
      const icon = metalName ? METAL_ICONS[metalName]?.flat : undefined;
      return { text: "Burn for", metalIcon: icon };
    }
    case 3: {
      const metalName = a.metalIndex !== undefined ? METAL_NAMES[a.metalIndex] : undefined;
      const icon = metalName ? METAL_ICONS[metalName]?.flat : undefined;
      return { text: "Refresh", metalIcon: icon };
    }
    case 4: {
      const suffix = card ? nextAbilityLabel(card) : null;
      // Expansion cards can need a different metal for the next ability.
      const next = card?.nextMetal;
      const icon = next !== undefined && next !== card?.metal ? metalIcon(next) : undefined;
      return { text: "Use Metal", metalIcon: icon, suffix: suffix ? `→ ${suffix}` : undefined };
    }
    case 17:
      return { text: "Play" };
    default:
      return { text: a.description.split(" ").slice(0, 3).join(" ") };
  }
}

function CardActionMenu({ card, actions, composites, onAction, onCompositeAction, onClose, anchorRef }: {
  card: CardData;
  actions: GameAction[];
  composites: CompositeAction[];
  onAction: (index: number) => void;
  onCompositeAction: (firstIndex: number, secondMatch: { code: number; cardIds?: number[] }) => void;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLDivElement | null>;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [showAtiumBurnPopup, setShowAtiumBurnPopup] = useState(false);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const menu = menuRef.current;
    if (!anchor || !menu) return;

    const rect = anchor.getBoundingClientRect();
    const menuH = menu.offsetHeight;
    const menuW = menu.offsetWidth;

    const clampedH = Math.min(menuH, window.innerHeight * 0.8);
    let left = rect.left + rect.width / 2 - menuW / 2;
    let top = rect.top - clampedH - 6;

    const margin = 8;
    if (left + menuW > window.innerWidth - margin) left = window.innerWidth - margin - menuW;
    if (left < margin) left = margin;
    if (top < margin) top = rect.bottom + 6;
    if (top + clampedH > window.innerHeight - margin) top = window.innerHeight - margin - clampedH;

    setPos({ left, top });
  }, [anchorRef, showAtiumBurnPopup]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    const timer = setTimeout(() => {
      window.addEventListener("click", close, true);
      window.addEventListener("contextmenu", close, true);
    }, 0);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("click", close, true);
      window.removeEventListener("contextmenu", close, true);
    };
  }, [onClose]);

  const menu = (
    <div
      ref={menuRef}
      className="hand-action-menu"
      style={{
        position: "fixed",
        left: pos?.left ?? -9999,
        top: pos?.top ?? -9999,
        opacity: pos ? 1 : 0,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {(() => {
        const code2Actions = actions.filter((a) => a.code === 2);
        const isAtiumCard = code2Actions.length > 2;

        // When metal choice is active, show ONLY the 9 metal buttons
        if (showAtiumBurnPopup && isAtiumCard) {
          return (
            <InlineMetalChoice
              onChoose={(metalIndex) => {
                const burnAction = code2Actions.find((a) => a.metalIndex === metalIndex);
                if (burnAction) { onAction(burnAction.index); onClose(); }
              }}
            />
          );
        }

        const normalActions = isAtiumCard
          ? actions.filter((a) => a.code !== 2)
          : actions;
        // Use Metal (code 4) is the trigger that consumes a stacked metal
        // to fire the ability. Pinned to the very bottom of the popup so
        // setup options (burn this card as metal, refresh, composites)
        // surface above it.
        const setupActions = normalActions.filter((a) => a.code !== 4);
        const useMetalActions = normalActions.filter((a) => a.code === 4);

        const renderAction = (a: GameAction) => {
          const label = actionLabel(a, card);
          return (
            <button
              key={a.index}
              className="hand-action-btn"
              onClick={(e) => { e.stopPropagation(); onAction(a.index); onClose(); }}
              title={a.description}
            >
              <span>{label.text}</span>
              {label.metalIcon && (
                <img className="hand-action-metal-icon" src={label.metalIcon} alt="" draggable={false} />
              )}
              {label.suffix && <span className="hand-action-suffix">{label.suffix}</span>}
            </button>
          );
        };

        return (
          <>
            {isAtiumCard && (
              <button
                className="hand-action-btn"
                onClick={(e) => { e.stopPropagation(); setShowAtiumBurnPopup(true); }}
                title="Burn this card — choose which metal"
              >
                <span>Burn (choose metal)</span>
              </button>
            )}
            {setupActions.map(renderAction)}
            {composites.map((c, i) => (
              <button
                key={`composite-${i}`}
                className={`hand-action-btn composite${c.isFlare ? " flare" : ""}`}
                onClick={(e) => { e.stopPropagation(); onCompositeAction(c.firstActionIndex, c.secondMatch); onClose(); }}
                title={c.title}
              >
                <span className={c.isFlare ? "flare-text" : ""}>{c.textBefore}</span>
                {c.metalIcon && (
                  <img className="hand-action-metal-icon" src={c.metalIcon} alt="" draggable={false} />
                )}
                <span>{c.textAfter}</span>
              </button>
            ))}
            {useMetalActions.map(renderAction)}
          </>
        );
      })()}
    </div>
  );

  return createPortal(menu, document.body);
}

function getCompositeActions(
  card: CardData,
  allIds: number[],
  actions: GameAction[],
  player: PlayerData,
  copyLabels: Map<number, string>,
): CompositeAction[] {
  const composites: CompositeAction[] = [];
  if (card.type !== "action" || card.burned) return composites;
  const capacity = card.capacity ?? 0;
  const metalUsed = card.metalUsed ?? 0;
  if (metalUsed >= capacity) return composites;

  // Metal the next ability consumes (expansion cards may print a different
  // metal on ability 2, e.g. Snatch: Iron then +Tin).
  const cardMetal = card.nextMetal ?? card.metal;

  // Card already has metal available — no composite needed (code 4 already exists)
  if (player.metalAvailable[cardMetal] > 0) return composites;

  // 1) "Burn atium token (as cardMetal) + add to this card" — only listed
  //    when the player has an atium token AND a burn slot left (the
  //    use_atium action only exists in `actions` when both hold). Skipped
  //    for atium cards themselves; the burn_metal mi=8 path below already
  //    covers "burn atium token, use it on an atium card". Listed first
  //    because spending atium is the most consequential choice and the
  //    player should see it before defaulting to a regular burn.
  if (cardMetal < 8) {
    const useAtiumAction = actions.find((a) => a.code === 12 && a.metalIndex === cardMetal);
    if (useAtiumAction) {
      const metalName = METAL_NAMES[cardMetal];
      const icon = metalIcon(cardMetal);
      composites.push({
        textBefore: "Burn atium",
        textAfter: nextAbilityLabel(card) ? `→ ${nextAbilityLabel(card)}` : "+ add",
        metalIcon: icon,
        title: `Burn atium as ${metalName} and add to ${card.name}`,
        firstActionIndex: useAtiumAction.index,
        secondMatch: { code: 4, cardIds: allIds },
      });
    }
  }

  // 2) "Burn [other card] + add to this card" — every other-name burnable
  //    card in hand gets its own entry. Duplicate-name copies are
  //    distinguished by their copy letter (A/B/C…) so the player can pick
  //    which specific copy to spend.
  const burnCardActions = actions.filter(
    (a) => a.code === 2 && a.metalIndex === cardMetal && a.cardId !== undefined
           && !allIds.includes(a.cardId),
  );
  for (const burnAction of burnCardActions) {
    const sourceCard = player.hand.find((c) => c.id === burnAction.cardId);
    const sourceName = sourceCard?.name ?? "card";
    const labeledName = nameWithCopy(sourceName, sourceCard ? copyLabels.get(sourceCard.id) : undefined);
    const metalName = METAL_NAMES[cardMetal];
    const icon = metalIcon(cardMetal);
    composites.push({
      textBefore: `Burn ${labeledName}`,
      textAfter: nextAbilityLabel(card) ? `→ ${nextAbilityLabel(card)}` : "+ add",
      metalIcon: icon,
      title: `Burn ${labeledName} for ${metalName} and add to ${card.name}`,
      firstActionIndex: burnAction.index,
      secondMatch: { code: 4, cardIds: allIds },
    });
  }

  // 3) "Burn/Flare [metal token] + add to card" — if the token is unburned
  //    (code 5 exists). Listed last because burning a fresh token is the
  //    cheapest, most-default choice — surface the more consequential
  //    spends (atium, other cards) above it.
  const burnTokenAction = actions.find((a) => a.code === 5 && a.metalIndex === cardMetal);
  if (burnTokenAction) {
    const burnCount = player.metalTokens.slice(0, 8).filter((t) => t === 1).length + player.metalTokens[8];
    const isFlare = burnCount >= player.burns;
    const verb = isFlare ? "Flare" : "Burn";
    const metalName = METAL_NAMES[cardMetal];
    const icon = metalIcon(cardMetal);
    composites.push({
      textBefore: verb,
      textAfter: nextAbilityLabel(card) ? `→ ${nextAbilityLabel(card)}` : "+ add",
      metalIcon: icon,
      isFlare,
      title: `${verb} ${metalName} token and add to ${card.name}`,
      firstActionIndex: burnTokenAction.index,
      // After burning the token, find the "use metal on card" action (code 4) for any of our card IDs
      secondMatch: { code: 4, cardIds: allIds },
    });
  }

  return composites;
}

/** Return the action represented by the lowest item in an action card's
 * popup menu. This keeps the double-click shortcut in sync with the visual
 * menu order: use-metal actions come last, followed by burn/flare composites
 * when a metal still needs to be supplied. */
function getBottomMenuOption(
  card: CardData,
  actions: GameAction[],
  composites: CompositeAction[],
): BottomMenuOption | null {
  if (card.type === "item") {
    const play = actions.find((a) => a.code === 17);
    return play ? { type: "action", actionIndex: play.index } : null;
  }
  if (card.type !== "action") return null;

  const isAtiumCard = actions.filter((a) => a.code === 2).length > 2;
  const normalActions = isAtiumCard ? actions.filter((a) => a.code !== 2) : actions;
  const useMetalAction = normalActions.filter((a) => a.code === 4).at(-1);
  if (useMetalAction) return { type: "action", actionIndex: useMetalAction.index };

  const composite = composites.at(-1);
  if (composite) {
    return {
      type: "composite",
      firstActionIndex: composite.firstActionIndex,
      secondMatch: composite.secondMatch,
    };
  }

  const setupAction = normalActions.filter((a) => a.code !== 4).at(-1);
  return setupAction ? { type: "action", actionIndex: setupAction.index } : null;
}

export function Hand({ cards, actions, player, onAction, onCompositeAction, deckSize, discardSize }: Props) {
  const [selectedGroup, setSelectedGroup] = useState<number | null>(null);
  const [pulsingCardId, setPulsingCardId] = useState<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const cardRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const triggerPulse = useCallback((cardId: number) => {
    setPulsingCardId(cardId);
    if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => {
      setPulsingCardId(null);
      pulseTimerRef.current = null;
    }, 550);
  }, []);

  const getGroupActions = (ids: number[]) =>
    actions.filter((a) => a.cardId !== undefined && ids.includes(a.cardId));

  const groups = groupCards(cards);
  const copyLabels = copyLabelsForHand(cards);

  const handleCardClick = useCallback((groupId: number) => {
    setSelectedGroup((prev) => prev === groupId ? null : groupId);
  }, []);

  const scrollRef = useHorizontalScroll<HTMLDivElement>();

  const handleClose = useCallback(() => {
    setSelectedGroup(null);
  }, []);

  const handleDoubleClick = useCallback((cardId: number, option: BottomMenuOption) => {
    handleClose();
    triggerPulse(cardId);
    if (option.type === "action") {
      onAction(option.actionIndex);
    } else {
      onCompositeAction(option.firstActionIndex, option.secondMatch);
    }
  }, [handleClose, onAction, onCompositeAction, triggerPulse]);

  return (
    <div className="hand-zone">
      <h3>
        Your Hand <span className="subtle">Deck: {deckSize ?? "?"} | Discard: {discardSize ?? "?"}</span>
        {player.peekDeckTop && (
          <span className="hand-peek" title="Researcher: top card of your deck">
            Top of deck: <strong>{player.peekDeckTop.name}</strong>
          </span>
        )}
        {player.peekMarketTop && (
          <span className="hand-peek" title="Tracker: top card of the Market deck">
            Market top: <strong>{player.peekMarketTop.name}</strong>
          </span>
        )}
      </h3>
      <div className="card-row" ref={scrollRef}>
        {groups.map((group) => {
          const groupActions = getGroupActions(group.allIds);
          const composites = getCompositeActions(group.card, group.allIds, actions, player, copyLabels);
          const hasActions = groupActions.length > 0 || composites.length > 0;
          const bottomMenuOption = getBottomMenuOption(group.card, groupActions, composites);
          const isSelected = selectedGroup === group.card.id;
          return (
            <div
              key={group.card.id}
              className={`hand-card-wrapper${pulsingCardId === group.card.id ? " card-playing" : ""}`}
              ref={(el) => { if (el) cardRefs.current.set(group.card.id, el); }}
            >
              <Card
                card={group.card}
                highlighted={hasActions}
                stackCount={group.count > 1 ? group.count : undefined}
                copyLabel={copyLabels.get(group.card.id)}
                onClick={hasActions ? () => handleCardClick(group.card.id) : undefined}
                onDoubleClick={bottomMenuOption ? () => handleDoubleClick(group.card.id, bottomMenuOption) : undefined}
              />
              {isSelected && hasActions && (
                <CardActionMenu
                  card={group.card}
                  actions={groupActions}
                  composites={composites}
                  onAction={(idx) => { triggerPulse(group.card.id); onAction(idx); }}
                  onCompositeAction={(first, secondMatch) => { triggerPulse(group.card.id); onCompositeAction(first, secondMatch); }}
                  onClose={handleClose}
                  anchorRef={{ current: cardRefs.current.get(group.card.id) ?? null }}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
