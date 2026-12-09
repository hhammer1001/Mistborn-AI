import { useState, useRef, useLayoutEffect, useEffect } from "react";
import { createPortal } from "react-dom";
import type { PlayerData, GameAction, CardData } from "../types/game";
import { METAL_ICONS } from "../data/metalIcons";
import { CHARACTER_IMAGES, CHARACTER_METAL } from "../data/characterCards";
import { CardPileOverlay } from "./CardPileOverlay";
import { AnimatedNumber } from "./AnimatedNumber";
import { OpponentDetailPopup, CharacterCardPopup } from "./OpponentDetailPopup";
import { MetalChoicePopup } from "./MetalChoicePopup";
import { EyeIcon } from "./icons/EyeIcon";
import { useLongPress, shouldSuppressClick, wasTouchInteraction } from "../hooks/useLongPress";
import { tokenSpends } from "./tokenSpends";

const METAL_NAMES = ["pewter", "tin", "bronze", "copper", "zinc", "brass", "iron", "steel", "atium"];

function CharacterCard({ character }: { character: string }) {
  const [zoomed, setZoomed] = useState(false);
  const imgRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const src = CHARACTER_IMAGES[character];
  const longPress = useLongPress(() => setZoomed(true));

  useLayoutEffect(() => {
    if (!zoomed) { setPos(null); return; }
    const el = imgRef.current;
    const popup = popupRef.current;
    if (!el || !popup) return;
    const rect = el.getBoundingClientRect();
    const pw = popup.offsetWidth;
    const ph = popup.offsetHeight;
    let left = rect.right + 8;
    let top = rect.top + rect.height / 2 - ph / 2;
    const m = 8;
    if (left + pw > window.innerWidth - m) left = rect.left - pw - 8;
    if (top + ph > window.innerHeight - m) top = window.innerHeight - m - ph;
    if (top < m) top = m;
    setPos({ left, top });
  }, [zoomed]);

  useEffect(() => {
    if (!zoomed) return;
    const close = (e: MouseEvent) => {
      // Ignore the click from the finger-lift ending the long-press
      // that just opened this zoom.
      if (shouldSuppressClick()) return;
      e.preventDefault();
      setZoomed(false);
    };
    const t = setTimeout(() => {
      window.addEventListener("click", close, true);
      window.addEventListener("contextmenu", close, true);
    }, 0);
    return () => { clearTimeout(t); window.removeEventListener("click", close, true); window.removeEventListener("contextmenu", close, true); };
  }, [zoomed]);

  if (!src) return null;

  return (
    <>
      <div
        ref={imgRef}
        className="character-card-thumb"
        onContextMenu={(e) => {
          e.preventDefault();
          // Android fires contextmenu on long-press; the timer already
          // opened the zoom, so only real right-clicks toggle.
          if (wasTouchInteraction()) return;
          setZoomed(v => !v);
        }}
        {...longPress}
      >
        <img src={src} alt={character} draggable={false} />
      </div>
      {zoomed && createPortal(
        <div
          ref={popupRef}
          className="character-card-zoom"
          style={{ position: "fixed", left: pos?.left ?? -9999, top: pos?.top ?? -9999, opacity: pos ? 1 : 0 }}
        >
          <img src={src} alt={character} draggable={false} />
        </div>,
        document.body
      )}
    </>
  );
}

interface Props {
  player: PlayerData;
  isOpponent?: boolean;
  actions?: GameAction[];
  onAction?: (index: number) => void;
  onCompositeAction?: (firstIndex: number, secondMatch: { code: number; cardIds?: number[] }) => void;
  discard?: CardData[];
  marketDiscard?: CardData[];
  hideCharacterCard?: boolean;
}


