import { useRef } from "react";
import { MINISTRY_METALS, MINISTRY_SYMBOL_SRC } from "../data/ministrySigils";

export type MenuTab = "play" | "records" | "cards";

const TABS: { key: MenuTab; label: string }[] = [
  { key: "play", label: "Play" },
  { key: "records", label: "Records" },
  { key: "cards", label: "Cards" },
];

interface Props {
  tab: MenuTab;
  onTab: (tab: MenuTab) => void;
  isAuthed: boolean;
  displayName: string | null;
  createdAt?: number | null;
  wins: number;
  losses: number;
  sigil: string;
  flared: boolean;
  onChangeSigil: () => void;
  onOpenAuth: () => void;
  onSignOut: () => void;
  onOpenFeedback: () => void;
  /** Hidden "Lands" switch: the Ministry stamp unlocks it. */
  landsUnlocked: boolean;
  onToggleLandsUnlocked: () => void;
  landsEnabled: boolean;
  onLandsEnabledChange: (on: boolean) => void;
}

/** The bar across the top of every menu screen: tabs and your Ministry file. */
export function MenuBar(p: Props) {
  const fileRef = useRef<HTMLDivElement>(null);
  const metal = MINISTRY_METALS.find((m) => m.key === p.sigil) ?? MINISTRY_METALS.find((m) => m.key === "steel")!;
  const pick = (action: () => void) => () => { fileRef.current?.hidePopover(); action(); };

  return (
    <header className="mb">
      <button type="button" className={`mb-stamp${p.landsUnlocked ? " is-active" : ""}`}
        aria-label="Steel Ministry" aria-pressed={p.landsUnlocked} onClick={p.onToggleLandsUnlocked}
        style={{ backgroundImage: `url(${MINISTRY_SYMBOL_SRC})` }} />
      <span className="mb-brand">Mistborn</span>
      <nav className="mb-tabs" aria-label="Menu">
        {TABS.map((t) => (
          <button key={t.key} type="button" aria-current={p.tab === t.key ? "page" : undefined}
            onClick={() => p.onTab(t.key)}>{t.label}</button>
        ))}
      </nav>

      <button type="button" className="mb-file-btn" popoverTarget="mb-file">
        {p.isAuthed ? (
          <>
            <span className="mb-medallion" data-atium-flat={p.sigil === "atium" && !p.flared}>
              <img src={p.flared ? metal.ringed : metal.flat} alt="" />
            </span>
            <span className="mb-name">{p.displayName ?? "Your file"}</span>
            <span className="mb-tally"><b>{p.wins} W</b> <i>{p.losses} L</i></span>
          </>
        ) : "No File on Record"}
      </button>

      <div id="mb-file" ref={fileRef} popover="auto" className="mb-file">
        <p className="mb-file-note">
          {p.isAuthed
            ? `On record${p.createdAt ? ` since ${new Date(p.createdAt).toLocaleDateString(undefined, { month: "long", year: "numeric" })}` : ""}`
            : "Open a file to play online and keep a record of your matches."}
        </p>
        {p.isAuthed
          ? <button type="button" onClick={pick(p.onChangeSigil)}>Change Sigil</button>
          : <button type="button" className="primary" onClick={pick(p.onOpenAuth)}>Open a File (Login)</button>}
        <button type="button" onClick={pick(p.onOpenFeedback)}>Leave Feedback</button>
        {p.landsUnlocked && (
          <label><input type="checkbox" checked={p.landsEnabled} onChange={(e) => p.onLandsEnabledChange(e.target.checked)} /> BLG</label>
        )}
        {p.isAuthed && <button type="button" onClick={pick(p.onSignOut)}>Close File (Log Out)</button>}
      </div>
    </header>
  );
}
