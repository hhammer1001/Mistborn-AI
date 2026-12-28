import type { TurnRecap } from "../hooks/useGame";
import { CardAccordion } from "./CardAccordion";

interface Line {
  label: string;
  cls: string;
}

function buildLines(r: TurnRecap): Line[] {
  const lines: Line[] = [];
  if (r.mission) lines.push({ label: `${r.mission} mission`, cls: "mission" });
  if (r.damageToPlayer) {
    lines.push({ label: `${r.damageToPlayer.amount} damage to ${r.damageToPlayer.name}`, cls: "damage" });
  }
  for (const a of r.damageToAllies ?? []) {
    lines.push({ label: `${a.amount} damage to ${a.name}`, cls: "damage" });
  }
  if (r.trained) lines.push({ label: `${r.trained} trained`, cls: "train" });
  if (r.healed)  lines.push({ label: `${r.healed} heal`, cls: "heal" });
  const boughtParts: string[] = [...(r.boughtCards ?? [])];
  if (r.boxingsGained) {
    boughtParts.push(`${r.boxingsGained} Boxing${r.boxingsGained > 1 ? "s" : ""}`);
  }
  if (boughtParts.length) {
    lines.push({ label: `Bought ${boughtParts.join(", ")}`, cls: "bought" });
  }
  return lines;
}

/** Everything a turn recap shows, shared by the end-of-turn panel and the
 *  activity log's detail popup. */
export function RecapBody({ recap }: { recap: TurnRecap }) {
  const lines = buildLines(recap);
  return (
    <>
      {recap.cards && <CardAccordion cards={recap.cards} />}
      <div className="turn-recap-lines">
        {lines.map((l, i) => <div key={i} className={`turn-recap-line ${l.cls}`}>{l.label}</div>)}
      </div>
    </>
  );
}
