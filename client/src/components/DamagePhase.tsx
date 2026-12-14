import type { DamageTarget } from "../types/game";
import { BACK_TO_TURN } from "../engine/session";

interface Props {
  damage: number;
  targets: DamageTarget[];
  faceHitBlocked: boolean;
  onAssign: (targetIndex: number) => void;
  /** Show "Back to turn" (only until the first damage is assigned). */
  canReturnToTurn?: boolean;
}

export function DamagePhase({ damage, targets, faceHitBlocked, onAssign, canReturnToTurn }: Props) {
  return (
    <div className="damage-phase">
      <h3>Damage Phase</h3>
      <p className="damage-phase-total">
        You have <strong>{damage}</strong> damage to assign
      </p>
      {targets.length > 0 && (
        <div className="damage-phase-targets">
          <p>Kill an opponent's ally:</p>
          {targets.map((t) => (
            <button
              key={t.cardId}
              className="action-btn damage-target-btn"
              onClick={() => onAssign(t.index)}
            >
              Kill {t.name} ({t.health} HP)
            </button>
          ))}
        </div>
      )}
      <button
        className="action-btn damage-done-btn"
        onClick={() => { if (!faceHitBlocked) onAssign(-1); }}
        disabled={faceHitBlocked}
        title={faceHitBlocked ? "Opponent has a defender ally — direct attack blocked" : undefined}
      >
        Deal {damage} damage to opponent
      </button>
      <button
        className="action-btn damage-skip-btn"
        onClick={() => onAssign(-2)}
      >
        Deal no damage
      </button>
      {canReturnToTurn && (
        <button
          className="action-btn damage-skip-btn"
          onClick={() => onAssign(BACK_TO_TURN)}
        >
          ← Back to turn
        </button>
      )}
    </div>
  );
}