export function PlayerInfo({ player, isOpponent, actions, onAction, onCompositeAction, discard, marketDiscard, hideCharacterCard }: Props) {
  const [showDiscard, setShowDiscard] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [showDetail, setShowDetail] = useState(false);
  const [showCharCard, setShowCharCard] = useState(false);
  const [showAbility3Choice, setShowAbility3Choice] = useState(false);
  const ability3BtnRef = useRef<HTMLButtonElement>(null);
  const charAbilityAction = actions?.find((a) => a.code === 10);
  const thirdAbilityAction = actions?.find((a) => a.code === 11);

  if (isOpponent) {
    return (
      <div className="player-info opponent">
        <div className="opp-row">
          <div className="opp-identity">
            <strong>{player.name}</strong>
            <div className="opp-identity-char-row">
              <button
                type="button"
                className="opp-character-btn"
                onClick={(e) => { e.stopPropagation(); setShowCharCard(true); }}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setShowCharCard(true); }}
              >
                {player.character}
              </button>
              <button
                type="button"
                className="opp-detail-eye"
                aria-label="Show opponent detail"
                onClick={(e) => { e.stopPropagation(); setShowDetail(true); }}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setShowDetail(true); }}
              >
                <EyeIcon />
              </button>
            </div>
          </div>
          <div className="opp-stat health">
            <span className="opp-stat-value"><AnimatedNumber value={player.health} tone="health" /></span>
            <span className="opp-stat-label">HP</span>
          </div>
          <div className="opp-stat damage">
            <span className="opp-stat-value"><AnimatedNumber value={player.damage} tone="damage" /></span>
            <span className="opp-stat-label">Dmg</span>
          </div>
          <div className="opp-stat money">
            <span className="opp-stat-value"><AnimatedNumber value={player.money} tone="money" /></span>
            <span className="opp-stat-label">Money</span>
          </div>
          <div className="opp-stat mission">
            <span className="opp-stat-value"><AnimatedNumber value={player.mission} tone="mission" /></span>
            <span className="opp-stat-label">Mission</span>
          </div>
          <div className="opp-stat">
            <span className="opp-stat-value"><AnimatedNumber value={player.training} /></span>
            <span className="opp-stat-label">Train</span>
          </div>
          <div className="opp-stat">
            <span className="opp-stat-value"><AnimatedNumber value={player.boxings} tone="money" /></span>
            <span className="opp-stat-label">Box</span>
          </div>
          <div className="opp-stat">
            <span className="opp-stat-value"><AnimatedNumber value={player.handSize} /></span>
            <span className="opp-stat-label">Hand</span>
          </div>
          <div className="opp-stat">
            <span className="opp-stat-value"><AnimatedNumber value={player.deckSize} /></span>
            <span className="opp-stat-label">Deck</span>
          </div>
        </div>
        {showDetail && (
          <OpponentDetailPopup
            player={player}
            onClose={() => setShowDetail(false)}
            onOpenCharacter={() => setShowCharCard(true)}
          />
        )}
        {showCharCard && (
          <CharacterCardPopup character={player.character} onClose={() => setShowCharCard(false)} />
        )}
      </div>
    );
  }

  return (
    <div className="player-info you">
      {!hideCharacterCard && <CharacterCard character={player.character} />}
      <div className="player-header">
        <strong>{player.name}</strong>
        {(() => {
          const metalIdx = CHARACTER_METAL[player.character];
          const metalName = metalIdx !== undefined ? METAL_NAMES[metalIdx] : undefined;
          const icon = metalName ? METAL_ICONS[metalName]?.flat : undefined;
          return icon ? <img className="player-header-metal" src={icon} alt={metalName} title={metalName} draggable={false} /> : null;
        })()}
      </div>
      <div className="player-stats-grid">
        <div className="stat-block health">
          <span className="stat-value"><AnimatedNumber value={player.health} tone="health" /></span>
          <span className="stat-label">HP</span>
        </div>
        <div className="stat-block damage">
          <span className="stat-value"><AnimatedNumber value={player.damage} tone="damage" /></span>
          <span className="stat-label">Damage</span>
        </div>
        <div className="stat-block money">
          <span className="stat-value"><AnimatedNumber value={player.money} tone="money" /></span>
          <span className="stat-label">Money</span>
        </div>
        <div className="stat-block mission">
          <span className="stat-value"><AnimatedNumber value={player.mission} tone="mission" /></span>
          <span className="stat-label">Mission</span>
        </div>
        <div className="stat-block boxings">
          <span className="stat-value"><AnimatedNumber value={player.boxings} tone="money" /></span>
          <span className="stat-label">
            <img className="stat-label-icon" src="/cards/icons/boxing.png" alt="" draggable={false} />
            Boxings
          </span>
        </div>
        <div className="stat-block burns">
          <span className="stat-value"><AnimatedNumber value={player.burns} /></span>
          <span className="stat-label">Burns</span>
        </div>
      </div>
      {onAction && (
        <>
          <div className="player-action-btns">
            {(() => {
              const buyBoxing = actions?.find((a) => a.code === 15);
              const useBoxing = actions?.find((a) => a.code === 16);
              return (
                <div className="boxing-btns">
                  <button
                    className={`action-btn boxing-btn${!buyBoxing ? " disabled" : ""}`}
                    onClick={buyBoxing ? () => onAction(buyBoxing.index) : undefined}
                    disabled={!buyBoxing}
                    title="Spend 2 money to gain 1 boxing"
                  >
                    Buy Boxing
                  </button>
                  <button
                    className={`action-btn boxing-btn${!useBoxing ? " disabled" : ""}`}
                    onClick={useBoxing ? () => onAction(useBoxing.index) : undefined}
                    disabled={!useBoxing}
                    title="Spend 1 boxing to gain 1 money"
                  >
                    Use Boxing
                  </button>
                </div>
              );
            })()}
            {discard && marketDiscard && (
              <div className="pile-btns">
                <button
                  className={`action-btn pile-btn${discard.length === 0 ? " disabled" : ""}`}
                  onClick={discard.length > 0 ? () => setShowDiscard(true) : undefined}
                  disabled={discard.length === 0}
                >
                  Discard ({discard.length})
                </button>
                <button
                  className={`action-btn pile-btn${marketDiscard.length === 0 ? " disabled" : ""}`}
                  onClick={marketDiscard.length > 0 ? () => setShowTrash(true) : undefined}
                  disabled={marketDiscard.length === 0}
                >
                  Trash ({marketDiscard.length})
                </button>
              </div>
            )}
          </div>
          {(() => {
            const metal1 = parseInt(player.ability1metal);
            const showAbility1 = player.training >= 5;
            const showAbility3 = player.training >= 13;
            if (!showAbility1 && !showAbility3) return null;

            return (
              <div className="char-abilities">
                {showAbility1 && (() => {
                  const ready = charAbilityAction; // code 10 exists = metal already burned & ability unused
                  const used = !player.charAbility1;
                  const spends = tokenSpends(actions ?? [], metal1);

                  if (used) {
                    return <button className="action-btn disabled" disabled>Ability I (used)</button>;
                  }
                  if (ready) {
                    return <button className="action-btn" onClick={() => onAction!(ready.index)}>Use Ability I</button>;
                  }
                  if (spends.length > 0 && onCompositeAction) {
                    return spends.map(({ action, isFlare, verb }) => (
                      <button
                        key={action.index}
                        className={`action-btn${isFlare ? " flare-btn" : ""}`}
                        onClick={() => onCompositeAction(action.index, { code: 10 })}
                      >
                        {verb} + Ability I
                      </button>
                    ));
                  }
                  return <button className="action-btn disabled" disabled>Ability I (no metal)</button>;
                })()}
                {showAbility3 && (() => {
                  const ready = thirdAbilityAction; // code 11 exists
                  const used = !player.charAbility3;
                  const burnAtiumAction = actions?.find((a) => a.code === 5 && a.metalIndex === 8);
                  const atiumAsActions = actions?.filter((a) => a.code === 12) ?? [];
                  const canBurn = !!burnAtiumAction;

                  if (used) {
                    return <button className="action-btn disabled" disabled>Ab III (used)</button>;
                  }
                  if (ready) {
                    return <button className="action-btn" onClick={() => onAction!(ready.index)}>Use Ab III</button>;
                  }
                  if (canBurn && onCompositeAction) {
                    const handleChoose = (metalIndex: number) => {
                      const act = metalIndex === 8
                        ? burnAtiumAction
                        : atiumAsActions.find((a) => a.metalIndex === metalIndex);
                      if (act) onCompositeAction(act.index, { code: 11 });
                    };
                    return (
                      <>
                        <button
                          ref={ability3BtnRef}
                          className="action-btn"
                          onClick={() => setShowAbility3Choice(true)}
                        >
                          Burn atium + Ab III
                        </button>
                        {showAbility3Choice && (
                          <MetalChoicePopup
                            title="Burn atium as..."
                            anchorRef={ability3BtnRef}
                            onChoose={handleChoose}
                            onClose={() => setShowAbility3Choice(false)}
                          />
                        )}
                      </>
                    );
                  }
                  const reason = player.atium === 0 ? "no atium" : "no burns";
                  return <button className="action-btn disabled" disabled>Ab III ({reason})</button>;
                })()}
              </div>
            );
          })()}
          {/* Well of Ascension mission perks (once per turn), next to the
              character abilities. Urteau's perk triggers on flaring, so it
              has no button. */}
          {(() => {
            const perks = (player.missionPerks ?? []).filter((p) => p.mission !== "Urteau");
            if (perks.length === 0) return null;
            const fadrex = actions?.find((a) => a.code === 18);
            const well = actions?.find((a) => a.code === 19);
            return (
              <div className="char-abilities mission-perks">
                {perks.map((p) => {
                  const isFadrex = p.mission === "Fadrex City";
                  const act = isFadrex ? fadrex : well;
                  const label = isFadrex ? "Fadrex: 2 Boxings → Train" : "The Well: Discard → Draw";
                  if (p.used) return <button key={p.mission} className="action-btn disabled" disabled>{label} (used)</button>;
                  if (!act) {
                    const why = isFadrex ? "need 2 boxings" : "nothing to discard";
                    return <button key={p.mission} className="action-btn disabled" disabled title={why}>{label}</button>;
                  }
                  return (
                    <button key={p.mission} className="action-btn" title={act.description} onClick={() => onAction!(act.index)}>
                      {label}
                    </button>
                  );
                })}
              </div>
            );
          })()}
        </>
      )}
      {showDiscard && discard && (
        <CardPileOverlay title="Your Discard" cards={discard} onClose={() => setShowDiscard(false)} />
      )}
      {showTrash && marketDiscard && (
        <CardPileOverlay title="Eliminated Cards" cards={marketDiscard} onClose={() => setShowTrash(false)} />
      )}
    </div>
  );
}

