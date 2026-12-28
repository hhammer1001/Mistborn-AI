/**
 * GameSession: unified session that handles both single-player (human vs bot)
 * and multiplayer (human vs human) games.
 *
 * The session tracks an `activePlayer` index at all times. When the active
 * player is a bot, the session auto-runs their turn. When it's a human, the
 * session waits for `playAction()` / `respondToPrompt()` / etc. calls.
 *
 * This replaces the previous split between `GameSession` (single-player) and
 * `MultiplayerGameSession` which duplicated most of this logic and drifted
 * apart for bug fixes.
 */

import { BotTape, type TapeEntry } from "./botTape";
import { Game, type PlayerFactory } from "./game";
import { Action, Ally, Card, Funding } from "./card";
import { Player } from "./player";
import { WebPlayer } from "./webPlayer";
import { Twonky } from "./bot";
import { SquashBot } from "./squashBot";
import { ZoomBot } from "./zoomBot";
import { SquashV2Bot } from "./squashV2Bot";
import { createHulkX90 } from "./hulkX90Bot";
import { createAnvilBot } from "./anvilBot";
import { SynergyBotPrime } from "./synergyBot";
import { RandomBot } from "./randomBot";
import { PromptNeeded } from "./prompt";
import { cloneWoaTurn, type WoaTurnState } from "./woaState";
import type { GameActionInternal } from "./types";
import { METAL_NAMES } from "./types";

// ── Player kinds ──

export type PlayerKind = "human" | "bot_twonky" | "bot_squash" | "bot_squashV2" | "bot_zoom" | "bot_hulk" | "bot_anvil" | "bot_synergy" | "bot_random";

export interface PlayerConfig {
  kind: PlayerKind;
  name: string;
  character: string;
}

function makePlayerFactory(kind: PlayerKind): PlayerFactory {
  switch (kind) {
    case "human":
      return (deck, game, to, name, char) => new WebPlayer(deck, game, to, name, char);
    case "bot_squash":
      return (deck, game, to, name, char) => new SquashBot(deck, game, to, name, char);
    case "bot_squashV2":
      return (deck, game, to, name, char) => new SquashV2Bot(deck, game, to, name, char);
    case "bot_zoom":
      return (deck, game, to, name, char) => new ZoomBot(deck, game, to, name, char);
    case "bot_hulk":
      // Composite: SquashV3 in seat 0, Zoom in seat 1. Picks a strong
      // specialist for each seat.
      return (deck, game, to, name, char) => createHulkX90(deck, game, to, name, char);
    case "bot_anvil":
      // Hulk's specialists + evolved per-character policies + a learned
      // win-probability veto in seat 1. Strongest bot: 54.3% vs Hulk
      // coin-flipped over 9000 seeded games (see BOT_NOTES.md "Anvil").
      return (deck, game, to, name, char) => createAnvilBot(deck, game, to, name, char);
    case "bot_synergy":
      return (deck, game, to, name, char) => new SynergyBotPrime(deck, game, to, name, char);
    case "bot_random":
      return (deck, game, to, name, char) => new RandomBot(deck, game, to, name, char);
    case "bot_twonky":
    default:
      return (deck, game, to, name, char) => new Twonky(deck, game, to, name, char);
  }
}

/** Map the legacy opponentType strings from the UI to a PlayerKind. */
export function opponentTypeToKind(opponentType: string): PlayerKind {
  if (opponentType === "squash") return "bot_squash";
  if (opponentType === "squashV2") return "bot_squashV2";
  if (opponentType === "zoom") return "bot_zoom";
  if (opponentType === "hulk") return "bot_hulk";
  if (opponentType === "anvil") return "bot_anvil";
  if (opponentType === "synergy") return "bot_synergy";
  if (opponentType === "random") return "bot_random";
  return "bot_twonky";
}

// ── Full engine-state snapshot for prompt rollback & undo ──

interface PlayerSnapshot {
  curDamage: number;
  curMoney: number;
  curMission: number;
  curHealth: number;
  curBoxings: number;
  training: number;
  atium: number;
  burns: number;
  pDamage: number;
  pMoney: number;
  handSize: number;
  alive: boolean;
  smoking: boolean;
  charAbility1: boolean;
  charAbility2: boolean;
  charAbility3: boolean;
  metalTokens: number[];
  metalAvailable: number[];
  metalBurned: number[];
  activeCardId: number | null;
  senseFlag: number | null;
  allyIds: number[];
  handIds: number[];
  deckIds: number[];
  discardIds: number[];
  setAsideIds: number[];
  eliminatedCardNames: string[];
  woa: WoaTurnState;
}

interface CardStateSnap {
  sought: boolean;
  pending: boolean;
  burned?: boolean;
  metalUsed?: number;
  available1?: boolean;
  available2?: boolean;
  availableRiot?: boolean;
  soughtCardId?: number | null;
}

interface GameSnapshot {
  winnerIndex: number | null;
  victoryType: string;
  turncount: number;
  missionRanks: number[][];
  missionTopReachedBy: (number | null)[];
  marketHand: number[];
  marketCards: number[];
  marketDiscard: number[];
  players: PlayerSnapshot[];
  cardStates: Map<number, CardStateSnap>;
  hiddenCardIds: Set<number>;
  /** Log lengths at snapshot time — used by undo to trim any entries that
   *  were appended during the action(s) being rolled back. Works for
   *  single actions and composite (multi-step) actions alike. */
  logLengths: [number, number];
  /** Length of the structured action-event log at snapshot time. Undo trims
   *  the action log back to this so undone moves are not persisted. */
  actionEventsLength: number;
  /** Length of the bot tape at snapshot time, for undo. */
  botTapeLength: number;
  /** Pending deck/damage/mission events captured at snapshot time. Restored
   *  on rollback so events emitted by a partial action (e.g. one that threw
   *  PromptNeeded mid-way) don't leak into the activity log after restore. */
  deckEvents: Game["deckEvents"];
  /** Pending seek events captured at snapshot time. Same restore semantics
   *  as deckEvents — a half-executed seek shouldn't surface a phantom log
   *  entry after rollback. */
  seekEvents: Game["seekEvents"];
  /** K-effect kill requests captured at snapshot time. Restored on rollback
   *  so an undone Maelstrom/Assassinate doesn't leave pending kills queued. */
  pendingKills: Game["pendingKills"];
  /** Optional bookkeeping value the caller can attach to a snapshot via
   *  `setNextSnapshotData`. Used by the hook to record its own pre-action
   *  log length so undo can roll back UI state alongside engine state. */
  externalData?: number;
  /** True if the action that LEFT this state revealed previously-hidden
   *  information (drew a card, refilled the market, blocked with sense, etc.).
   *  When the snapshot sits on top of the undo stack, this flag gates undo:
   *  reversing a revealing action would un-reveal info the player has already
   *  seen, so canUndo returns false. Per-action — earlier dirty actions don't
   *  block undo of later clean ones. */
  dirty?: boolean;
}

// ── Snapshot helpers for effect logging ──

/** Bot action types whose log entry should be enriched with the effect diff
 *  (humans get this via diffToText on their own action path; bots otherwise
 *  log only the bare action description). */
const ABILITY_EFFECT_TYPES = new Set<string>([
  "use_metal", "char_ability_1", "char_ability_3", "ally_ability_1", "ally_ability_2",
  "burn_card", "advance_mission",
]);

interface PSnap {
  damage: number; money: number; health: number; mission: number;
  training: number; atium: number; burns: number; handSize: number;
  pDamage: number; pMoney: number; hand_count: number; allies: string[];
}

function psnap(p: Player): PSnap {
  return {
    damage: p.curDamage, money: p.curMoney, health: p.curHealth,
    mission: p.curMission, training: p.training, atium: p.atium,
    burns: p.burns, handSize: p.handSize, pDamage: p.pDamage,
    pMoney: p.pMoney, hand_count: p.deck.hand.length,
    allies: p.allies.map((a) => a.name),
  };
}

function diffToText(before: PSnap, after: PSnap): string[] {
  const parts: string[] = [];
  const diffs: [keyof PSnap, string][] = [
    ["damage", "damage"], ["money", "money"],
    ["mission", "mission"], ["training", "training"], ["atium", "atium"],
    ["burns", "burns"], ["handSize", "+hand size"],
    ["pDamage", "+perm damage"], ["pMoney", "+perm money"],
  ];
  for (const [key, label] of diffs) {
    const delta = (after[key] as number) - (before[key] as number);
    if (delta > 0) parts.push(`+${delta} ${label}`);
    else if (delta < 0) parts.push(`${delta} ${label}`);
  }
  // Health gets the absolute-range treatment (parallel to mission advance's
  // "(A→B)"): tells you the new HP, not just the delta.
  const healDelta = after.health - before.health;
  if (healDelta > 0) parts.push(`+${healDelta} heal (${before.health}→${after.health})`);
  else if (healDelta < 0) parts.push(`${healDelta} heal (${before.health}→${after.health})`);
  const drawDelta = after.hand_count - before.hand_count;
  if (drawDelta > 0) parts.push(`drew ${drawDelta}`);
  const newAllies = after.allies.filter((n) => !before.allies.includes(n));
  for (const n of newAllies) parts.push(`played ${n}`);
  return parts;
}

import type { CardData } from "../types/game";
interface LogEntry { turn: number; text: string; card?: CardData; cards?: CardData[]; resolvedCards?: CardData[]; eliminatedCards?: CardData[]; actionType?: string; metalIndex?: number; afterBotIdx?: number; marketAtTime?: Array<{ name: string; cost: number }>; moneyAtTime?: { money: number; boxings: number }; handAtStart?: string[]; metalTokens?: number[]; metalAvailable?: number[]; deckRemaining?: number; discardCount?: number; drawnCards?: string[] }

/** Cards a player discarded during the action just performed, as log data. */
function discardedOf(p: Player): CardData[] | undefined {
  const cards = p.discardedThisAction ?? [];
  p.discardedThisAction = [];
  return cards.length > 0 ? cards.map((c) => c.toJSON() as CardData) : undefined;
}

/** What opponents did in response to the action's forced flares/discards. */
function forcedOutcomesOf(p: Player): string[] {
  const out = p.forcedOutcomesThisAction ?? [];
  p.forcedOutcomesThisAction = [];
  return out;
}

/** Cards whose top ability ran inside an action (seek, Atium Duel), for the
 *  log popup to show next to the played card. */
function resolvedCardsOf(events: Game["seekEvents"], playerIndex: number): CardData[] | undefined {
  const cards = events.filter((e) => e.playerIndex === playerIndex && e.card).map((e) => e.card as CardData);
  return cards.length > 0 ? cards : undefined;
}

// ── Structured action log (for replay + post-game review) ──

/** Bot-decision metadata attached to an event when the actor was a bot.
 *  Captures the chosen action's score and the top alternatives the bot
 *  considered, so reviewers can see what was weighed against what. */
export interface ActionAnnotation {
  picked: { score?: number; reason?: string };
  alternatives?: Array<{ description: string; score: number }>;
}

export type ActionEventType =
  | "action"
  | "composite"
  | "prompt"
  | "damage"
  | "sense"
  | "cloud"
  | "ally_defense"
  | "advance_all"
  | "forfeit"
  | "bot_action"
  /** Not a move: every choice the bot made, for exact replay (botTape.ts).
   *  Appended once when the match is saved. */
  | "bot_tape"
  /** Not a move: a tripwire note for debugging (see noteDiagnostic).
   *  Replayers skip it. */
  | "diagnostic";

/** One structured entry in the action log. Human moves are recorded with
 *  enough information to drive a replay (`type` + `args` map to the session
 *  entry-point that produced them). Bot moves are recorded for review only —
 *  at replay time the bot regenerates them deterministically from the seed. */
export interface ActionEvent {
  type: ActionEventType;
  playerIndex: 0 | 1;
  args: Record<string, unknown>;
  turncount: number;
  timestamp: number;
  annotation?: ActionAnnotation;
}

// ── GameSession ──

/** assignDamage target: leave the damage phase and return to the actions
 *  phase as it was before End Turn (only before any damage is assigned). */
export const BACK_TO_TURN = -3;

export type GamePhase = "actions" | "damage" | "sense_defense" | "cloud_defense" | "ally_defense" | "awaiting_prompt" | "game_over";

export interface GameSessionOpts {
  players: [PlayerConfig, PlayerConfig];
  firstPlayer?: 0 | 1;
  testDeck?: boolean;
  /** Optional root seed. Omit to auto-generate via Math.random; supply when
   *  reconstructing a recorded match for replay. All RNG streams (market,
   *  per-player initial decks, mid-game shuffles, per-bot exploration) are
   *  derived from this single value via splitSeed. */
  seed?: number;
  /** Shuffle the Well of Ascension expansion into the market. */
  woa?: boolean;
  /** Replay only: feed bots these recorded choices instead of asking them. */
  botTape?: TapeEntry[];
}

export class GameSession {
  id: string;
  game: Game;
  players: Player[];
  playerKinds: PlayerKind[];
  activePlayer: 0 | 1 = 0;
  /** The player who went first (set at construction, never mutated). */
  firstPlayer: 0 | 1 = 0;
  private _phase: GamePhase = "actions";
  /** Set while respondToPrompt / _resumeBotPrompt leave a prompt by answering it. */
  private _answeringPrompt = false;
  get phase(): GamePhase { return this._phase; }
  set phase(next: GamePhase) {
    // Tripwire: a prompt should only ever end by being answered. If anything
    // else moves the session on, record it so the replay break can be traced.
    if (this._phase === "awaiting_prompt" && next !== "awaiting_prompt"
        && next !== "game_over" && !this._answeringPrompt) {
      this.noteDiagnostic("prompt_left_unanswered", {
        promptType: this._pending_prompt?.promptType ?? null, to: next,
      });
    }
    this._phase = next;
  }

