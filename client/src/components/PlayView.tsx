import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BOT_TYPES, BOT_TYPE_BLURBS, BOT_TYPE_LABELS, CHARACTER_OPTIONS, MINISTRY_SYMBOL_SRC, type BotType,
} from "../data/ministrySigils";
import { characterOptionLabel, heroArt, heroTitle } from "../data/characterCards";
import { HeroPower } from "./HeroPower";
import { BASE_CHARACTERS, CHARACTERS } from "../engine/types";
import type { BotSetupConfig, FirstPlayerChoice } from "../hooks/useMinistryPrefs";
import type { FirstPlayerChoice as RoomFirst, Room } from "../hooks/useLobby";

export interface OnlineProps {
  room: Room | null;
  myRole: "host" | "guest" | null;
  error: string | null;
  onCreateRoom: (character?: string) => Promise<void>;
  onJoinRoom: (code: string, character?: string) => Promise<void>;
  onLeaveRoom: () => Promise<void>;
  onSelectCharacter: (character: string) => void;
  onSetFirstPlayer: (choice: RoomFirst) => void;
  onStartOnline: () => Promise<void>;
}

interface Props extends OnlineProps {
  isAuthed: boolean;
  config: BotSetupConfig;
  onConfig: (cfg: BotSetupConfig) => void;
  onStartBot: (cfg: BotSetupConfig) => void;
  onOpenAuth: () => void;
}

type Seat = "you" | "opp";

/** The home screen: both heroes face to face, everything else in one bar. */
export function PlayView(p: Props) {
  const { config, onConfig, room } = p;
  const [online, setOnline] = useState(!!room);
  const [picking, setPicking] = useState<Seat>("you");

  // A friend can only be in a room once it has a guest.
  const friendIn = room?.status === "character_select";
  const isHost = p.myRole !== "guest";
  const roomHero = room && (isHost ? room.hostCharacter : room.guestCharacter);
  const myHero = (online && roomHero) || config.myChar;
  const oppHero = !online ? config.oppChar : friendIn ? (isHost ? room.guestCharacter : room.hostCharacter) : null;
  const oppName = !online ? BOT_TYPE_LABELS[config.botType]
    : friendIn ? (isHost ? room.guestName : room.hostName) : "Your friend";
  const seat: Seat = online ? "you" : picking;

  // Open a room as soon as online play is chosen (or signed in to), once.
  const asked = useRef(false);
  const { isAuthed, onCreateRoom } = p;
  useEffect(() => {
    if (!online) { asked.current = false; return; }
    // Having had a room counts: losing it (the match started, the host left)
    // must not quietly open another.
    if (room) asked.current = true;
    if (!isAuthed || asked.current) return;
    asked.current = true;
    void onCreateRoom(config.myChar);
  }, [online, isAuthed, room, onCreateRoom, config.myChar]);

  const choose = (hero: string) => {
    if (seat === "opp") onConfig({ ...config, oppChar: hero });
    else {
      onConfig({ ...config, myChar: hero });
      if (online && room) p.onSelectCharacter(hero);
    }
  };
  const goBot = () => {
    if (room) void p.onLeaveRoom();
    setOnline(false);
  };
  const pool = config.woa ? CHARACTERS.length : BASE_CHARACTERS.length;

  return (
    <div className="pv">
      <div className="pv-duel">
        <HeroSide seat="opp" who={oppName} hero={oppHero} active={seat === "opp"} pool={pool}
          onPick={online ? undefined : () => setPicking("opp")} />
        <HeroSide seat="you" who="You" hero={myHero} active={seat === "you"} pool={pool}
          onPick={() => setPicking("you")} />
      </div>

      <div className="pv-strip" role="group" aria-label={seat === "you" ? "Your hero" : "Opponent’s hero"}>
        {CHARACTER_OPTIONS.map((c) => {
          const art = heroArt(c);
          return (
            <button key={c} type="button" className={art ? undefined : "random"}
              aria-pressed={(seat === "you" ? myHero : oppHero) === c} onClick={() => choose(c)}
              style={{ backgroundImage: `url(${art ?? MINISTRY_SYMBOL_SRC})` }}>
              <span>{characterOptionLabel(c).replace(", The ", ", ")}</span>
            </button>
          );
        })}
      </div>

      <div className="pv-bar">
        <div className="pv-seg" role="group" aria-label="Opponent">
          <button type="button" aria-pressed={!online} onClick={goBot}>Bot</button>
          <button type="button" aria-pressed={online} onClick={() => setOnline(true)}>Online</button>
        </div>
        {online ? <OnlineControls {...p} friendIn={friendIn} isHost={isHost} /> : (
          <>
            <label className="pv-field"><span>Strategy</span>
              <select value={config.botType} title={BOT_TYPE_BLURBS[config.botType]}
                onChange={(e) => onConfig({ ...config, botType: e.target.value as BotType })}>
                {BOT_TYPES.map((b) => <option key={b} value={b}>{BOT_TYPE_LABELS[b]}</option>)}
              </select>
            </label>
            <label className="pv-field"><span>First turn</span>
              <select value={config.firstPlayer}
                onChange={(e) => onConfig({ ...config, firstPlayer: e.target.value as FirstPlayerChoice })}>
                <option value="you">You</option>
                <option value="bot">Bot</option>
                <option value="random">Random</option>
              </select>
            </label>
            <div className="pv-checks">
              <Check label="Well of Ascension" on={config.woa} onChange={(woa) => onConfig({ ...config, woa })} />
              <Check label="Test deck" on={config.testDeck} onChange={(testDeck) => onConfig({ ...config, testDeck })} />
            </div>
            <button type="button" className="pv-go" onClick={() => p.onStartBot(config)}>Play</button>
          </>
        )}
      </div>
      {!online && <p className="pv-blurb">{BOT_TYPE_BLURBS[config.botType]}</p>}
    </div>
  );
}

