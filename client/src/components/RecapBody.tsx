import { Fragment, useState, type ReactNode } from "react";
import type { TurnRecap } from "../hooks/useGame";
import { CardAccordion } from "./CardAccordion";

interface Line {
  label: ReactNode;
  cls: string;
}

function buildLines(r: TurnRecap, boughtName: (name: string, nth: number) => ReactNode): Line[] {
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
  const boughtParts: ReactNode[] = (r.boughtCards ?? []).map(boughtName);
  if (r.boxingsGained) {
    boughtParts.push(`${r.boxingsGained} Boxing${r.boxingsGained > 1 ? "s" : ""}`);
  }
  if (boughtParts.length) {
    lines.push({ label: <>Bought {boughtParts.map((p, i) => <Fragment key={i}>{i > 0 && ", "}{p}</Fragment>)}</>, cls: "bought" });
  }
  return lines;
}

/** Everything a turn recap shows, shared by the end-of-turn panel and the
 *  activity log's detail popup. */
export function RecapBody({ recap }: { recap: TurnRecap }) {
  const [active, setActive] = useState(0);
  const cards = recap.cards ?? [];
  const boughtAt = cards.flatMap((c, i) => (c.did.includes("bought") ? [i] : []));
  // A name in the "Bought" line opens its card in the row above.
  const lines = buildLines(recap, (name, nth) => {
    const at = boughtAt[nth];
    if (cards[at]?.card.name !== name) return name;
    return <span className={`recap-card-name${at === active ? " open" : ""}`} onPointerEnter={() => setActive(at)}>{name}</span>;
  });
  return (
    <>
      {cards.length > 0 && <CardAccordion cards={cards} active={active} onActive={setActive} />}
      <div className="turn-recap-lines">
        {lines.map((l, i) => <div key={i} className={`turn-recap-line ${l.cls}`}>{l.label}</div>)}
      </div>
    </>
  );
}