  // Prompt / replay state
  private _pending_prompt: PromptNeeded | null = null;
  /** State just before end_actions, while the damage phase hasn't assigned
   *  anything yet — lets the player return to their turn. */
  private _endTurnBack: { snap: GameSnapshot; undoStack: GameSnapshot[] } | null = null;
  private _pending_action_index: number | null = null;
  /** Prompt answers for the action being replayed: [type, value, seat that
   *  answered]. The seat matters for off-turn prompts, where the defender
   *  answers mid-way through the attacker's action. */
  private _accumulated_responses: [string, number | boolean, number][] = [];
  /** Human whose action is being replayed while the *other* human answers an
   *  off-turn prompt (online play). Null otherwise. */
  private _prompt_actor: 0 | 1 | null = null;
  /** Bot action paused for a human defender's off-turn prompt answer. */
  /** `senseCardId` set when the paused action is a bot advance the human
   *  defender answered with a sense card (null = let through): the resume
   *  replays it through _performBotAdvanceWithSense. */
  private _pending_bot_prompt: { action: GameActionInternal; senseCardId?: number | null } | null = null;
  private _cached_raw: GameActionInternal[] | null = null;
  private _cloud_damage = 0;
  private _defender_hp_at_turn_start: number | null = null;
  private _next_player_after_sense: 0 | 1 = 0;
  /** Set when an advance_mission is paused mid-dispatch for the defender's
   *  sense decision. resolveSense uses this to resume the original action
   *  after the defender chooses. */
  private _pending_advance_action: GameActionInternal | null = null;
  /** Sense card ids the human defender pre-committed in the sense-defense
   *  modal beyond the one used for the current advance. Each subsequent bot
   *  advance this turn auto-consumes the next id (blocking it) without
   *  re-prompting, so selecting two cards in one modal blocks the bot's next
   *  two advances. Drained front-to-back; cleared at turn end. */
  private _senseQueue: number[] = [];
  /** True once the human defender has answered the sense modal for the bot's
   *  current mission pool. While set (and no new mission was added), further
   *  advances spend that pool without re-prompting — the player already
   *  decided how many to block. Reset at the bot turn start. */
  private _senseDecided = false;
  /** Set when the bot's mission total grows (ability/card/ally/tier reward)
   *  after a sense decision. Re-arms the prompt so the player gets to answer
   *  again for the freshly-added mission, even mid-turn. */
  private _senseMissionAdded = false;
  /** Set when an ally-kill is paused for a human defender's cloudA decision.
   *  `source` tells resolveAllyDefense which resume path to take when the
   *  pause unblocks:
   *    "damage"   — paused inside session.assignDamage; resume returns to
   *                 the damage phase so the attacker can keep assigning.
   *    "k_effect" — paused inside _attemptAction's K-drain (Assassinate /
   *                 Coinshot ability 2, Maelstrom, mission first-reached
   *                 K rewards); resume drains remaining queued kills then
   *                 hands control back to the attacker's actions phase. */
  private _pending_ally_kill:
    | {
        attackerIndex: 0 | 1;
        defenderIndex: 0 | 1;
        targetAllyId: number;
        source: "damage" | "k_effect";
      }
    | null = null;
  /** Per-bot-turn resume state, set at the start of `_runBotTurn` and
   *  cleared in `_finishBotTurn`. Lets the bot's turn pause mid-damage-loop
   *  for a human defender's cloudA decision; resolveAllyDefense reads this
   *  to know it should resume the bot turn instead of returning to the
   *  human attacker. The snapshot fields (oppHpBefore, oppAlliesBefore,
   *  oppHandBefore) are captured once at turn-start and used by
   *  _finishBotTurn's post-attack logging. */
  private _bot_turn:
    | {
        botIndex: 0 | 1;
        defenderIndex: 0 | 1;
        botTurn: number;
        /** Opp HP before the bot's turn started. Used by _finishBotTurn to
         *  compute hpLost for the cloud-defense check. */
        oppHpBefore: number;
        restorePerformAction: () => void;
        /** Which sub-step the bot is in. Used by resolveAllyDefense to pick
         *  the right resume path when an ally_defense pause unblocks. */
        step: "actions" | "damage";
      }
    | null = null;
  /** True while resolveSense is driving _attemptAction. The sense_block log
   *  entry is pushed by resolveSense in that case (where we have direct
   *  knowledge of the defender's choice and the card they used), so the
   *  post-detection inside _attemptAction must not push a duplicate. */
  private _resolvingSense = false;

  // Snapshot-based prompt rollback and undo
  private _preActionSnapshot: GameSnapshot | null = null;
  private _undoStack: GameSnapshot[] = [];
  // Optional caller-provided value attached to the next snapshot taken.
  // Cleared on read so successive snapshots don't inherit stale data.
  private _nextSnapshotData: number | null = null;
  private _playerSnapBefore: PSnap | null = null;
  private _missionBefore = 0;
  // Player's rank on the mission they're advancing, snapshotted before the
  // action so the log entry can render "Mission Pits of Hathsin (0→1)".
  // Null when the action isn't advance_mission.
  private _missionRankBefore: number | null = null;
  // For detecting which opponent Sense card was auto-used to block a mission advance.
  private _oppDiscardIdsBefore: Set<number> | null = null;
  // For detecting cards that got eliminated (moved to market trash) during an action.
  private _marketTrashIdsBefore: Set<number> | null = null;
  // Visible market + buyer's spendable money at the moment a buy action starts,
  // attached to the resulting log entry for post-game analysis. Null for non-buy actions.
  private _marketHandBefore: Array<{ name: string; cost: number }> | null = null;
  private _moneyAtTimeBefore: { money: number; boxings: number } | null = null;
  // Per-player card-id sets snapshotted before an action; used to attribute
  // eliminations to the player who owned the card prior to the action.
  private _playerCardsBefore: [Set<number>, Set<number>] | null = null;
  // Undo-batch: while open, multiple playAction calls collapse to one undo entry.
  private _batchStart: { snapshot: GameSnapshot; stackLen: number } | null = null;

  // Health each player had at the start of their most recent turn. Captured
  // for the bot in _runBotTurn (after the human's damage has already landed),
  // so the turn recap can measure the bot's healing against its true turn-
  // start HP. Without this, SP runs the human's attack and the bot's turn in
  // one synchronous call, so the recap's render-based baseline predates the
  // human's damage and a heal that just undoes that damage nets to zero.
  // -1 means "not captured" (e.g. MP human turns, which don't run
  // _runBotTurn); the recap falls back to its render-based baseline there.
  private _turnStartHealth: [number, number] = [-1, -1];

  // Per-player logs (cumulative). Index 0 = player 0, index 1 = player 1.
  private _logs: [LogEntry[], LogEntry[]] = [[], []];
  // Read-pointer into each log for delta consumption (single-player hook use).
  private _logRead: [number, number] = [0, 0];

  // Structured action-event log for replay + post-game review. Append-only
  // during play; trimmed by undo via the snapshot's `actionEventsLength`.
  private _actionEvents: ActionEvent[] = [];
  /** Every choice the bots made (or, in a replay, the ones to repeat). */
  private _botTape: BotTape;

  constructor(opts: GameSessionOpts) {
    this.id = crypto.randomUUID();
    this.playerKinds = [opts.players[0].kind, opts.players[1].kind];

    const factories: [PlayerFactory, PlayerFactory] = [
      makePlayerFactory(this.playerKinds[0]),
      makePlayerFactory(this.playerKinds[1]),
    ];

    const first = opts.firstPlayer ?? 0;
    this.firstPlayer = first;
    this.activePlayer = first;

    // Pass firstPlayer into Game so the starting-HP rule (applyStartingHealth)
    // can run with the correct turn order during setup. Do not re-apply HP
    // here — the helper inside Game is the single source of truth.
    this.game = new Game({
      names: [opts.players[0].name, opts.players[1].name],
      chars: [opts.players[0].character, opts.players[1].character],
      playerFactories: factories,
      testDeck: opts.testDeck ?? false,
      seed: opts.seed,
      firstPlayer: first,
      woa: opts.woa ?? false,
    });
    this.game.offTurnPrompts = true;
    this.players = this.game.players;
    this._botTape = new BotTape(opts.botTape);
    this.players.forEach((p, i) => { if (this._isBot(i)) this._botTape.attach(p); });
    this.game.turncount = 1;

    // Start-of-turn routine for the first player: apply permanent bonuses,
    // play the allies/funding drawn into their initial hand (now pending),
    // then resolve training.
    const p = this.players[first];
    p.curMoney = p.pMoney;
    p.curDamage = p.pDamage;
    this._playPending(first);
    this._resolveTraining(first);

    // If the first player is a bot, run their turn right away.
    if (this._isBot(this.activePlayer)) {
      this._runBotTurn(this.activePlayer);
    }
  }

  private _isBot(i: number): boolean {
    return this.playerKinds[i] !== "human";
  }

  /** Set of every card-id currently owned by a player (deck library + hand +
   *  discard + allies). Used to attribute mid-action eliminations. */
  private _playerCardIdSet(i: number): Set<number> {
    const p = this.players[i];
    const ids = new Set<number>();
    for (const c of p.deck.cards)   ids.add(c.id);
    for (const c of p.deck.hand)    ids.add(c.id);
    for (const c of p.deck.discard) ids.add(c.id);
    for (const c of p.allies)       ids.add(c.id);
    return ids;
  }

  /** Cards an action put in the trash that were the player's own (or that
   *  they bought to eliminate) — not market cards pushed or cleared away. */
  private _eliminatedBy(action: GameActionInternal, trashBefore: Set<number>, ownBefore: Set<number>): CardData[] | undefined {
    const boughtId = action.type === "buy_eliminate" || action.type === "buy_elim_boxings" ? action.card.id : null;
    const cards = this.game.market.discard
      .filter((c) => !trashBefore.has(c.id) && (ownBefore.has(c.id) || c.id === boughtId))
      .map((c) => c.toJSON() as CardData);
    return cards.length > 0 ? cards : undefined;
  }

  // ── Snapshot / restore ──

  private _takeSnapshot(): GameSnapshot {
    const winner = this.game.winner;
    const players: PlayerSnapshot[] = this.players.map((p) => ({
      curDamage: p.curDamage, curMoney: p.curMoney, curMission: p.curMission,
      curHealth: p.curHealth, curBoxings: p.curBoxings, training: p.training,
      atium: p.atium, burns: p.burns, pDamage: p.pDamage, pMoney: p.pMoney,
      handSize: p.handSize, alive: p.alive, smoking: p.smoking,
      charAbility1: p.charAbility1, charAbility2: p.charAbility2, charAbility3: p.charAbility3,
      metalTokens: [...p.metalTokens],
      metalAvailable: [...p.metalAvailable],
      metalBurned: [...p.metalBurned],
      activeCardId: p._active_card?.id ?? null,
      senseFlag: (p as WebPlayer)._sense_flag ?? null,
      allyIds: p.allies.map((a) => a.id),
      handIds: p.deck.hand.map((c) => c.id),
      deckIds: p.deck.cards.map((c) => c.id),
      discardIds: p.deck.discard.map((c) => c.id),
      setAsideIds: p.deck.setAside.map((c) => c.id),
      eliminatedCardNames: [...p.eliminatedCardNames],
      woa: cloneWoaTurn(p.woa),
    }));
    const cardStates = new Map<number, CardStateSnap>();
    for (const c of this._allCards()) {
      const s: CardStateSnap = { sought: c.sought, pending: c.pending };
      if (c instanceof Action) { s.burned = c.burned; s.metalUsed = c.metalUsed; }
      else if (c instanceof Ally) {
        s.available1 = c.available1;
        s.available2 = c.available2;
        s.availableRiot = c.availableRiot;
        s.soughtCardId = c.soughtCardId;
      }
      cardStates.set(c.id, s);
    }
    const externalData = this._nextSnapshotData;
    this._nextSnapshotData = null;
    return {
      winnerIndex: winner ? winner.turnOrder : null,
      victoryType: this.game.victoryType,
      turncount: this.game.turncount,
      missionRanks: this.game.missions.map((m) => [...m.playerRanks]),
      missionTopReachedBy: this.game.missions.map((m) => m.topReachedBy),
      marketHand: this.game.market.hand.map((c) => c.id),
      marketCards: this.game.market.cards.map((c) => c.id),
      marketDiscard: this.game.market.discard.map((c) => c.id),
      players,
      cardStates,
      hiddenCardIds: this._hiddenCardIds(this.activePlayer),
      logLengths: [this._logs[0].length, this._logs[1].length],
      actionEventsLength: this._actionEvents.length,
      botTapeLength: this._botTape.length,
      deckEvents: this.game.deckEvents.map((e) => ({ ...e })),
      seekEvents: this.game.seekEvents.map((e) => ({
        ...e,
        before: { ...e.before },
        after: { ...e.after },
      })),
      pendingKills: this.game.pendingKills.map((e) => ({ ...e })),
      ...(externalData !== null ? { externalData } : {}),
    };
  }