function HeroSide({ seat, who, hero, active, pool, onPick }: {
  seat: Seat; who: string; hero: string | null; active: boolean; pool: number; onPick?: () => void;
}) {
  const art = hero ? heroArt(hero) : undefined;
  const name = hero ? characterOptionLabel(hero).split(", ")[0] : "Awaited";
  const title = hero && heroTitle(hero);
  const body: ReactNode = (
    <>
      <span className={`pv-art${art ? "" : " mist"}`} style={{ backgroundImage: `url(${art ?? MINISTRY_SYMBOL_SRC})` }} />
      <span className="pv-plate">
        <span className="who">{who}</span>
        <span className="name">{name}</span>
        {title && <span className="title">{title}</span>}
        <span className="power">
          {!hero ? "They choose their own hero once they join" : art ? <HeroPower hero={hero} /> : `Any of the ${pool} heroes`}
        </span>
      </span>
    </>
  );
  const cls = `pv-side ${seat}${active ? " active" : ""}`;
  return onPick
    ? <button type="button" className={cls} aria-pressed={active} onClick={onPick}>{body}</button>
    : <div className={cls}>{body}</div>;
}

function Check({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return <label><input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
}

function OnlineControls(p: Props & { friendIn: boolean; isHost: boolean }) {
  const { room, config } = p;
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const during = async (work: Promise<void>) => {
    setBusy(true);
    try { await work; } finally { setBusy(false); }
  };

  if (!p.isAuthed) {
    return (
      <>
        <p className="pv-note">Online play requires an open file with the Steel Ministry.</p>
        <button type="button" className="pv-go" onClick={p.onOpenAuth}>Open a File (Login)</button>
      </>
    );
  }

  const expansion = <Check label="Well of Ascension" on={config.woa} onChange={(woa) => p.onConfig({ ...config, woa })} />;

  if (room && p.friendIn) {
    return (
      <>
        {p.isHost ? (
          <>
            <label className="pv-field"><span>First turn</span>
              <select value={room.firstPlayer ?? "random"} onChange={(e) => p.onSetFirstPlayer(e.target.value as RoomFirst)}>
                <option value="host">You</option>
                <option value="guest">{room.guestName || "Your friend"}</option>
                <option value="random">Random</option>
              </select>
            </label>
            <div className="pv-checks">{expansion}</div>
          </>
        ) : <p className="pv-note">{room.hostName || "The host"} starts the match when ready.</p>}
        <button type="button" className="pv-quiet" onClick={() => void p.onLeaveRoom()}>Leave Room</button>
        {p.isHost && (
          <button type="button" className="pv-go" disabled={busy} onClick={() => void during(p.onStartOnline())}>
            {busy ? "Starting…" : "Play"}
          </button>
        )}
      </>
    );
  }

  const copy = async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable: the code is on screen to read out.
    }
  };

  return (
    <>
      {room ? (
        <div className="pv-room">
          <span>Share this code</span>
          <b>{room.code}</b>
          <button type="button" className="pv-quiet" onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</button>
        </div>
      ) : (
        <button type="button" className="pv-quiet" disabled={busy}
          onClick={() => void during(p.onCreateRoom(config.myChar))}>Open a new room</button>
      )}
      <form className="pv-join" onSubmit={(e) => { e.preventDefault(); void during(p.onJoinRoom(code, config.myChar)); }}>
        <label htmlFor="pv-code">or join theirs</label>
        <input id="pv-code" value={code} maxLength={4} placeholder="ABCD" autoComplete="off" autoCapitalize="characters"
          onChange={(e) => setCode(e.target.value.toUpperCase())} />
        <button type="submit" className="pv-quiet" disabled={code.length < 4 || busy}>Join</button>
      </form>
      {p.error ? <p className="pv-note error" role="alert">{p.error}</p>
        : room && <p className="pv-note waiting">Waiting for someone to join…</p>}
    </>
  );
}
