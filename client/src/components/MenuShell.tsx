import { useEffect, useState } from "react";
import { MenuBar, type MenuTab } from "./MenuBar";
import { PlayView, type OnlineProps } from "./PlayView";
import { LandsBotSetupView } from "./LandsBotSetup";
import { MinistryLog } from "./MinistryLog";
import { PastMatchView, type ReplayParams } from "./PastMatchView";
import { CardGallery } from "./CardGallery";
import { AuthModal } from "./AuthModal";
import { MetalSigilPicker } from "./MetalSigilPicker";
import { FeedbackModal } from "./FeedbackModal";
import { PWAUpdatePrompt } from "./PWAUpdatePrompt";
import type { LandsBotKind } from "../lands/hooks/useLandsGame";
import { useMinistryPrefs, type BotSetupConfig, type FirstPlayerChoice } from "../hooks/useMinistryPrefs";
import { useMatchHistory } from "../hooks/useMatchHistory";

interface Props {
  // Auth
  isAuthed: boolean;
  userId: string | null;
  displayName: string | null;
  profileCreatedAt?: number | null;
  authError?: { message: string } | null;
  sendMagicCode: (email: string) => Promise<void>;
  verifyMagicCode: (email: string, code: string) => Promise<void>;
  ensureProfile: (name: string) => void;
  signOut: () => void;
  // Starting games
  onStartBot: (cfg: BotSetupConfig, displayName: string) => void;
  onReplayMatch: (params: ReplayParams) => void;
  online: OnlineProps;
  // Lands (easter egg): replaces the Play screen while its switch is on.
  onViewLands: () => void;
  onStartLandsBot: (firstPlayer: FirstPlayerChoice, botKind: LandsBotKind) => void;
  onPickLandsOnline: () => void;
}

/** Every screen outside a game, under one bar. */
export function MenuShell(p: Props) {
  const { isAuthed, userId, online } = p;
  const prefs = useMinistryPrefs();
  const entries = useMatchHistory(userId);
  const wins = entries.filter((e) => e.result === "win").length;

  const [tab, setTab] = useState<MenuTab>("play");
  const [matchId, setMatchId] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [sigilOpen, setSigilOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  useEffect(() => {
    if (isAuthed) setAuthOpen(false);
  }, [isAuthed]);

  // A room stays open while you browse; come back when someone joins it.
  const room = online.myRole && online.room?.status !== "in_game" ? online.room : null;
  const friendIn = room?.status === "character_select";
  useEffect(() => {
    if (friendIn) setTab("play");
  }, [friendIn]);
  const closeRoom = () => { if (room) void online.onLeaveRoom(); };

  const goTo = (next: MenuTab) => {
    setMatchId(null);
    setTab(next);
  };

  return (
    <div className="ms-shell">
      <PWAUpdatePrompt />
      <MenuBar
        tab={tab}
        onTab={goTo}
        isAuthed={isAuthed}
        displayName={p.displayName}
        createdAt={p.profileCreatedAt}
        wins={wins}
        losses={entries.length - wins}
        sigil={prefs.sigil}
        flared={prefs.flared}
        onChangeSigil={() => setSigilOpen(true)}
        onOpenAuth={() => setAuthOpen(true)}
        onSignOut={() => { closeRoom(); p.signOut(); }}
        onOpenFeedback={() => setFeedbackOpen(true)}
        landsUnlocked={prefs.landsUnlocked}
        onToggleLandsUnlocked={() => prefs.setLandsUnlocked(!prefs.landsUnlocked)}
        landsEnabled={prefs.landsEnabled}
        onLandsEnabledChange={prefs.setLandsEnabled}
      />

      <main className="ms-main">
        {tab === "play" && (prefs.landsEnabled ? (
          <div className="ms-stage">
            <LandsBotSetupView
              defaultFirstPlayer={prefs.botConfig.firstPlayer}
              onStart={(firstPlayer, botKind) => {
                prefs.setBotConfig({ ...prefs.botConfig, firstPlayer });
                p.onStartLandsBot(firstPlayer, botKind);
              }}
              onOnline={p.onPickLandsOnline}
              onLands={p.onViewLands}
            />
          </div>
        ) : (
          <PlayView
            {...online}
            room={room}
            isAuthed={isAuthed}
            config={prefs.botConfig}
            onConfig={prefs.setBotConfig}
            onStartBot={(cfg) => p.onStartBot(cfg, p.displayName ?? "Guest")}
            onOpenAuth={() => setAuthOpen(true)}
          />
        ))}
        {tab === "cards" && <CardGallery />}
        {/* Hidden, not removed, behind an open match: filters survive the trip. */}
        {tab === "records" && (
          <div className="ms-records" hidden={!!matchId}>
            <MinistryLog
              entries={entries}
              isAuthed={isAuthed}
              onOpenAuth={() => setAuthOpen(true)}
              onSelectMatch={setMatchId}
              visibleFilters={prefs.logVisibleFilters}
              onChangeVisibleFilters={prefs.setLogVisibleFilters}
            />
          </div>
        )}
        {tab === "records" && matchId && (
          <PastMatchView
            matchId={matchId}
            userId={userId}
            onBack={() => setMatchId(null)}
            onReplay={(params) => { closeRoom(); p.onReplayMatch(params); }}
          />
        )}
      </main>

      <div className="ms-ash-layer" aria-hidden />
      <div className="ms-ash-layer slow" aria-hidden />

      <MetalSigilPicker
        open={sigilOpen}
        sigil={prefs.sigil}
        flared={prefs.flared}
        onSelect={(k) => { prefs.setSigil(k); setSigilOpen(false); }}
        onToggleFlared={() => prefs.setFlared(!prefs.flared)}
        onClose={() => setSigilOpen(false)}
      />
      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSendCode={p.sendMagicCode}
        onVerify={async (email, code) => {
          await p.verifyMagicCode(email, code);
          p.ensureProfile(email.split("@")[0]);
        }}
        onContinueAsGuest={() => setAuthOpen(false)}
        error={p.authError}
      />
      {feedbackOpen && <FeedbackModal onClose={() => setFeedbackOpen(false)} />}
    </div>
  );
}
