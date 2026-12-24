/** Live win-chance bar for games against a bot. Uses only what the player can
 *  see (engine/advantageModel.ts). */
export function AdvantageBar({ value, show, onToggle }: { value: number | null; show: boolean; onToggle: () => void }) {
  if (!show) {
    return <button type="button" className="adv-toggle" onClick={onToggle}>Show win chance</button>;
  }
  const you = value === null ? null : Math.min(99, Math.max(1, Math.round(value * 100)));
  return (
    <div className="adv-row">
      <div className="adv-bar" role="meter" aria-label="Your win chance" aria-valuemin={0} aria-valuemax={100} aria-valuenow={you ?? 50}>
        <span className="adv-fill" style={{ width: `${you ?? 50}%` }} />
        <span className="adv-mid" />
        <span className="adv-text">{you === null ? "Win chance on your turn" : `Win chance ${you}%`}</span>
      </div>
      <button type="button" className="adv-toggle" onClick={onToggle}>Hide</button>
    </div>
  );
}