  private _restoreSnapshot(snap: GameSnapshot): void {
    const byId = new Map<number, Card>();
    for (const c of this._allCards()) byId.set(c.id, c);

    this.game.winner = snap.winnerIndex !== null ? this.players[snap.winnerIndex] : null;
    this.game.victoryType = snap.victoryType;
    this.game.turncount = snap.turncount;
    for (let i = 0; i < this.game.missions.length; i++) {
      this.game.missions[i].playerRanks = [...snap.missionRanks[i]];
      this.game.missions[i].topReachedBy = snap.missionTopReachedBy[i] ?? null;
    }
    this.game.market.hand = snap.marketHand.map((id) => byId.get(id)!).filter(Boolean);
    this.game.market.cards = snap.marketCards.map((id) => byId.get(id)!).filter(Boolean);
    this.game.market.discard = snap.marketDiscard.map((id) => byId.get(id)!).filter(Boolean);

    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      const ps = snap.players[i];
      p.curDamage = ps.curDamage; p.curMoney = ps.curMoney; p.curMission = ps.curMission;
      p.curHealth = ps.curHealth; p.curBoxings = ps.curBoxings; p.training = ps.training;
      p.atium = ps.atium; p.burns = ps.burns; p.pDamage = ps.pDamage; p.pMoney = ps.pMoney;
      p.handSize = ps.handSize; p.alive = ps.alive; p.smoking = ps.smoking;
      p.charAbility1 = ps.charAbility1; p.charAbility2 = ps.charAbility2; p.charAbility3 = ps.charAbility3;
      p.metalTokens = [...ps.metalTokens];
      p.metalAvailable = [...ps.metalAvailable];
      p.metalBurned = [...ps.metalBurned];
      p._active_card = ps.activeCardId !== null ? (byId.get(ps.activeCardId) ?? null) : null;
      if (p instanceof WebPlayer) p._sense_flag = ps.senseFlag;
      p.allies = ps.allyIds.map((id) => byId.get(id) as Ally).filter(Boolean);
      p.deck.hand = ps.handIds.map((id) => byId.get(id)!).filter(Boolean);
      p.deck.cards = ps.deckIds.map((id) => byId.get(id)!).filter(Boolean);
      p.deck.discard = ps.discardIds.map((id) => byId.get(id)!).filter(Boolean);
      p.deck.setAside = ps.setAsideIds.map((id) => byId.get(id)!).filter(Boolean);
      p.eliminatedCardNames = [...ps.eliminatedCardNames];
      p.woa = cloneWoaTurn(ps.woa);
    }
    for (const [id, s] of snap.cardStates) {
      const c = byId.get(id);
      if (!c) continue;
      c.sought = s.sought;
      c.pending = s.pending;
      if (c instanceof Action) { c.burned = s.burned ?? false; c.metalUsed = s.metalUsed ?? 0; }
      else if (c instanceof Ally) {
        c.available1 = s.available1 ?? false;
        c.available2 = s.available2 ?? false;
        c.availableRiot = s.availableRiot ?? false;
        c.soughtCardId = s.soughtCardId ?? null;
      }
    }
    this.game.deckEvents = snap.deckEvents.map((e) => ({ ...e }));
    this.game.seekEvents = snap.seekEvents.map((e) => ({
      ...e,
      before: { ...e.before },
      after: { ...e.after },
    }));
    this.game.pendingKills = snap.pendingKills.map((e) => ({ ...e }));
  }

  private _allCards(): Card[] {
    const cards: Card[] = [];
    cards.push(...this.game.market.hand, ...this.game.market.cards, ...this.game.market.discard);
    for (const p of this.players) {
      cards.push(...p.deck.hand, ...p.deck.cards, ...p.deck.discard, ...p.deck.setAside);
      cards.push(...p.allies);
    }
    return cards;
  }

  private _hiddenCardIds(perspective: number): Set<number> {
    const ids = new Set<number>();
    const me = this.players[perspective];
    const opp = this.players[1 - perspective];
    for (const c of me.deck.cards) ids.add(c.id);
    for (const c of opp.deck.hand) ids.add(c.id);
    for (const c of opp.deck.cards) ids.add(c.id);
    for (const c of opp.deck.setAside) ids.add(c.id);
    for (const c of this.game.market.cards) ids.add(c.id);
    return ids;
  }

  private _didRevealInfo(snap: GameSnapshot): boolean {
    const currentHidden = this._hiddenCardIds(this.activePlayer);
    for (const id of snap.hiddenCardIds) {
      if (!currentHidden.has(id)) return true;
    }
    return false;
  }

  // ── Undo ──

  canUndo(): boolean {
    const top = this._undoStack[this._undoStack.length - 1];
    return (
      top !== undefined &&
      !top.dirty &&
      this.phase === "actions" &&
      !this._isBot(this.activePlayer)
    );
  }

  /** Tag the next snapshot taken (by playAction, beginUndoBatch, or
   *  playComposite) with a caller-provided value. Used by the UI hook to
   *  record its own pre-action log length so undo can roll back UI state
   *  alongside engine state. Cleared on read; set fresh each time. */
  setNextSnapshotData(data: number | null): void {
    this._nextSnapshotData = data;
  }

  /** Read the externalData of the snapshot at the top of the undo stack —
   *  i.e. what undo() will restore to. Returns null if the stack is empty
   *  or the top snapshot wasn't tagged. */
  peekUndoData(): number | null {
    const top = this._undoStack[this._undoStack.length - 1];
    return top?.externalData ?? null;
  }

  // ── Structured action log ──

  /** Read-only view of the structured action log. Each entry corresponds to
   *  one external session call (human move) or one bot performAction (bot
   *  move). Persist alongside the seed for replay + post-game review. */
  getActionLog(): readonly ActionEvent[] {
    return this._actionEvents;
  }

  /** The action log as saved with the match: the moves plus the bot tape. */
  getSavedActionLog(): ActionEvent[] {
    if (this._botTape.length === 0) return [...this._actionEvents];
    return [...this._actionEvents, {
      type: "bot_tape", playerIndex: this.playerKinds[0] === "human" ? 1 : 0,
      args: { tape: this._botTape.entries }, turncount: this.game.turncount, timestamp: Date.now(),
    }];
  }

  /** Read-only view of the per-player human-readable activity logs. Used by
   *  saveMatchRecord to persist the chronicle alongside the structured event
   *  log so the postgame screen can rehydrate without replaying. */
  getActivityLogs(): readonly [readonly LogEntry[], readonly LogEntry[]] {
    return this._logs;
  }

  /** Tripwire for "this should never happen" states. Records a diagnostic
   *  event in the action log (with a short call stack) so a broken replay can
   *  be traced to its cause. Also used by the client (useGame). */
  noteDiagnostic(kind: string, details: Record<string, unknown> = {}): void {
    const stack = (new Error().stack ?? "").split("\n").slice(2, 9).map((l) => l.trim()).join(" | ");
    this._pushActionEvent("diagnostic", this.activePlayer, { kind, phase: this._phase, ...details, stack });
    console.warn(`[mistborn] ${kind}`, details);
  }

  private _pushActionEvent(
    type: ActionEventType,
    playerIndex: number,
    args: Record<string, unknown>,
    annotation?: ActionAnnotation,
  ): void {
    const ev: ActionEvent = {
      type,
      playerIndex: playerIndex as 0 | 1,
      args,
      turncount: this.game.turncount,
      timestamp: Date.now(),
    };
    if (annotation) ev.annotation = annotation;
    this._actionEvents.push(ev);
  }

  /** Open a batch so subsequent playAction calls collapse to one undo entry. */
  beginUndoBatch(): void {
    if (this._batchStart) return;
    this._batchStart = {
      snapshot: this._takeSnapshot(),
      stackLen: this._undoStack.length,
    };
  }

  /** Close the batch opened by beginUndoBatch; collapses pushed entries.
   *  The composite snapshot inherits dirty=true if any inner action revealed
   *  info, so undoing the whole composite is forbidden whenever any of its
   *  steps would unreveal something. */
  endUndoBatch(): void {
    if (!this._batchStart) return;
    const { snapshot, stackLen } = this._batchStart;
    this._batchStart = null;
    let anyDirty = false;
    while (this._undoStack.length > stackLen) {
      const popped = this._undoStack.pop()!;
      if (popped.dirty) anyDirty = true;
    }
    snapshot.dirty = anyDirty;
    this._undoStack.push(snapshot);
  }

  undo(): boolean {
    if (!this.canUndo()) return false;
    const snap = this._undoStack.pop()!;
    this._restoreSnapshot(snap);
    this._trimLogsTo(snap);
    // Undo only: a bot action retried after a prompt re-asks the bot, and a
    // replay does the same, so those repeated answers stay on the tape.
    this._botTape.trimTo(snap.botTapeLength);
    this._cached_raw = null;
    return true;
  }

  /** Drop log entries and action events added since `snap` was taken. Works
   *  for single and composite (multi-step) actions uniformly. */
  private _trimLogsTo(snap: GameSnapshot, trimEvents = true): void {
    this._logs[0].length = Math.min(this._logs[0].length, snap.logLengths[0]);
    this._logs[1].length = Math.min(this._logs[1].length, snap.logLengths[1]);
    this._logRead[0] = Math.min(this._logRead[0], this._logs[0].length);
    this._logRead[1] = Math.min(this._logRead[1], this._logs[1].length);
    if (trimEvents) this._actionEvents.length = Math.min(this._actionEvents.length, snap.actionEventsLength);
  }

  // ── Action source name (for logs) ──

  private _actionSourceName(action: GameActionInternal, playerIndex: number): string | null {
    const p = this.players[playerIndex];
    switch (action.type) {
      case "burn_card": return `${action.card.name} (burn)`;
      case "use_metal": return `Used ability ${(action.card as Action).metalUsed} of ${action.card.name}`;
      case "burn_metal": return `Burn ${METAL_NAMES[action.metalIndex]}`;
      case "flare_metal": return `Flare ${METAL_NAMES[action.metalIndex]}`;
      case "use_atium": return `Burn atium as ${METAL_NAMES[action.metalIndex]}`;
      case "ally_ability_1": return `${action.card.name} ability 1`;
      case "ally_ability_2": return `${action.card.name} ability 2`;
      case "char_ability_1": return `${p.character} ability I`;
      case "char_ability_3": return `${p.character} ability III`;
      case "buy": return `Bought ${action.card.name} for ${action.card.cost}`;
      case "buy_eliminate": return `Buy+eliminate ${action.card.name}`;
      case "buy_with_boxings": return `Bought ${action.card.name} for ${action.card.cost} (${action.boxingsCost} boxings)`;
      case "buy_elim_boxings": return `Buy+eliminate ${action.card.name} (${action.boxingsCost} boxings)`;
      case "buy_boxing": return "Bought Boxing (2 money → 1 boxing)";
      case "advance_mission": return `Mission ${action.mission.name}`;
      case "refresh_metal": return `Refresh ${METAL_NAMES[action.metalIndex]} with ${action.card.name}`;
      case "play_item": return `Played ${action.card.name}`;
      case "mission_fadrex": return "Fadrex City: paid 2 boxings to train";
      case "mission_well": return "The Well";
      default: return null;
    }
  }

  /** Action methods finish by calling this so the activity log gets the
   *  draws/shuffles that happened along the way before the new state goes
   *  out to clients. */
  private _returnState(playerIndex: number): Record<string, unknown> {
    this._drainDeckEvents();
    return this.getState(playerIndex);
  }

  /** Drain accumulated deck events (ad-hoc draws + reshuffles) into the
   *  per-player activity logs. Called at the end of every public action
   *  method so the log reflects everything the action triggered. */
  private _drainDeckEvents() {
    const turn = this.game.turncount;

    // Seek events first: a sought card's ability commonly triggers the draw
    // below ("seek Coppercloud → draw 1"), so the seek attribution must land
    // before its "Drew N cards" line to read causally.
    // For bot actors the parent action's log entry is just the move
    // description (no effect diff), so we attach the effect delta here too —
    // that's the only surface where "Used seek on Survive: +3 heal (23→26)"
    // can show. Humans already get the heal/damage/etc. in the action's
    // effect line via diffToText, so their seek entry stays attribution-only.
    for (const event of this.game.seekEvents) {
      const owner = event.playerIndex as 0 | 1;
      let suffix = "";
      if (this._isBot(owner)) {
        const parts: string[] = [];
        const healDelta = event.after.health - event.before.health;
        if (healDelta > 0) parts.push(`+${healDelta} heal (${event.before.health}→${event.after.health})`);
        else if (healDelta < 0) parts.push(`${healDelta} heal (${event.before.health}→${event.after.health})`);
        const dmgDelta = event.after.damage - event.before.damage;
        if (dmgDelta !== 0) parts.push(`${dmgDelta > 0 ? "+" : ""}${dmgDelta} damage`);
        const moneyDelta = event.after.money - event.before.money;
        if (moneyDelta !== 0) parts.push(`${moneyDelta > 0 ? "+" : ""}${moneyDelta} money`);
        const missionDelta = event.after.mission - event.before.mission;
        if (missionDelta !== 0) parts.push(`${missionDelta > 0 ? "+" : ""}${missionDelta} mission`);
        const trainingDelta = event.after.training - event.before.training;
        if (trainingDelta !== 0) parts.push(`${trainingDelta > 0 ? "+" : ""}${trainingDelta} training`);
        if (parts.length > 0) suffix = `: ${parts.join(", ")}`;
      }
      const what = event.via ? `${event.via}: used ${event.cardName}` : `Used seek on ${event.cardName}`;
      this._logs[owner].push({ turn, text: `${what}${suffix}`, ...(event.card ? { card: event.card as CardData } : {}) });
    }
    this.game.seekEvents = [];

    for (const event of this.game.deckEvents) {
      if (event.amount <= 0) continue;
      const owner = event.playerIndex as 0 | 1;
      const noun = `card${event.amount === 1 ? "" : "s"}`;
      // Only push to the owner's log. Each UI renders the opponent's log
      // with the opponent's name prefixed (Bot/Player-X), so a single entry
      // shows up correctly from both perspectives without duplication.
      this._logs[owner].push({ turn, text: `Drew ${event.amount} ${noun}`, drawnCards: event.cards });
      // Mid-turn draws auto-play any Funding cards immediately (deck.ts:112),
      // unlike end-of-turn cleanUp which defers them to next turn's pending
      // playback. Surface that as a separate entry so the money bump is
      // visible in the log.
      const fundingsDrawn = (event.cards ?? []).filter((n) => n === "Funding").length;
      if (fundingsDrawn > 0) {
        const fnoun = fundingsDrawn === 1 ? "funding" : "fundings";
        this._logs[owner].push({ turn, text: `Played ${fundingsDrawn} ${fnoun}` });
      }
    }
    this.game.deckEvents = [];
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      if (p.deck.shuffleOccurred) {
        this._logs[i].push({ turn, text: "Shuffled deck" });
        p.deck.shuffleOccurred = false;
      }
    }
  }

  // ── State for clients ──

  getState(perspective: number = this.activePlayer): Record<string, unknown> {
    // Reveal both hands + discards once the game is over so the postgame
    // screen can show each player's full final state.
    const serializePerspective = this.phase === "game_over" ? null : perspective;
    const state: Record<string, unknown> = this.game.toJSON(serializePerspective);
    state["sessionId"] = this.id;
    state["phase"] = this.phase;
    state["activePlayer"] = this.activePlayer;
    state["myPlayerIndex"] = perspective;
    state["isMyTurn"] = this.activePlayer === perspective;
    state["turnCount"] = this.game.turncount;
    state["turnStartHealth"] = [...this._turnStartHealth];

    if (this.game.winner) {
      const wi = this.game.winner.turnOrder;
      state["isWinner"] = wi === perspective;
    } else {
      state["isWinner"] = false;
    }

    if (this.phase === "actions" && this.activePlayer === perspective) {
      const [serialized, raw] = this.players[perspective].serializeActions(this.game);
      this._cached_raw = raw;
      state["availableActions"] = serialized;
    } else {
      state["availableActions"] = [];
    }

    if (this.phase === "damage" && this.activePlayer === perspective) {
      state["damageTargets"] = this._getDamageTargets(perspective);
      state["canReturnToTurn"] = this._endTurnBack !== null;
      const opp = this.players[1 - perspective];
      state["faceHitBlocked"] = opp.allies.some((a) => a.defender);
    }

    if (this.phase === "sense_defense" && this.activePlayer === perspective) {
      const p = this.players[perspective];
      state["senseCards"] = p.senseCards()
        .map((c) => ({ cardId: c.id, name: c.name, amount: parseInt(c.data[10], 10) }));
      if (this._pending_advance_action && this._pending_advance_action.type === "advance_mission") {
        state["senseMissionName"] = this._pending_advance_action.mission.name;
      }
    }

    if (this.phase === "cloud_defense" && this.activePlayer === perspective) {
      const p = this.players[perspective];
      state["cloudCards"] = p.deck.hand
        .filter((c): c is Action => c instanceof Action && c.data[9] === "cloudP")
        .map((c) => ({ cardId: c.id, name: c.name, reduction: parseInt(c.data[10], 10) }));
      state["incomingDamage"] = this._cloud_damage;
    }

    if (this.phase === "ally_defense" && this.activePlayer === perspective && this._pending_ally_kill) {
      const p = this.players[perspective];
      state["cloudAllyCards"] = p.cloudAllyCards().map((c) => ({ cardId: c.id, name: c.name }));
      const target = p.allies.find((a) => a.id === this._pending_ally_kill!.targetAllyId);
      if (target) {
        state["targetedAlly"] = { name: target.name, cardId: target.id, health: target.health };
      }
    }

    if (this._pending_prompt && this.activePlayer === perspective) {
      state["prompt"] = this._pending_prompt.toJSON();
    }

    // Log fields: cumulative by default (matches multiplayer semantics).
    state["playerLog"] = this._logs[perspective];
    state["botLog"] = this._logs[1 - perspective];
    // canUndo is perspective-aware: only true for whichever human is currently
    // on their turn and can legitimately roll back. Prevents the opponent's
    // undo button from lighting up during your turn in multiplayer.
    state["canUndo"] = this.activePlayer === perspective && this.canUndo();
    return state;
  }

  /**
   * Consume and return log entries added since the last call, formatted for
   * the single-player hook that wants delta-style logs. Returns two arrays:
   * new entries for perspective (playerLogDelta) and for opponent (botLogDelta).
   */
  consumeLogDeltas(perspective: number = 0): { playerLogDelta: LogEntry[]; botLogDelta: LogEntry[] } {
    const pi = perspective as 0 | 1;
    const oi = (1 - pi) as 0 | 1;
    // turn_start entries are analysis-only (hand + token snapshot). They live
    // in the persisted activityLog but must never reach the live UI — they'd
    // both clutter the feed and leak the opponent's hand in PvP.
    const playerLogDelta = this._logs[pi].slice(this._logRead[pi]).filter((e) => e.actionType !== "turn_start");
    const botLogDelta = this._logs[oi].slice(this._logRead[oi]).filter((e) => e.actionType !== "turn_start");
    this._logRead[pi] = this._logs[pi].length;
    this._logRead[oi] = this._logs[oi].length;
    return { playerLogDelta, botLogDelta };
  }

  getBothStates(): [Record<string, unknown>, Record<string, unknown>] {
    return [this.getState(0), this.getState(1)];
  }

  private _getDamageTargets(playerIndex: number) {
    const attacker = this.players[playerIndex];
    const [targets] = this.game.validTargets(attacker);
    return targets.map((t, i) => ({
      index: i, name: t.name, health: t.health, cardId: t.id,
    }));
  }

  // ── Action dispatch ──

  playAction(playerIndex: number, actionIndex: number): Record<string, unknown> {
    if (playerIndex !== this.activePlayer) return { error: "Not your turn" };
    if (this.phase !== "actions") return { error: `Cannot play action in phase: ${this.phase}` };

    const p = this.players[playerIndex] as WebPlayer;

    if (this._cached_raw === null) this.getState(playerIndex);
    if (actionIndex < 0 || actionIndex >= this._cached_raw!.length) {
      return { error: `Invalid action index: ${actionIndex}` };
    }

    const action = this._cached_raw![actionIndex];
    for (const pl of this.players) (pl as WebPlayer).clearPromptResponses?.();

    // Record the call for replay before we mutate any state. Snapshots taken
    // below must point before this event, so undo drops it from the log.
    const eventsBefore = this._actionEvents.length;
    this._pushActionEvent("action", playerIndex, { actionIndex });

    // end_actions: session-managed flow (defer cleanUp until after damage phase
    // so the player can still see their hand during damage assignment).
    if (action.type === "end_actions") {
      // Kept while choosing damage targets so the player can go back to
      // their turn (assignDamage BACK_TO_TURN) until the first target is hit.
      const backSnap = this._takeSnapshot();
      const backUndo = this._undoStack;
      const autoBoxings = p.endActions();
      if (autoBoxings > 0) {
        this._logs[playerIndex].push({
          turn: this.game.turncount,
          text: `Traded ${autoBoxings * 2} money → ${autoBoxings} boxing${autoBoxings > 1 ? "s" : ""}`,
          actionType: "auto_boxing",
        });
      }

      this._defender_hp_at_turn_start = this.players[1 - playerIndex].curHealth;

      if (p.curDamage > 0) {
        this.phase = "damage";
        this._endTurnBack = { snap: backSnap, undoStack: backUndo };
      } else {
        this._executeAttackAndTransition(playerIndex);
      }

      this._cached_raw = null;
      // The bot's turn may have run inline and paused on an off-turn prompt
      // for this player — keep that one.
      if (!this._pending_bot_prompt) this._pending_prompt = null;
      this._preActionSnapshot = null;
      this._playerSnapBefore = null;
      this._undoStack = [];
      return this._returnState(playerIndex);
    }

    this._preActionSnapshot = this._takeSnapshot();
    this._preActionSnapshot.actionEventsLength = eventsBefore;
    this._playerSnapBefore = psnap(p);
    this._missionBefore = p.curMission;
    this._marketTrashIdsBefore = new Set(this.game.market.discard.map((c) => c.id));
    // Snapshot each player's card-id ownership before the action so that any
    // newly-trashed card can be attributed to the player who owned it.
    this._playerCardsBefore = [
      this._playerCardIdSet(0),
      this._playerCardIdSet(1),
    ];
    if (action.type === "buy" || action.type === "buy_with_boxings"
        || action.type === "buy_eliminate" || action.type === "buy_elim_boxings") {
      this._marketHandBefore = this.game.market.hand.map((c) => ({ name: c.name, cost: c.cost }));
      this._moneyAtTimeBefore = { money: p.curMoney, boxings: p.curBoxings };
    } else {
      this._marketHandBefore = null;
      this._moneyAtTimeBefore = null;
    }
    // Snapshot opponent's discard pile before advance_mission so we can
    // identify which Sense card (if any) got auto-used to block.
    if (action.type === "advance_mission") {
      this._missionRankBefore = action.mission.playerRanks[playerIndex];
      const opp = this.players[1 - playerIndex];
      this._oppDiscardIdsBefore = new Set(opp.deck.discard.map((c) => c.id));

      // Pause for the defender's sense decision at the moment of the advance
      // (rather than pre-empting it at the end of their previous turn). Only
      // prompts human defenders with unused sense cards who haven't yet
      // answered for this specific advance.
      const oppIndex = (1 - playerIndex) as 0 | 1;
      const oppWeb = opp as WebPlayer;
      if (
        !this._isBot(oppIndex) &&
        oppWeb._sense_flag === null &&
        opp.senseCards().length > 0
      ) {
        this._pending_advance_action = action;
        // resolveSense runs it via _attemptAction, which may pause on an
        // off-turn prompt (Urteau) and replay by this index.
        this._pending_action_index = actionIndex;
        this._accumulated_responses = [];
        this.phase = "sense_defense";
        this.activePlayer = oppIndex;
        return this._returnState(playerIndex);
      }
    }
    this._pending_action_index = actionIndex;
    this._accumulated_responses = [];

    return this._attemptAction(action, playerIndex);
  }

  /**
   * Play two actions atomically with a single undo entry. Used for composite
   * UI interactions like "burn card + add metal to target" — pressing one
   * button should be one undo step, not two.
   *
   * Takes a snapshot before the first action, plays both via `playAction`
   * (which each push their own snapshots), then collapses the stack so only
   * the pre-composite snapshot remains as the undo point for the pair.
   */
  playComposite(
    playerIndex: number,
    firstIndex: number,
    secondMatch: { code: number; cardIds?: number[] },
  ): Record<string, unknown> {
    if (playerIndex !== this.activePlayer) return { error: "Not your turn" };
    if (this.phase !== "actions") return { error: `Cannot play action in phase: ${this.phase}` };

    const stackLenBefore = this._undoStack.length;
    const preCompositeSnapshot = this._takeSnapshot();

    const first = this.playAction(playerIndex, firstIndex) as Record<string, unknown> & {
      error?: string;
      availableActions?: Array<{ index: number; code: number; cardId?: number }>;
    };
    if (first.error) return first;
    if (this.phase !== "actions") return first;

    const serialized = first.availableActions ?? [];
    const secondAction = serialized.find(
      (a) =>
        a.code === secondMatch.code &&
        (secondMatch.cardIds === undefined ||
          (a.cardId !== undefined && secondMatch.cardIds.includes(a.cardId))),
    );
    if (!secondAction) return first;

    const second = this.playAction(playerIndex, secondAction.index);

    // Collapse any snapshots pushed during the composite into a single entry,
    // OR-ing their dirty tags so the composite is undoable only when none of
    // its inner steps revealed info.
    let anyDirty = false;
    while (this._undoStack.length > stackLenBefore) {
      const popped = this._undoStack.pop()!;
      if (popped.dirty) anyDirty = true;
    }
    preCompositeSnapshot.dirty = anyDirty;
    this._undoStack.push(preCompositeSnapshot);

    return second;
  }

  /**
   * Advance the given mission as many times as the player can afford in a
   * single atomic dispatch. Used by the "+All" button; guest MP clients
   * invoke this via a pending action so the host applies the full sequence
   * rather than just one advance.
   */
  advanceAllMission(playerIndex: number, missionName: string): Record<string, unknown> {
    if (playerIndex !== this.activePlayer) return { error: "Not your turn" };
    if (this.phase !== "actions") return { error: `Cannot play action in phase: ${this.phase}` };
    while (true) {
      if (this.phase !== "actions") break;
      this.getState(playerIndex);
      const raw = this._cached_raw;
      if (!raw) break;
      const actionIdx = raw.findIndex(
        (a) => a.type === "advance_mission" && a.mission.name === missionName,
      );
      if (actionIdx < 0) break;
      const result = this.playAction(playerIndex, actionIdx);
      if (result && (result as { error?: string }).error) break;
    }
    return this._returnState(playerIndex);
  }

  private _attemptAction(action: GameActionInternal, playerIndex: number): Record<string, unknown> {
    const p = this.players[playerIndex] as WebPlayer;
    p.discardedThisAction = []; // re-runs after a prompt start clean
    p.forcedOutcomesThisAction = [];
    try {
      p.performAction(action, this.game);
    } catch (e) {
      if (e instanceof PromptNeeded) {
        this._pending_prompt = e;
        this.phase = "awaiting_prompt";
        // Off-turn prompt: the opponent answers; the actor resumes after.
        if (e.playerIndex !== undefined && e.playerIndex !== playerIndex) {
          this._prompt_actor = playerIndex as 0 | 1;
          this.activePlayer = e.playerIndex as 0 | 1;
        }
        if (this._preActionSnapshot) this._restoreSnapshot(this._preActionSnapshot);
        this._cached_raw = null;
        const [, raw] = p.serializeActions(this.game);
        this._cached_raw = raw;
        return this._returnState(playerIndex);
      }
      throw e;
    }

    this._pending_prompt = null;
    this._accumulated_responses = [];
    // An action that drew cards (or reshuffled) revealed information even when
    // _didRevealInfo's hidden→visible diff misses it: a draw off a reshuffled
    // discard pulls a card that was *visible* in the discard before, so no
    // hidden id flips — yet the player has now seen which card came up and
    // undo must stay blocked. deckEvents/shuffleOccurred are still pending
    // here (drained in _returnState), so check them directly.
    const drewOrShuffled =
      this.game.deckEvents.some((e) => e.type === "draw" && e.playerIndex === playerIndex && e.amount > 0)
      || this.players[playerIndex].deck.shuffleOccurred;
    const revealedInfo = drewOrShuffled
      || (this._preActionSnapshot ? this._didRevealInfo(this._preActionSnapshot) : false);

    const snapBefore = this._playerSnapBefore!;
    const snapAfter = psnap(p);
    // Drop "drew N" — draws are logged on their own "Drew N cards" line by
    // _drainDeckEvents (and a seek-triggered draw belongs under its seek
    // entry, not folded into the parent action's effect summary).
    const effects = diffToText(snapBefore, snapAfter).filter((e) => !e.startsWith("drew "));
    const source = this._actionSourceName(action, playerIndex);
    const missionBefore = this._missionBefore;

    const card = ("card" in action && action.card) ? action.card.toJSON() as CardData : undefined;
    const metalIndex = ("metalIndex" in action && typeof (action as { metalIndex?: number }).metalIndex === "number")
      ? (action as { metalIndex: number }).metalIndex
      : undefined;

    // Detect cards eliminated during this action (newly appeared in market trash).
    // For buy_eliminate/buy_elim_boxings, the bought card itself enters the trash
    // as part of the action semantics — exclude it from the human-readable log
    // so it's not double-reported, but still credit the buyer with the
    // elimination in the persistent counter (they did just trash a card).
    const trashBefore = this._marketTrashIdsBefore;
    const excludeId = (action.type === "buy_eliminate" || action.type === "buy_elim_boxings")
      ? action.card.id : null;
    const eliminatedNames: string[] = [];
    if (trashBefore) {
      for (const c of this.game.market.discard) {
        if (trashBefore.has(c.id)) continue;
        // Persistent attribution: which player owned this card before the action?
        const before = this._playerCardsBefore;
        if (before) {
          // Deck-owned cards are recorded by Player.eliminate itself (covers
          // bots too); only the bought-and-eliminated market card — which
          // never passes through a player deck — is attributed here.
          if (!before[0].has(c.id) && !before[1].has(c.id)) {
            this.players[playerIndex].eliminatedCardNames.push(c.name);
          }
        }
        // Human-readable log entry skips the buy_eliminate target.
        if (c.id !== excludeId) eliminatedNames.push(c.name);
      }
    }
    if (eliminatedNames.length > 0) {
      effects.push(`eliminated ${eliminatedNames.join(", ")}`);
    }
    const discarded = discardedOf(p);
    if (discarded) effects.push(`discarded ${discarded.map((c) => c.name).join(", ")}`);
    effects.push(...forcedOutcomesOf(p));
    if (source) {
      const log = this._logs[playerIndex];
      const logLength = log.length;
      if (action.type === "buy" || action.type === "buy_with_boxings") {
        log.push({
          turn: this.game.turncount, text: source, card, actionType: action.type, metalIndex,
          marketAtTime: this._marketHandBefore ?? undefined,
          moneyAtTime: this._moneyAtTimeBefore ?? undefined,
        });
      } else if (action.type === "buy_boxing") {
        log.push({ turn: this.game.turncount, text: source, actionType: action.type });
      } else if (action.type === "buy_eliminate" || action.type === "buy_elim_boxings") {
        const filtered = effects.filter((e) => !e.includes("money"));
        log.push({
          turn: this.game.turncount,
          text: filtered.length > 0 ? `${source}: ${filtered.join(", ")}` : source,
          card, actionType: action.type, metalIndex,
          marketAtTime: this._marketHandBefore ?? undefined,
          moneyAtTime: this._moneyAtTimeBefore ?? undefined,
        });
      } else if (action.type === "advance_mission") {
        const filtered = effects.filter((e) => e !== "-1 mission");
        const rankBefore = this._missionRankBefore;
        const rankAfter = action.mission.playerRanks[playerIndex];
        const rankAdvanced = rankBefore !== null && rankAfter > rankBefore;
        if (rankAdvanced || filtered.length > 0) {
          const rankPart = rankAdvanced ? ` (${rankBefore}→${rankAfter})` : "";
          const effectsPart = filtered.length > 0 ? `: ${filtered.join(", ")}` : "";
          log.push({ turn: this.game.turncount, text: `${source}${rankPart}${effectsPart}`, actionType: action.type });
        }
      } else if (card) {
        // Any card-bearing action (use_metal, burn_card, refresh_metal, ally_ability_*)
        // always logs so the opponent's UI can flash it, regardless of measurable effects.
        const text = effects.length > 0 ? `${source}: ${effects.join(", ")}` : source;
        const resolvedCards = resolvedCardsOf(this.game.seekEvents, playerIndex);
        log.push({ turn: this.game.turncount, text, card, actionType: action.type, metalIndex, ...(resolvedCards ? { resolvedCards } : {}) });
      } else if (metalIndex !== undefined) {
        // Metal-only actions (burn_metal, flare_metal, use_atium). diffToText doesn't
        // track token state, so always log these so the activity log + combiner can see them.
        const text = effects.length > 0 ? `${source}: ${effects.join(", ")}` : source;
        log.push({ turn: this.game.turncount, text, actionType: action.type, metalIndex });
      } else if (effects.length > 0) {
        // Card-less actions that discard (The Well) show the discards on the eye.
        log.push({ turn: this.game.turncount, text: `${source}: ${effects.join(", ")}`, actionType: action.type, metalIndex,
          ...(discarded ? { cards: discarded } : {}) });
      }
      const eliminatedCards = trashBefore && this._playerCardsBefore
        ? this._eliminatedBy(action, trashBefore, this._playerCardsBefore[playerIndex]) : undefined;
      if (eliminatedCards && log.length > logLength) log[log.length - 1].eliminatedCards = eliminatedCards;
    }

    if (action.type === "advance_mission") {
      const missionSpent = missionBefore - p.curMission;
      // Skip when resolveSense is driving — it pushes the sense_block entry
      // itself with direct knowledge of the chosen card, avoiding duplicates.
      if (missionSpent !== 1 && !this._resolvingSense) {
        // Identify which opponent Sense card was auto-used (newly appeared in discard).
        const opp = this.players[1 - playerIndex];
        const before = this._oppDiscardIdsBefore;
        let senseCard: CardData | undefined = undefined;
        for (const c of opp.deck.discard) {
          if (before && !before.has(c.id) && c instanceof Action && c.data[9] === "sense") {
            senseCard = c.toJSON() as CardData;
            break;
          }
        }
        this._logs[1 - playerIndex].push({
          turn: this.game.turncount,
          text: `Used ${senseCard?.name ?? "Sense"} to block mission advance (−${missionSpent} mission)`,
          card: senseCard,
          actionType: "sense_block",
        });
      }
      this._oppDiscardIdsBefore = null;
    }

    if (this._preActionSnapshot) {
      this._preActionSnapshot.dirty = revealedInfo;
      this._undoStack.push(this._preActionSnapshot);
    }

    this._preActionSnapshot = null;
    this._playerSnapBefore = null;
    this._marketTrashIdsBefore = null;
    this._playerCardsBefore = null;
    this._missionRankBefore = null;
    this._marketHandBefore = null;
    this._moneyAtTimeBefore = null;

    if (this.game.winner) {
      this.phase = "game_over";
      this._undoStack = [];
    }
    this._cached_raw = null;

    // Drain any K-effect kills queued by this action (Assassinate / Coinshot
    // ability 2, Maelstrom, mission first-reached K rewards). Logged via
    // _logKillResult; pauses for `ally_defense` when the defender is a
    // human with a cloudA card in hand (PvP). Drained at the very end of
    // _attemptAction so that on pause, all the action-attribution log
    // entries are already pushed and only the kill outcome is deferred.
    const simulating = (p as Player & { _simulating?: boolean })._simulating === true;
    this._drainPendingKills(playerIndex as 0 | 1, simulating);
    return this._returnState(playerIndex);
  }

  respondToPrompt(playerIndex: number, promptType: string, value: number | boolean | number[]): Record<string, unknown> {
    if (Array.isArray(value)) return this._respondMulti(playerIndex, promptType, value);
    if (playerIndex !== this.activePlayer) return { error: "Not your turn" };
    if (this.phase !== "awaiting_prompt" || !this._pending_prompt) return { error: "No pending prompt" };
    if (promptType !== this._pending_prompt.promptType) {
      return { error: `Expected prompt type ${this._pending_prompt.promptType}, got ${promptType}` };
    }
    if (this._pending_bot_prompt) return this._resumeBotPrompt(playerIndex, promptType, value);
    if (this._preActionSnapshot === null || this._pending_action_index === null) {
      return { error: "No pre-action snapshot — cannot replay" };
    }

    this._accumulated_responses.push([promptType, value, playerIndex]);
    this._pending_prompt = null;
    this._answeringPrompt = true;
    this.phase = "actions";
    this._answeringPrompt = false;

    this._pushActionEvent("prompt", playerIndex, { promptType, value });

    // An off-turn answer hands control back to the human whose action it is.
    const actor = this._prompt_actor ?? playerIndex;
    this._prompt_actor = null;
    this.activePlayer = actor as 0 | 1;

    const p = this.players[actor] as WebPlayer;
    const [, raw] = p.serializeActions(this.game);
    this._cached_raw = raw;
    const action = this._cached_raw[this._pending_action_index];
    this._applyPromptResponses();
    const result = this._attemptAction(action, actor);
    // A sense answer replayed through the prompt is spent once it completes.
    if (!this._pending_prompt) {
      for (const pl of this.players) if (pl instanceof WebPlayer) pl._sense_flag = null;
    }
    return result;
  }

  /** Answer a multi-pick prompt (PromptNeeded.multi) with every picked card
   *  at once: each id is fed to the repeating question in turn (mapped to its
   *  option index at that point, since earlier picks shift indices), then
   *  Skip ends the sequence if fewer than the maximum were picked. Each step
   *  goes through respondToPrompt, so the action log replays unchanged. */
  private _respondMulti(playerIndex: number, promptType: string, cardIds: number[]): Record<string, unknown> {
    const first = this._pending_prompt;
    if (!first || first.promptType !== promptType || !first.multi) {
      return { error: `No multi-pick ${promptType} prompt pending` };
    }
    const max = first.multi.max;
    let picked = 0;
    let result: Record<string, unknown> | null = null;
    for (const id of cardIds.slice(0, max)) {
      const p = this._pending_prompt;
      if (this.phase !== "awaiting_prompt" || !p || p.promptType !== promptType) break;
      const opt = p.options.find((o) => o.cardId === id);
      if (!opt) continue; // no longer a legal pick (e.g. Funding with no money left)
      result = this.respondToPrompt(playerIndex, promptType, opt.index);
      if (result.error) return result;
      picked++;
    }
    const p = this._pending_prompt;
    if (picked < max && this.phase === "awaiting_prompt" && p && p.promptType === promptType
        && p.options.some((o) => o.index === -1)) {
      result = this.respondToPrompt(playerIndex, promptType, -1);
    }
    return result ?? this._returnState(playerIndex);
  }

  /** Load every accumulated prompt answer into the seat that gave it. */
  private _applyPromptResponses(): void {
    for (const pl of this.players) (pl as WebPlayer).clearPromptResponses?.();
    for (const [ptype, pvalue, seat] of this._accumulated_responses) {
      (this.players[seat] as WebPlayer).setPromptResponse?.(ptype, pvalue);
    }
  }

  /** Perform one bot action. When it needs an off-turn answer from the human
   *  defender (forced flare / discard), roll back, pause on that prompt and
   *  return true; respondToPrompt resumes via _resumeBotPrompt. */
  private _performBotAction(action: GameActionInternal, botIndex: 0 | 1, defenderIndex: 0 | 1): boolean {
    const bot = this.players[botIndex];
    const simulating = (bot as Player & { _simulating?: boolean })._simulating === true;
    if (simulating || this._isBot(defenderIndex)) {
      bot.performAction(action, this.game);
      return false;
    }
    const snap = this._takeSnapshot();
    this._applyPromptResponses();
    try {
      bot.performAction(action, this.game);
    } catch (e) {
      if (!(e instanceof PromptNeeded)) throw e;
      this._restoreSnapshot(snap);
      this._trimLogsTo(snap);
      this._pending_bot_prompt = { action };
      this._pending_prompt = e;
      this.phase = "awaiting_prompt";
      this.activePlayer = defenderIndex;
      return true;
    }
    this._pending_bot_prompt = null;
    this._accumulated_responses = [];
    for (const pl of this.players) (pl as WebPlayer).clearPromptResponses?.();
    return false;
  }

  /** Human defender answered an off-turn prompt during a bot's action:
   *  replay that action with the answer, then continue the bot's turn. */
  private _resumeBotPrompt(playerIndex: number, promptType: string, value: number | boolean): Record<string, unknown> {
    const pending = this._pending_bot_prompt!;
    const turn = this._bot_turn;
    if (!turn) return { error: "No bot turn to resume" };
    this._accumulated_responses.push([promptType, value, playerIndex]);
    this._pending_prompt = null;
    this._answeringPrompt = true;
    this.phase = "actions";
    this._answeringPrompt = false;
    this.activePlayer = turn.botIndex;
    this._pushActionEvent("prompt", playerIndex, { promptType, value });

    const paused = pending.senseCardId !== undefined
      ? this._performBotAdvanceWithSense(pending.action, turn.botIndex, turn.defenderIndex, pending.senseCardId)
      : this._performBotAction(pending.action, turn.botIndex, turn.defenderIndex);
    if (paused) return this._returnState(playerIndex);
    if (pending.action.type === "end_actions") {
      if (this._drainBotPendingKills()) return this._returnState(playerIndex);
    } else if (this._runBotActionsStep()) {
      return this._returnState(playerIndex);
    }
    turn.step = "damage";
    if (this._runBotDamageStep()) return this._returnState(playerIndex);
    this._finishBotTurn();
    return this._returnState(playerIndex);
  }

  assignDamage(playerIndex: number, targetIndex: number): Record<string, unknown> {
    if (playerIndex !== this.activePlayer) return { error: "Not your turn" };
    if (this.phase !== "damage") return { error: `Cannot assign damage in phase: ${this.phase}` };

    this._pushActionEvent("damage", playerIndex, { targetIndex });

    const back = this._endTurnBack;
    this._endTurnBack = null;
    if (targetIndex === BACK_TO_TURN) {
      if (!back) return { error: "Can't go back to your turn now" };
      this._restoreSnapshot(back.snap);
      // Keep the action events (end_actions + this back) so replays re-run them.
      this._trimLogsTo(back.snap, false);
      this._undoStack = back.undoStack;
      this.phase = "actions";
      this._cached_raw = null;
      return this._returnState(playerIndex);
    }

    const p = this.players[playerIndex];
    if (targetIndex === -1) {
      this._executeAttackAndTransition(playerIndex);
      return this._returnState(playerIndex);
    }
    if (targetIndex === -2) {
      // Skip face-hit: zero damage and transition. Used when the opponent has
      // a defender (face-hit blocked) or when the attacker chooses not to.
      p.curDamage = 0;
      this._executeAttackAndTransition(playerIndex);
      return this._returnState(playerIndex);
    }

    const [targets, opp] = this.game.validTargets(p);
    if (targetIndex < 0 || targetIndex >= targets.length) {
      return { error: `Invalid target index: ${targetIndex}` };
    }
    const target = targets[targetIndex];
    p.curDamage -= target.health;

    // Human defenders get a prompt to decide whether to spend a cloudA card.
    // Bots auto-decide inside killAlly via their `cloudAlly` override.
    const defenderIndex = (1 - playerIndex) as 0 | 1;
    if (!this._isBot(defenderIndex) && opp.cloudAllyCards().length > 0) {
      this._pending_ally_kill = {
        attackerIndex: playerIndex as 0 | 1,
        defenderIndex,
        targetAllyId: target.id,
        source: "damage",
      };
      this.phase = "ally_defense";
      this.activePlayer = defenderIndex;
      return this._returnState(playerIndex);
    }

    const protectedBy = opp.killAlly(target);
    this._logKillResult(playerIndex as 0 | 1, defenderIndex, target, protectedBy);

    const [newTargets] = this.game.validTargets(p);
    // Only auto-transition when there's no leftover damage to deal. If the
    // kill used all the damage, hand off to the opponent silently; otherwise
    // keep the damage phase open so the player can see remaining damage and
    // explicitly confirm the face-hit (avoids the "turn ended too fast" feel).
    if (newTargets.length === 0 && p.curDamage === 0) {
      this._executeAttackAndTransition(playerIndex);
    }
    return this._returnState(playerIndex);
  }

  /** Resolve ally defense: the human defender either spends a cloudA card
   *  to save the targeted ally (cardId set) or lets it die (cardId === -1).
   *  Mirrors resolveCloud: the attacker already paid damage in assignDamage,
   *  so this only decides survival + hands control back. */
  resolveAllyDefense(playerIndex: number, cardId: number): Record<string, unknown> {
    if (playerIndex !== this.activePlayer) return { error: "Not your turn" };
    if (this.phase !== "ally_defense") return { error: `Cannot resolve ally defense in phase: ${this.phase}` };
    if (!this._pending_ally_kill) return { error: "No pending ally kill" };

    const { attackerIndex, defenderIndex, targetAllyId, source } = this._pending_ally_kill;
    if (playerIndex !== defenderIndex) return { error: "Not your defense to make" };

    const attacker = this.players[attackerIndex];
    const defender = this.players[defenderIndex];
    const target = defender.allies.find((a) => a.id === targetAllyId);
    if (!target) return { error: "Targeted ally not found" };

    this._pushActionEvent("ally_defense", playerIndex, { cardId });

    if (cardId === -1) {
      // Defender declined to save — apply the kill now.
      defender.applyKillAlly(target);
      this._logKillResult(attackerIndex, defenderIndex, target, null);
    } else {
      const card = defender.deck.hand.find(
        (c): c is Action => c instanceof Action && c.id === cardId && c.data[9] === "cloudA",
      );
      if (!card) return { error: `Cloud-ally card ${cardId} not in hand` };
      const idx = defender.deck.hand.indexOf(card);
      if (idx !== -1) defender.deck.hand.splice(idx, 1);
      defender.deck.discard.push(card);
      this._logKillResult(attackerIndex, defenderIndex, target, card);
    }

    this._pending_ally_kill = null;

    // If we paused mid-bot-turn, resume the bot's turn from the step we
    // were in. Actions step drains queued kills + keeps picking actions;
    // damage step drains then continues assigning damage.
    if (this._bot_turn) {
      this.phase = "actions"; // placeholder; resume steps may re-pause
      this.activePlayer = this._bot_turn.botIndex;
      if (this._bot_turn.step === "actions") {
        if (this._runBotActionsStep()) return this._returnState(playerIndex);
        this._bot_turn.step = "damage";
      }
      if (this._runBotDamageStep()) return this._returnState(playerIndex);
      this._finishBotTurn();
      return this._returnState(playerIndex);
    }

    // K-effect resume (human attacker, PvP): drain any remaining queued
    // kills from the same source action (e.g. Maelstrom's other targets)
    // then hand control back to the attacker for their next action. The
    // attacker is still mid-actions phase — not damage.
    if (source === "k_effect") {
      if (this._drainPendingKills(attackerIndex, false)) {
        return this._returnState(playerIndex);
      }
      this.phase = "actions";
      this.activePlayer = attackerIndex;
      if (this.game.winner) this.phase = "game_over";
      return this._returnState(playerIndex);
    }

    // Damage-phase resume (existing path): back to the attacker's damage
    // assignment. Auto-finish the face-hit if no targets and no damage left.
    this.phase = "damage";
    this.activePlayer = attackerIndex;
    if (this.game.winner) { this.phase = "game_over"; return this._returnState(playerIndex); }
    const [newTargets] = this.game.validTargets(attacker);
    if (newTargets.length === 0 && attacker.curDamage === 0) {
      this._executeAttackAndTransition(attackerIndex);
    }
    return this._returnState(playerIndex);
  }

  /** Write the player/opponent log entries for an ally-kill outcome. Called
   *  from both the immediate path (bot defender or no cloudA) and the
   *  prompted path (resolveAllyDefense). */
  private _logKillResult(
    attackerIndex: 0 | 1,
    defenderIndex: 0 | 1,
    target: Ally,
    protectedBy: Action | null,
  ) {
    const opp = this.players[defenderIndex];
    if (protectedBy) {
      // Single entry on the defender's log only — matches the sense_block
      // pattern. The attacker viewing the activity feed sees this as a bot
      // (or opponent) action prefixed with the defender's name, styled in
      // the opponent color. The defender's own viewer sees it in their
      // playerLog with the standard "→" prefix. Phrased neutrally (no
      // "your"/"opponent's") so both perspectives read naturally.
      this._logs[defenderIndex].push({
        turn: this.game.turncount,
        text: `Used ${protectedBy.name} to save ${target.name}`,
        card: protectedBy.toJSON() as CardData,
        actionType: "cloud_ally_block",
        afterBotIdx: this._logs[attackerIndex].length - this._logRead[attackerIndex],
      });
    } else {
      this._logs[attackerIndex].push({
        turn: this.game.turncount,
        text: `Killed ${opp.name}'s ${target.name}`,
      });
      this._logs[defenderIndex].push({
        turn: this.game.turncount,
        text: `Opponent killed your ${target.name}`,
        actionType: "opponent_kill",
        afterBotIdx: this._logs[attackerIndex].length - this._logRead[attackerIndex],
      });
    }
  }

  /** Mirror of _logKillResult for cloudP (Coppercloud) auto-consumption.
   *  When a bot defender's takeDamage swallows cloudP cards, we log them
   *  here so the activity feed shows the defensive play — matching how
   *  resolveCloud logs the human-prompted path. */
  private _logCloudBlock(
    defenderIndex: 0 | 1,
    attackerIndex: 0 | 1,
    cards: Action[],
  ) {
    if (cards.length === 0) return;
    const totalReduction = cards.reduce((sum, c) => sum + parseInt(c.data[10], 10), 0);
    const cardNames = cards.map((c) => c.name).join(" + ");
    const cardsData = cards.map((c) => c.toJSON() as CardData);
    this._logs[defenderIndex].push({
      turn: this.game.turncount,
      text: `${cardNames} blocked ${totalReduction} damage`,
      cards: cardsData,
      actionType: "cloud_block",
    });
    this._logs[attackerIndex].push({
      turn: this.game.turncount,
      text: `Opponent's ${cardNames} blocked ${totalReduction} damage`,
      cards: cardsData,
      actionType: "cloud_block",
    });
  }

  /** Execute a single bot advance the human chose to block with `cardId`
   *  (null = let it through). Sets the sense flag the engine reads, runs the
   *  advance through bot.performAction (which logs + drains deck events),
   *  logs the block, then clears the flag so the next advance re-decides.
   *  Shared by resolveSense (the prompted advance) and _runBotActionsStep
   *  (queue auto-consumed advances). Returns true when the advance paused on
   *  an off-turn prompt for the defender (Urteau after Intrude's flare);
   *  respondToPrompt resumes it via _resumeBotPrompt. */
  private _performBotAdvanceWithSense(
    advance: GameActionInternal,
    attackerIndex: 0 | 1,
    defenderIndex: 0 | 1,
    cardId: number | null,
  ): boolean {
    const defender = this.players[defenderIndex] as WebPlayer;
    defender._sense_flag = cardId ?? -1;
    let usedSenseCard: Action | undefined = undefined;
    if (cardId !== null && advance.type === "advance_mission") {
      usedSenseCard = defender.deck.hand.find(
        (c): c is Action => c.id === cardId && defender.isSenseCard(c),
      );
    }
    if (this._performBotAction(advance, attackerIndex, defenderIndex)) {
      this._pending_bot_prompt!.senseCardId = cardId;
      defender._sense_flag = null;
      return true;
    }
    if (usedSenseCard) {
      const senseValue = parseInt(usedSenseCard.data[10], 10);
      this._logs[defenderIndex].push({
        turn: this.game.turncount,
        text: `Used ${usedSenseCard.name} to block mission advance (−${senseValue} mission)`,
        card: usedSenseCard.toJSON() as CardData,
        actionType: "sense_block",
        // Position in the bot's log delta at push time — lets the renderer
        // interleave this right after the Advance entry that triggered it.
        afterBotIdx: this._logs[attackerIndex].length - this._logRead[attackerIndex],
      });
    }
    defender._sense_flag = null;
    return false;
  }

  /** Resolve a sense-defense prompt. `cardIds` is the modal's selection:
   *  the first id (if any) blocks the current advance; the rest are queued to
   *  auto-block the bot's subsequent advances this turn (no re-prompt). An
   *  empty array means "let this advance through". */
  resolveSense(playerIndex: number, cardIds: number[]): Record<string, unknown> {
    if (playerIndex !== this.activePlayer) return { error: "Not your turn" };
    if (this.phase !== "sense_defense") return { error: `Cannot resolve sense in phase: ${this.phase}` };

    const cardId = cardIds.length > 0 ? cardIds[0] : null;
    this._pushActionEvent("sense", playerIndex, { cardId });

    const defender = this.players[playerIndex] as WebPlayer;
    // -1 sentinel = decided not to use. Distinguishes "asked, declined" from
    // "not asked yet" (null).
    defender._sense_flag = cardId ?? -1;
    // Pre-commit the rest for the bot's upcoming advances this turn.
    this._senseQueue = cardIds.slice(1);
    // The player has now decided for the bot's current mission pool. Further
    // advances spend it without re-prompting until the bot adds more mission.
    this._senseDecided = true;
    this._senseMissionAdded = false;

    const pending = this._pending_advance_action;
    if (pending) {
      this._pending_advance_action = null;
      const attackerIndex = (1 - playerIndex) as 0 | 1;
      this.phase = "actions";
      this.activePlayer = attackerIndex;

      // Bot-attacker resume path: the bot is mid-_runBotActionsStep waiting
      // for this decision. Execute the advance, then continue the actions
      // loop / damage step from where it paused — queued cards auto-block
      // further advances inside _runBotActionsStep.
      if (this._bot_turn) {
        if (this._performBotAdvanceWithSense(pending, attackerIndex, playerIndex as 0 | 1, cardId)) {
          return this._returnState(playerIndex);
        }
        if (this._runBotActionsStep()) return this._returnState(playerIndex);
        this._bot_turn.step = "damage";
        if (this._runBotDamageStep()) return this._returnState(playerIndex);
        this._finishBotTurn();
        return this._returnState(playerIndex);
      }

      // Human-vs-human (MP) path: no auto-consume loop, so the queue is inert
      // here; each advance is its own network round-trip and prompt.
      let usedSenseCard: Action | undefined = undefined;
      if (cardId !== null && pending.type === "advance_mission") {
        usedSenseCard = defender.deck.hand.find(
          (c): c is Action => c.id === cardId && defender.isSenseCard(c),
        );
      }
      // A paused replay restores the pre-action snapshot: keep the sense
      // answer in it so the replay blocks with the same card.
      if (this._preActionSnapshot) this._preActionSnapshot.players[playerIndex].senseFlag = defender._sense_flag;
      this._resolvingSense = true;
      const result = this._attemptAction(pending, attackerIndex);
      this._resolvingSense = false;
      // Paused on the defender's off-turn prompt: respondToPrompt finishes
      // the advance (its own log entry names the sense card) and clears the flag.
      if (this._pending_prompt) return result;

      if (usedSenseCard) {
        const senseValue = parseInt(usedSenseCard.data[10], 10);
        this._logs[playerIndex].push({
          turn: this.game.turncount,
          text: `Used ${usedSenseCard.name} to block mission advance (−${senseValue} mission)`,
          card: usedSenseCard.toJSON() as CardData,
          actionType: "sense_block",
        });
      }

      // Reset so the next advance_mission this turn prompts again.
      defender._sense_flag = null;
      return result;
    }

    // Fallback for callers still using the legacy pre-turn prompt path.
    this._startNextTurn(this._next_player_after_sense);
    return this._returnState(playerIndex);
  }

  /** Resolve cloud defense for a single damage event with the defender's
   *  full set of cloud-card commits. Empty array = "take the damage." All
   *  cards are validated up front, then applied atomically; the phase
   *  always exits afterward, so one popup = one decision per damage event. */
  /** Whether spending cloudP cards could still change the defender's fate.
   *  Returns false (so the caller skips the prompt) when the attacker has
   *  already locked a mission victory this turn — blocking damage can't undo
   *  it, since resolveCloud only reverses a damage ("D") win — or when healing
   *  with every cloudP card in hand still leaves the defender dead. */
  private _cloudDefenseCanMatter(defender: Player, cloudCards: Action[]): boolean {
    if (this.game.victoryType === "M") return false;
    const maxBlock = cloudCards.reduce((sum, c) => sum + parseInt(c.data[10], 10), 0);
    return defender.curHealth + maxBlock > 0;
  }

  resolveCloud(playerIndex: number, cardIds: number[]): Record<string, unknown> {
    if (playerIndex !== this.activePlayer) return { error: "Not your turn" };
    if (this.phase !== "cloud_defense") return { error: `Cannot resolve cloud in phase: ${this.phase}` };

    this._pushActionEvent("cloud", playerIndex, { cardIds });

    const p = this.players[playerIndex];
    const attackerIndex = (1 - playerIndex) as 0 | 1;

    const cards: Action[] = [];
    const seen = new Set<number>();
    for (const cardId of cardIds) {
      if (seen.has(cardId)) continue;
      seen.add(cardId);
      const card = p.deck.hand.find(
        (c): c is Action => c instanceof Action && c.id === cardId && c.data[9] === "cloudP",
      );
      if (!card) return { error: `Cloud card ${cardId} not found in hand` };
      cards.push(card);
    }

    for (const card of cards) {
      const reduction = parseInt(card.data[10], 10);
      p.curHealth = Math.min(p.curHealth + reduction, 40);
      const idx = p.deck.hand.indexOf(card);
      if (idx !== -1) p.deck.hand.splice(idx, 1);
      p.deck.discard.push(card);
    }

    if (cards.length > 0) {
      const totalReduction = cards.reduce((sum, c) => sum + parseInt(c.data[10], 10), 0);
      const cardNames = cards.map((c) => c.name).join(" + ");
      const cardsData = cards.map((c) => c.toJSON() as CardData);
      this._logs[playerIndex].push({
        turn: this.game.turncount,
        text: `${cardNames} blocked ${totalReduction} damage`,
        cards: cardsData,
        actionType: "cloud_block",
      });
      this._logs[attackerIndex].push({
        turn: this.game.turncount,
        text: `Opponent's ${cardNames} blocked ${totalReduction} damage`,
        cards: cardsData,
        actionType: "cloud_block",
      });
    }

    if (p.curHealth > 0) {
      p.alive = true;
      if (this.game.victoryType === "D" && this.game.winner !== p) {
        this.game.winner = null;
        this.game.victoryType = "";
      }
    }

    if (this.game.winner) this.phase = "game_over";
    else this._postAttackCleanup(attackerIndex);
    return this._returnState(playerIndex);
  }

  forfeit(playerIndex: number): Record<string, unknown> {
    this._pushActionEvent("forfeit", playerIndex, {});
    const winnerIndex = (1 - playerIndex) as 0 | 1;
    this.game.winner = this.players[winnerIndex];
    this.game.victoryType = "F";
    this.phase = "game_over";
    return this._returnState(playerIndex);
  }

  // ── Turn flow internals ──

  private _executeAttackAndTransition(attackerIndex: number) {
    const pi = attackerIndex as 0 | 1;
    const oi = (1 - pi) as 0 | 1;
    const p = this.players[pi];
    const opp = this.players[oi];

    const oppHpBefore = this._defender_hp_at_turn_start ?? opp.curHealth;
    const cloudsUsed = this.game.attack(p);
    p.curDamage = 0;  // pDamage is applied at the start of the next turn instead
    const hpLost = oppHpBefore - opp.curHealth;

    // Log any cloudP cards the defender (typically a bot) auto-consumed
    // inside takeDamage, BEFORE the dealt-damage line so the sequence
    // reads as "blocked X, dealt Y". Humans never auto-fire cloudP (their
    // override returns false), so this is a no-op when the defender is a
    // human — that path goes through the cloud_defense prompt below.
    this._logCloudBlock(oi, pi, cloudsUsed);

    if (hpLost > 0) {
      this._logs[pi].push({
        turn: this.game.turncount,
        text: `Dealt ${hpLost} damage to ${opp.name} (${oppHpBefore}→${opp.curHealth})`,
      });
    }

    // Bot defenders already auto-consumed every cloudP card they wanted to
    // (via takeDamage + cloudP heuristic). Remaining cloudP cards in their
    // hand are ones the heuristic deliberately *declined* — entering the
    // cloud_defense phase just to log a misleading "Incoming: residual"
    // line and immediately auto-skip is pure noise. Only enter for humans.
    const humanDefender = !this._isBot(oi);
    const cloudCards = opp.deck.hand.filter((c): c is Action => c instanceof Action && c.data[9] === "cloudP");
    if (hpLost > 0 && cloudCards.length > 0 && humanDefender && this._cloudDefenseCanMatter(opp, cloudCards)) {
      this._cloud_damage = hpLost;
      this._logs[oi].push({ turn: this.game.turncount, text: `Incoming: ${hpLost} damage` });
      this.phase = "cloud_defense";
      this.activePlayer = oi;
      return;
    }

    if (this.game.winner) { this.phase = "game_over"; return; }
    this._postAttackCleanup(pi);
  }

  private _postAttackCleanup(attackerIndex: number) {
    const pi = attackerIndex as 0 | 1;
    const oi = (1 - pi) as 0 | 1;
    const p = this.players[pi];

    // Humans: cleanUp is deferred until now (so they could see their hand in
    // the damage phase). Bots already cleaned up inside performAction("end_actions")
    // before attack — don't double-clean.
    if (!this._isBot(pi)) {
      p.endTurnCleanup(this.game);
      // Drain before _startNextTurn advances turncount so the new-hand draw
      // + any shuffle land in this player's turn block, not the next one.
      this._drainDeckEvents();
    }

    if (this.game.winner) { this.phase = "game_over"; return; }

    // Sense defense is now prompted at the moment of each advance_mission —
    // session.playAction handles human-vs-human, _runBotActionsStep handles
    // bot mission advances against a human defender. The legacy
    // pre-turn prompt used to fire here for the human-vs-bot case (the bot
    // turn ran synchronously and couldn't pause mid-advance); the state
    // machine refactor removed that constraint. Clear any stale flag from
    // a prior partial cycle so the new per-advance prompts are accurate.
    if (!this._isBot(pi)) {
      (p as WebPlayer)._sense_flag = null;
    }
    // Pre-committed sense cards only apply to the turn they were selected in.
    this._senseQueue = [];

    this._startNextTurn(oi);
  }

  private _startNextTurn(nextPlayerIndex: number) {
    const nextPi = nextPlayerIndex as 0 | 1;
    this.activePlayer = nextPi;
    this.game.turncount += 1;
    if (this.game.turncount > 1000) {
      this.game.victoryType = "T";
      this.game.winner = this.players[0];
      this.phase = "game_over";
      return;
    }

    // Start-of-turn effects: arrive BEFORE training.
    // 1. Apply permanent bonuses (curMoney = pMoney, curDamage = pDamage)
    // 2. Play pending allies/funding drawn at end of last turn (they move to
    //    zone / give money now).
    const p = this.players[nextPi];
    p.curMoney = p.pMoney;
    p.curDamage = p.pDamage;
    this._playPending(nextPi);

    this._resolveTraining(nextPi);
    this.phase = "actions";
    this._cached_raw = null;
    this._defender_hp_at_turn_start = null;
    this._preActionSnapshot = null;
    this._playerSnapBefore = null;
    this._undoStack = [];

    // Snapshot start-of-turn hand + resource state for post-game analysis.
    // Combined with per-draw card names and the action log, this lets a
    // reviewer reconstruct hand + token state at every decision point.
    this._logs[nextPi].push({
      turn: this.game.turncount,
      text: `Hand: ${p.deck.hand.map((c) => c.name).join(", ")}`,
      actionType: "turn_start",
      handAtStart: p.deck.hand.map((c) => c.name),
      metalTokens: [...p.metalTokens],
      metalAvailable: [...p.metalAvailable],
      deckRemaining: p.deck.cards.length,
      discardCount: p.deck.discard.length,
    });

    if (this._isBot(nextPi)) {
      this._runBotTurn(nextPi);
    }
  }

  /** Play any allies/funding sitting in hand with pending=true. Allies move
   *  to the zone + run play(); funding runs play() for money. Clears flag.
   *  Logs the auto-played funding count for the activity log. */
  private _playPending(playerIndex: number) {
    const p = this.players[playerIndex];
    const hand = p.deck.hand;
    // Allies: move to zone, run play(), remove from hand
    const remaining: Card[] = [];
    for (const c of hand) {
      if (c.pending && c instanceof Ally) {
        c.pending = false;
        c.play(p);
        p.allies.push(c);
      } else {
        remaining.push(c);
      }
    }
    p.deck.hand = remaining;
    // Funding: play() for money but keep in hand
    let fundingsPlayed = 0;
    for (const c of p.deck.hand) {
      if (c.pending && c instanceof Funding) {
        c.pending = false;
        c.play(p);
        fundingsPlayed++;
      }
    }
    if (fundingsPlayed > 0) {
      const noun = fundingsPlayed === 1 ? "funding" : "fundings";
      this._logs[playerIndex].push({
        turn: this.game.turncount,
        text: `Played ${fundingsPlayed} ${noun}`,
      });
    }
  }

  private _resolveTraining(playerIndex: number) {
    const p = this.players[playerIndex];
    const snap = psnap(p);
    p.resolve("T", "1");
    let effects = diffToText(snap, psnap(p));
    effects = effects.filter((e) => e !== "+1 training");
    if (effects.length > 0) {
      this._logs[playerIndex].push({
        turn: this.game.turncount,
        text: `Training reward (level ${p.training}): ${effects.join(", ")}`,
      });
    }
    // Training rewards can include "C" (draw) — drain now so the draw entry
    // appears in this turn's log block, not deferred to the next player's
    // first action.
    this._drainDeckEvents();
  }

  /** Run a bot's full turn (training already resolved). The turn is split
   *  into:
   *    1. takeActions — synchronous loop in the bot's Player.takeActions,
   *       with K-effect kills drained inline (no pause yet; Phase C target).
   *    2. damage     — session-driven loop in _runBotDamageStep, can pause
   *       for the human defender's cloudA decision (`ally_defense` phase).
   *    3. finish     — game.attack + post-attack logging + cloud check +
   *       cleanup, in `_finishBotTurn`.
   *
   *  When the damage step pauses, `_bot_turn` is left non-null so
   *  resolveAllyDefense knows to resume the loop instead of returning to a
   *  human attacker. */
  private _runBotTurn(botIndex: number) {
    const bi = botIndex as 0 | 1;
    const oi = (1 - bi) as 0 | 1;
    const bot = this.players[bi];
    const opp = this.players[oi];

    const oppHpBefore = opp.curHealth;
    // Capture the bot's HP now — after the human's attack resolved but before
    // the bot acts — so the turn recap measures the bot's healing against its
    // real turn-start HP (see _turnStartHealth).
    this._turnStartHealth[bi] = bot.curHealth;

    // Fresh sense-defense state for this bot turn: nothing decided yet, no
    // pre-committed cards, no mission added.
    this._senseDecided = false;
    this._senseMissionAdded = false;
    this._senseQueue = [];

    // Wrap bot.performAction to capture each action for the bot log
    const originalPerform = bot.performAction.bind(bot);
    const botTurn = this.game.turncount;
    const bi_captured = bi;
    bot.performAction = (action: GameActionInternal, g: Game) => {
      // Lookahead bots (Zoom) call performAction inside snapshot/restore
      // simulation loops to evaluate candidates. Those calls must NOT pollute
      // the activity log or the structured action-event stream — only the
      // committed action does. Bots opt into this by setting _simulating
      // on themselves around their simulation blocks.
      if ((bot as Player & { _simulating?: boolean })._simulating) {
        return originalPerform(action, g);
      }
      const desc = bot.serializeAction(action, g).description;
      const card = ("card" in action && action.card) ? action.card.toJSON() as CardData : undefined;
      const mi = ("metalIndex" in action && typeof (action as { metalIndex?: number }).metalIndex === "number")
        ? (action as { metalIndex: number }).metalIndex
        : undefined;
      // For advance_mission, capture the bot's rank on the mission so the log
      // entry can render "Advance mission Pits of Hathsin (0→1)". Mutated
      // post-performAction below since serializeAction runs before progress().
      const rankBefore = action.type === "advance_mission"
        ? action.mission.playerRanks[bi_captured]
        : null;
      // For ability-firing actions, capture a stat snapshot so the bot's log
      // entry can show the effect ("Used ability 1 of Steelpush: +2 damage").
      // The human path gets this via diffToText already; bots otherwise only
      // log the bare action description. seekEvents emitted during the action
      // are subtracted below so a seek-triggered gain isn't double-counted
      // between this line and its own "Used seek on X" entry.
      const enrichEffects = ABILITY_EFFECT_TYPES.has(action.type);
      const snapBefore = enrichEffects ? psnap(bot) : null;
      const seekStart = g.seekEvents.length;
      const isBuy = action.type === "buy" || action.type === "buy_with_boxings"
        || action.type === "buy_eliminate" || action.type === "buy_elim_boxings";
      const marketAtTime = isBuy
        ? g.market.hand.map((c) => ({ name: c.name, cost: c.cost }))
        : undefined;
      const moneyAtTime = isBuy
        ? { money: bot.curMoney, boxings: bot.curBoxings }
        : undefined;
      const logEntry: LogEntry = {
        turn: botTurn, text: desc, card, actionType: action.type, metalIndex: mi,
        ...(marketAtTime ? { marketAtTime } : {}),
        ...(moneyAtTime ? { moneyAtTime } : {}),
      };
      this._logs[bi_captured].push(logEntry);
      // Record the bot's move in the structured action log. Bot moves are
      // informational at replay time (the bot regenerates them from the
      // seeded RNG) but valuable for post-game review. Bots that score
      // alternatives (e.g. SquashBot) expose lastDecisionAnnotation() so
      // we can attach the considered options + scores to the event.
      const annotation =
        (bot as Player & { lastDecisionAnnotation?: () => ActionAnnotation | null }).lastDecisionAnnotation?.() ?? undefined;
      this._pushActionEvent(
        "bot_action",
        bi_captured,
        {
          actionType: action.type,
          description: desc,
          ...(card ? { cardName: card.name } : {}),
          ...(mi !== undefined ? { metalIndex: mi } : {}),
          ...(marketAtTime ? { marketAtTime } : {}),
          ...(moneyAtTime ? { moneyAtTime } : {}),
        },
        annotation ?? undefined,
      );
      // Capture leftover-money → boxings BEFORE end_actions runs (Player's
      // end_actions case zeroes curMoney and bumps curBoxings silently;
      // session.playAction's human path logs this trade, but bots don't
      // pass through there). Pushed after performAction so the entry
      // appears immediately under the bot's "End actions" line.
      const autoBoxings = action.type === "end_actions" ? Math.floor(bot.curMoney / 2) : 0;
      bot.discardedThisAction = [];
      bot.forcedOutcomesThisAction = [];
      const trashBefore = new Set(g.market.discard.map((c) => c.id));
      const ownBefore = this._playerCardIdSet(bi_captured);
      const result = originalPerform(action, g);
      const eliminatedCards = this._eliminatedBy(action, trashBefore, ownBefore);
      if (eliminatedCards) logEntry.eliminatedCards = eliminatedCards;
      const botDiscards = discardedOf(bot);
      const botForced = forcedOutcomesOf(bot);
      const resolvedCards = resolvedCardsOf(g.seekEvents.slice(seekStart), bi_captured);
      if (resolvedCards) logEntry.resolvedCards = resolvedCards;
      if (rankBefore !== null && action.type === "advance_mission") {
        const rankAfter = action.mission.playerRanks[bi_captured];
        if (rankAfter > rankBefore) {
          logEntry.text = `${desc} (${rankBefore}→${rankAfter})`;
        }
      }
      if (snapBefore) {
        // Absorb seek contributions into the baseline so they don't show on
        // both this line and the seek's own entry.
        const adjusted = { ...snapBefore };
        for (const ev of g.seekEvents.slice(seekStart)) {
          adjusted.health += ev.after.health - ev.before.health;
          adjusted.damage += ev.after.damage - ev.before.damage;
          adjusted.money += ev.after.money - ev.before.money;
          adjusted.mission += ev.after.mission - ev.before.mission;
          adjusted.training += ev.after.training - ev.before.training;
        }
        // Drops drew (deckEvents logs draws separately under "Drew N cards").
        let effects = diffToText(adjusted, psnap(bot)).filter((e) => !e.startsWith("drew "));
        // For advance_mission the rank suffix already conveys progress; the
        // -1 mission-point spend and any Mi tier reward are churn, so drop
        // mission-point lines and keep the substantive tier rewards (heal,
        // money, training, etc.).
        if (action.type === "advance_mission") {
          effects = effects.filter((e) => !e.endsWith(" mission"));
        }
        if (effects.length > 0) logEntry.text = `${logEntry.text}: ${effects.join(", ")}`;
      }
      if (botDiscards) {
        logEntry.text = `${logEntry.text} (discarded ${botDiscards.map((c) => c.name).join(", ")})`;
        if (!logEntry.card) logEntry.cards = botDiscards;
      }
      if (botForced.length > 0) logEntry.text = `${logEntry.text} (${botForced.join(", ")})`;
      if (autoBoxings > 0) {
        this._logs[bi_captured].push({
          turn: botTurn,
          text: `Traded ${autoBoxings * 2} money → ${autoBoxings} boxing${autoBoxings > 1 ? "s" : ""}`,
          actionType: "auto_boxing",
        });
      }
      // Drain now so deck events (cleanup-driven draws, reshuffles) land in
      // the log under the bot's current turncount and interleaved with the
      // bot's own action entries — not after _startNextTurn has advanced
      // turncount to the next player.
      this._drainDeckEvents();
      return result;
    };

    this._bot_turn = {
      botIndex: bi,
      defenderIndex: oi,
      botTurn,
      oppHpBefore,
      restorePerformAction: () => { bot.performAction = originalPerform; },
      step: "actions",
    };

    // Actions step. Replaces Player.takeActions's loop with a session-driven
    // version so the pendingKills drain between actions can pause for a
    // human defender's cloudA decision.
    if (this._runBotActionsStep()) return;

    this._bot_turn.step = "damage";

    // Damage step. Returns true if it paused for ally_defense.
    if (this._runBotDamageStep()) return;

    this._finishBotTurn();
  }

  /** Drive the bot's actions loop. After each action (including end_actions),
   *  drain any K-effect kills queued by that action's resolve chain
   *  (Assassinate / Coinshot ability 2, Maelstrom, mission first-reached K).
   *  When the bot advances a mission against a human defender with sense
   *  cards: auto-block from the pre-committed sense queue if non-empty,
   *  otherwise pause for `sense_defense`.
   *  Returns true if the loop paused (ally_defense or sense_defense). */
  private _runBotActionsStep(): boolean {
    const turn = this._bot_turn;
    if (!turn) return false;
    const bot = this.players[turn.botIndex];
    const simulating = (bot as Player & { _simulating?: boolean })._simulating === true;

    for (;;) {
      if (this._drainBotPendingKills()) return true;

      const actions = bot.availableActions(this.game);
      const action = bot.chooseAction(actions, this.game);
      const missionBefore = bot.curMission;

      // Sense-defense decision for an advance against a human defender.
      if (
        !simulating &&
        action.type === "advance_mission" &&
        !this._isBot(turn.defenderIndex)
      ) {
        const defender = this.players[turn.defenderIndex] as WebPlayer;
        const hasSense = defender.senseCards().length > 0;
        if (hasSense) {
          if (this._senseQueue.length > 0) {
            // Pre-committed in the modal: block this advance without prompting.
            const cardId = this._senseQueue.shift()!;
            if (this._performBotAdvanceWithSense(action, turn.botIndex, turn.defenderIndex, cardId)) return true;
            if (bot.curMission > missionBefore) this._senseMissionAdded = true;
            continue;
          }
          if (!this._senseDecided || this._senseMissionAdded) {
            // First advance of the pool, or the bot replenished its mission
            // since the last decision — prompt for a fresh sense answer.
            this._pending_advance_action = action;
            this.phase = "sense_defense";
            this.activePlayer = turn.defenderIndex;
            return true;
          }
          // Already decided for this pool and no new mission added — let the
          // advance through without re-prompting (_sense_flag is null, so
          // senseCheck won't block it).
        }
      }

      if (this._performBotAction(action, turn.botIndex, turn.defenderIndex)) return true;
      if (bot.curMission > missionBefore) this._senseMissionAdded = true;

      if (action.type === "end_actions") {
        // Drain anything end_actions itself queued (rare, but possible for
        // future cards). Pause here too if needed.
        if (this._drainBotPendingKills()) return true;
        return false;
      }
    }
  }

  /** Apply queued K-effect kills, pausing for `ally_defense` when the
   *  defender is a human with cloudA cards. Returns true on pause. Used by
   *  both the bot-attacker state machine (via _drainBotPendingKills) and
   *  the human-attacker path in _attemptAction. */
  private _drainPendingKills(attackerIndex: 0 | 1, simulating: boolean): boolean {
    while (this.game.pendingKills.length > 0) {
      const req = this.game.pendingKills[0];
      // resolveKillTarget re-picks via attacker's killEnemyAllyIn when the
      // queued target is already dead — keeps multi-K mission crossings
      // killing the same total as the old inline-kill path.
      const target = this.game.resolveKillTarget(req);

      if (!target) {
        // No valid target left — skip silently.
        this.game.pendingKills.shift();
        continue;
      }

      const defender = this.players[req.defenderIndex];
      if (!this._isBot(req.defenderIndex) && defender.cloudAllyCards().length > 0 && !simulating) {
        // Consume the request now — the pause carries the kill data via
        // `_pending_ally_kill`, and resolveAllyDefense applies the outcome
        // (kill or save) directly from there. `source: "k_effect"` tells
        // the resume path to drain any remaining queued kills + return to
        // the actions phase (vs the damage-phase resume).
        this.game.pendingKills.shift();
        this._pending_ally_kill = {
          attackerIndex,
          defenderIndex: req.defenderIndex as 0 | 1,
          targetAllyId: req.targetAllyId,
          source: "k_effect",
        };
        this.phase = "ally_defense";
        this.activePlayer = req.defenderIndex as 0 | 1;
        return true;
      }

      this.game.pendingKills.shift();
      const protectedBy = defender.killAlly(target);
      this._logKillResult(attackerIndex, req.defenderIndex as 0 | 1, target, protectedBy);
    }
    return false;
  }

  /** Convenience wrapper for the bot-attacker path. */
  private _drainBotPendingKills(): boolean {
    const turn = this._bot_turn;
    if (!turn) return false;
    const bot = this.players[turn.botIndex];
    const simulating = (bot as Player & { _simulating?: boolean })._simulating === true;
    return this._drainPendingKills(turn.botIndex, simulating);
  }

  /** Drive the bot's damage-assignment loop. Returns true if the loop
   *  paused for the human defender's cloudA decision (caller must return
   *  immediately so the engine can serve the prompt). */
  private _runBotDamageStep(): boolean {
    const turn = this._bot_turn;
    if (!turn) return false;
    const bot = this.players[turn.botIndex];
    const opp = this.players[turn.defenderIndex];
    const simulating = (bot as Player & { _simulating?: boolean })._simulating === true;

    for (;;) {
      const [targets] = this.game.validTargets(bot);
      const choice = bot.assignDamageIn(targets);
      if (choice === -1) return false;
      const target = targets[choice];
      bot.curDamage -= target.health;

      // Pause for human defender's cloudA decision. Bots auto-decide via
      // their cloudAlly heuristic inside killAlly (no pause needed); sims
      // never pause regardless.
      if (!this._isBot(turn.defenderIndex) && opp.cloudAllyCards().length > 0 && !simulating) {
        this._pending_ally_kill = {
          attackerIndex: turn.botIndex,
          defenderIndex: turn.defenderIndex,
          targetAllyId: target.id,
          source: "damage",
        };
        this.phase = "ally_defense";
        this.activePlayer = turn.defenderIndex;
        return true;
      }

      const protectedBy = opp.killAlly(target);
      this._logKillResult(turn.botIndex, turn.defenderIndex, target, protectedBy);
    }
  }

  /** Post-damage portion of the bot's turn: game.attack + opponent-visible
   *  logging + cloud check + cleanup. Clears `_bot_turn` so subsequent
   *  defense resolvers don't re-enter the bot path. */
  private _finishBotTurn() {
    const turn = this._bot_turn;
    if (!turn) return;
    const { botIndex: bi, defenderIndex: oi, botTurn, oppHpBefore, restorePerformAction } = turn;
    this._bot_turn = null;
    const bot = this.players[bi];
    const opp = this.players[oi];

    const cloudsUsed = this.game.attack(bot);
    bot.curDamage = bot.pDamage;
    restorePerformAction();

    // Opponent-visible kill / sense_block logs are now pushed at the moment
    // each event resolves: _logKillResult fires inside _runBotDamageStep and
    // _drainPendingKills (so saves are surfaced too), and resolveSense logs
    // the sense_block when the human picks "use". The old before/after diff
    // here would double-count those, so it's been removed.
    const hpLost = oppHpBefore - opp.curHealth;

    // If the human defender's cloudP override ever fires (it currently
    // doesn't — WebPlayer.cloudP returns false), surface it. Harmless
    // when empty.
    this._logCloudBlock(oi as 0 | 1, bi as 0 | 1, cloudsUsed);

    // Same logic as _executeAttackAndTransition: only humans get the
    // cloud_defense prompt. Bot defenders have already exercised their
    // cloudP heuristic inside takeDamage; any remaining cloudP cards are
    // ones the bot chose not to spend.
    const humanDefender = !this._isBot(oi);
    const cloudCards = opp.deck.hand.filter((c): c is Action => c instanceof Action && c.data[9] === "cloudP");
    if (hpLost > 0 && cloudCards.length > 0 && humanDefender && this._cloudDefenseCanMatter(opp, cloudCards)) {
      this._cloud_damage = hpLost;
      this._logs[oi].push({
        turn: botTurn,
        text: `Incoming: ${hpLost} damage`,
        actionType: "incoming_damage",
        afterBotIdx: this._logs[bi].length - this._logRead[bi],
      });
      this.phase = "cloud_defense";
      this.activePlayer = oi;
      return;
    }

    if (hpLost > 0) {
      // Push to the BOT'S log so the entry renders in opponent-red with the
      // bot's name prefix: "Hulk X90 — Dealt 5 damage to you". Putting it on
      // the player's log (`_logs[oi]`) styled it as a player-perspective
      // "→ Dealt N damage to you" line which read like the player did it.
      this._logs[bi].push({
        turn: botTurn,
        text: `Dealt ${hpLost} damage to you (${oppHpBefore}→${opp.curHealth})`,
        actionType: "bot_damage",
      });
    }

    if (this.game.winner) { this.phase = "game_over"; return; }

    // Use the same post-attack path as humans. For bots, this skips cleanUp
    // (already done in end_actions) and the sense prompt (auto-true).
    this._postAttackCleanup(bi);
  }

  // ── Multiplayer-specific payload ──

  /** Data to write to InstantDB after an action (host-only). */
  getInstantDBPayload(): Record<string, unknown> {
    const [p0State, p1State] = this.getBothStates();
    let p0Prompt: Record<string, unknown> | null = null;
    let p1Prompt: Record<string, unknown> | null = null;
    if (this._pending_prompt && this.phase === "awaiting_prompt") {
      const promptData = this._pending_prompt.toJSON();
      if (this.activePlayer === 0) p0Prompt = promptData;
      else p1Prompt = promptData;
    }
    return {
      phase: this.phase,
      activePlayer: this.activePlayer,
      turnCount: this.game.turncount,
      p0State, p1State, p0Prompt, p1Prompt,
      winner: this.game.winner?.name ?? "",
      victoryType: this.game.victoryType || "",
      updatedAt: Date.now(),
    };
  }
}
