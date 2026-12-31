import { Card, Action, Ally, Funding, Item, type Seekable } from "./card";
import { freshWoaTurn, cloneWoaTurn, type WoaTurnState } from "./woaState";
import { PlayerDeck, shuffle } from "./deck";
import type { Mission } from "./mission";
import type { Game } from "./game";
import { CHARACTER_DEFS } from "./data/characters";
import type { GameActionInternal, SerializedGameAction } from "./types";
import { METAL_NAMES, TRAINING_REWARDS, ACTION_TYPE_TO_CODE } from "./types";

/** Base starting HP, before going-second compensation. */
export const STARTING_HEALTH = 36;
/** Hard HP cap. Overflow from the going-second bonus becomes starting boxings. */
export const MAX_HEALTH = 40;

/** Compute starting HP (and overflow boxings) for one seat, given who plays
 *  first. Pure — doesn't mutate. Use this whenever you need to know what a
 *  player WOULD start with: recap baselines, post-hoc life reconstruction
 *  from match-history rows, anything off the live engine state.
 *
 *  THE BUG THIS REPLACES: previous code wrote `36 + 2 * turnOrder` in
 *  several places, treating seat index as turn-order position. Those are
 *  only the same when seat 0 plays first. Bot games pin the bot to seat 1,
 *  so the bug silently gave the bot the going-second bonus even when the
 *  bot went first. Has been re-introduced twice. If you ever feel tempted
 *  to write `36 + 2 * seat` again, call this instead. */
export function startingHealthForSeat(
  seat: number,
  firstPlayer: number,
  numPlayers: number = 2,
): { health: number; extraBoxings: number } {
  const positionInTurnOrder = (seat - firstPlayer + numPlayers) % numPlayers;
  const raw = STARTING_HEALTH + 2 * positionInTurnOrder;
  if (raw > MAX_HEALTH) {
    return { health: MAX_HEALTH, extraBoxings: raw - MAX_HEALTH };
  }
  return { health: raw, extraBoxings: 0 };
}

/** Apply starting HP to every player based on actual turn order. Single
 *  source of truth for setting initial HP: Game's constructor calls this,
 *  nothing else should write curHealth at game start. Delegates to
 *  startingHealthForSeat — see there for the formula's rationale. */
export function applyStartingHealth(players: Player[], firstPlayer: number): void {
  const n = players.length;
  for (let i = 0; i < n; i++) {
    const { health, extraBoxings } = startingHealthForSeat(i, firstPlayer, n);
    players[i].curHealth = health;
    players[i].curBoxings += extraBoxings;
  }
}

/** Copy all mutable state from `src` into `dest`. Used by Player.clone and
 *  by callers that want to construct a Player subclass (e.g. a simulation
 *  player) with the same state as an existing player. */
export function copyPlayerState(dest: Player, src: Player, cardMap: Map<number, Card>): void {
  dest.curHealth = src.curHealth;
  dest.smoking = src.smoking;
  dest.pDamage = src.pDamage;
  dest.pMoney = src.pMoney;
  dest.handSize = src.handSize;
  dest.atium = src.atium;
  dest.metalTokens = [...src.metalTokens];
  dest.metalAvailable = [...src.metalAvailable];
  dest.metalBurned = [...src.metalBurned];
  dest.burns = src.burns;
  dest.training = src.training;
  dest.eliminatedCardNames = [...src.eliminatedCardNames];
  dest.charAbility1 = src.charAbility1;
  dest.charAbility2 = src.charAbility2;
  dest.charAbility3 = src.charAbility3;
  dest.alive = src.alive;
  dest.curDamage = src.curDamage;
  dest.curMoney = src.curMoney;
  dest.curMission = src.curMission;
  dest.curBoxings = src.curBoxings;
  dest.ability1metal = src.ability1metal;
  dest.ability1effect = src.ability1effect;
  dest.ability1amount = src.ability1amount;
  dest.woa = cloneWoaTurn(src.woa);

  // Allies are always-in-play — not in any deck collection, so clone fresh
  // and add to the cardMap for cross-reference lookups.
  dest.allies = src.allies.map((a) => {
    const cloned = a.clone() as Ally;
    cardMap.set(a.id, cloned);
    return cloned;
  });

  dest._active_card = src._active_card ? (cardMap.get(src._active_card.id) ?? null) : null;
}

export class Player {
  name: string;
  allies: Ally[] = [];
  game: Game;
  character: string;
  curHealth: number;
  smoking = false;

  pDamage = 0;
  pMoney = 0;
  handSize = 5;
  _active_card: Card | null = null;

  deck: PlayerDeck;
  atium = 0;
  metalTokens: number[] = new Array(9).fill(0);
  metalAvailable: number[] = new Array(9).fill(0);
  metalBurned: number[] = new Array(9).fill(0);
  burns = 1;
  training = 0;
  trainingRewards = TRAINING_REWARDS;
  /** Names of cards that left this player's collection mid-game (eliminated
   *  to the market trash, by their own action or an opponent's). Bought-and-
   *  eliminated cards count for the buyer. Cumulative across the match. */
  eliminatedCardNames: string[] = [];
  charAbility1 = true;
  charAbility2 = true;
  charAbility3 = true;
  turnOrder: number;
  alive = true;

  curDamage = 0;
  curMoney = 0;
  curMission = 0;
  curBoxings = 0;

  ability1metal: string;
  ability1effect: string;
  ability1amount: string;
  ability3effect: string;
  ability3amount: string;
  /** Well of Ascension per-turn bookkeeping. See woaState.ts. */
  woa: WoaTurnState = freshWoaTurn();

  // Effect dispatch table
  private missionFuncs: Record<string, (amount: number) => void>;

  constructor(deck: PlayerDeck, game: Game, turnOrder: number, name = "Player", character = "Kelsier") {
    this.name = name;
    this.game = game;
    this.character = character;
    this.turnOrder = turnOrder;
    this.deck = deck;
    // Default; the real starting HP (including going-second compensation)
    // is applied by applyStartingHealth() during Game setup, once
    // firstPlayer is known. Anything that bypasses that path will get this
    // default — a loud signal that setup wasn't completed correctly.
    this.curHealth = STARTING_HEALTH;

    const charDef = CHARACTER_DEFS[character];
    this.ability1metal = charDef ? String(charDef.ability1Metal) : "0";
    this.ability1effect = charDef?.ability1Effect ?? "D";
    this.ability1amount = charDef?.ability1Amount ?? "1";
    this.ability3effect = charDef?.ability3Effect ?? "D.Mi";
    this.ability3amount = charDef?.ability3Amount ?? "3.3";

    this.missionFuncs = {
      D: (n) => this.damage(n),
      M: (n) => this.money(n),
      H: (n) => this.heal(n),
      C: (n) => this.draw(n),
      E: (n) => this.eliminate(n),
      A: (n) => this.gainAtium(n),
      T: (n) => this.train(n),
      K: (n) => this.killEnemyAlly(n),
      R: (n) => this.refresh(n),
      B: (n) => this.extraBurn(n),
      Pc: (n) => this.permDraw(n),
      Pd: (n) => this.permDamage(n),
      Pm: (n) => this.permMoney(n),
      Bx: (n) => this.gainBoxings(n),
      discardDraw: (n) => this.discardDraw(n),
      riot: (n) => this.riot(n),
      Mi: (n) => this.mission(n),
      seek: (n) => this.seek(n),
      pull: (n) => this.pull(n),
      push: (n) => this.push(n),
      choose: () => { /* handled in resolve() */ },
      special1: () => this.special1(),
      special2: () => this.special2(),
      special3: () => this.special3(),
      special4: () => this.special4(),
      special5: () => this.special5(),
      special6: () => this.special6(),
      special7: () => this.special7(),
      special8: () => this.special8(),
      special9: () => this.special9(),
      special10: () => this.special10(),
      special11: () => this.special11(),
      special12: () => this.special12(),
      special13: () => this.special13(),
      special14: () => this.special14(),
      special15: () => this.special15(),
      special16: () => this.special16(),
      special17: () => this.special17(),
      // ── Well of Ascension ──
      coinshot: (n) => this.coinshot(n),
      coinshotBonus: (n) => this.damage(n * this.woa.coinshotSpent),
      discardForBx: () => this.discardForBx(),
      bxDraw: (n) => this.bxDraw(n),
      revealFunding: () => this.revealFunding(),
      useOppCard: () => this.useOppCard(),
      convince: () => { this.woa.convince = true; },
      atiumDuel: () => this.atiumDuel(),
      atiumDuelAgain: () => this.atiumDuelAgain(),
      useAnyAlly: () => this.useAnyAlly(),
      marketAlly: () => this.marketAlly(),
      elimTopCost: (n) => this.elimTopCost(n),
      searchElim: () => this.searchElim(),
      perBurning: (n) => this.damagePerBurning(n),
      flareAll: () => this.flareAll(),
      healToDmg: () => this.damage(this.woa.healed),
      elimToMi: (n) => this.mission(n * this.woa.eliminated),
      forceFlareOrDiscard: () => this.forceFlareOrDiscard(),
      drawPerOppLoss: () => this.draw(this.woa.oppLoss),
      savantDouble: () => { this.woa.savantDouble = true; },
      savantMarket: () => this.savantMarket(),
      stealBx: (n) => this.stealBx(n),
      refreshForce: () => this.refreshForce(),
      exchangeTop: () => this.exchangeTop(),
      exchangeElim: () => this.exchangeElim(),
      searchAlly: () => this.searchAlly(),
      elimToMarketTop: () => this.elimToMarketTop(),
      forceCopperOrDiscard: () => this.forceCopperOrDiscard(),
      peekDeck: () => this.peekDeck(),
      electrum: () => this.electrum(),
      aluminum: () => this.aluminum(),
      topdeckSelf: () => { this.woa.itemDest = "top"; },
      duralumin: () => { this.woa.duralumin = true; },
      elimSelfOptional: () => {
        const z = this._itemZone;
        if ((z === "hand" || z === "market") && this.confirmIn("supply_cache_elim", "Eliminate Supply Cache?")) this.woa.itemDest = "elim";
      },
      elimSelf: () => { this.woa.itemDest = "elim"; },
      // Well of Ascension missions — top-tier rewards. fadrex / urteau /
      // well are perks held while at rank 12 (hasMissionPerk); nothing to do
      // on arrival. homeland is one-time.
      fadrex: () => { /* perk */ },
      urteau: () => { /* perk */ },
      well: () => { /* perk */ },
      homeland: () => this.homeland(),
    };
  }

  // ── Turn flow (used by bots, overridden for web play) ──

  playTurn(game: Game) {
    // Start-of-turn: apply permanent bonuses, play pending allies/funding drawn
    // at the end of the previous turn. (session.ts does this separately for
    // its unified flow; here we handle it for bot-vs-bot Game.play().)
    this.curMoney = this.pMoney;
    this.curDamage = this.pDamage;
    this.playPending();
    this.resolve("T", "1");
    this.takeActions(game);
    this.assignDamage(game);
    game.attack(this);
    this.curDamage = 0;  // pDamage is applied at the start of the next turn instead
  }

  /** Play allies (→ zone + run play()) and funding (→ money) that were drawn
   *  as pending at the end of the previous turn. */
  playPending() {
    const remaining: Card[] = [];
    for (const c of this.deck.hand) {
      if (c.pending && c instanceof Ally) {
        c.pending = false;
        c.play(this);
        this.allies.push(c);
      } else {
        remaining.push(c);
      }
    }
    this.deck.hand = remaining;
    for (const c of this.deck.hand) {
      if (c.pending && c instanceof Funding) {
        c.pending = false;
        c.play(this);
      }
    }
  }

  takeActions(game: Game) {
    for (;;) {
      const actions = this.availableActions(game);
      const action = this.chooseAction(actions, game);
      this.performAction(action, game);
      // Drain any K-effect kills enqueued during this action's resolve
      // chain (mission rewards, Assassinate/Coinshot ability 2, Maelstrom).
      // Self-play path: applies inline; session-driven play replaces this
      // call with its own pause-aware drain at the same point.
      game.drainPendingKills();
      if (action.type === "end_actions") return;
    }
  }

  selectAction(_actions: GameActionInternal[], _game: Game): GameActionInternal {
    // Base Player uses console (overridden by bots and WebPlayer)
    throw new Error("selectAction not implemented for base Player");
  }

  /** Entry point the turn loops (takeActions, session bot step) use instead
   *  of calling selectAction directly. Bots' selectAction predates Item
   *  cards and never picks play_item, so bots play any Item in hand first;
   *  everything else is the bot's own choice. */
  chooseAction(actions: GameActionInternal[], game: Game): GameActionInternal {
    const perk = this.botMissionPerkAction(actions);
    if (perk) return perk;
    const item = actions.find((a) => a.type === "play_item");
    if (item) return item;
    return this.pickAction(actions, game);
  }

  /** The bot's own choice for a real turn. Bots that search ahead override
   *  this to do it without seeing hidden cards (SquashBot). */
  protected pickAction(actions: GameActionInternal[], game: Game): GameActionInternal {
    return this.selectAction(actions, game);
  }

  /** Bot policy for once-per-turn mission perks (bots' selectAction never
   *  scores them): Fadrex City's 2 boxings → 1 training is always taken;
   *  The Well's discard-and-draw is taken and the bot's own discard choice
   *  decides whether anything is actually cycled. Shared by every bot's
   *  chooseAction (Anvil's WoA override calls it too). */
  botMissionPerkAction(actions: GameActionInternal[]): GameActionInternal | undefined {
    return actions.find((a) => a.type === "mission_fadrex" || a.type === "mission_well");
  }

  assignDamage(game: Game) {
    for (;;) {
      const [targets, opp] = game.validTargets(this);
      const choice = this.assignDamageIn(targets);
      if (choice === -1) return;
      this.curDamage -= targets[choice].health;
      opp.killAlly(targets[choice]);
    }
  }

  assignDamageIn(_targets: Ally[]): number {
    return -1; // Base: don't kill any allies
  }

  // ── Core effect resolution ──

  resolve(effect: string, amount: string) {
    const elist = effect.split(".");
    const vlist = amount.split(".");
    for (let i = 0; i < elist.length; i++) {
      if (elist[i] === "choose") {
        this.choose(vlist[i]);
      } else {
        const e = elist[i];
        const v = parseInt(vlist[i], 10);
        const fn = this.missionFuncs[e];
        if (fn) fn(v);
      }
    }
  }

  // ── Basic effects ──

  damage(amount: number) { this.curDamage += amount; }
  money(amount: number) { this.curMoney += amount; }
  heal(amount: number) {
    if (amount > 0) this.woa.healed += amount;
    this.curHealth += amount;
    if (this.curHealth > 40) this.curHealth = 40;
  }
  mission(amount: number) { this.curMission += amount; }
  draw(amount: number) {
    const beforeHand = this.deck.hand.length;
    this.deck.draw(amount, this);
    // Ad-hoc draws (ability-driven; not the cleanUp end-of-turn deferred
    // draw, which calls deck.draw directly). Surface to the activity log.
    const drew = this.deck.hand.length - beforeHand;
    if (drew > 0) {
      const cards = this.deck.hand.slice(beforeHand).map((c) => c.name);
      this.game.deckEvents.push({ type: "draw", playerIndex: this.turnOrder, amount: drew, cards });
    }
  }
  gainAtium(amount: number) { this.atium += amount; }
  gainBoxings(amount: number) { this.curBoxings += amount; }
  extraBurn(amount: number) { this.burns += amount; }
  permDraw(amount: number) { this.handSize += amount; }
  permMoney(amount: number) { this.pMoney += amount; }
  permDamage(amount: number) { this.pDamage += amount; }

  train(amount: number) {
    for (let i = 0; i < amount; i++) {
      this.training += 1;
      if (this.training in this.trainingRewards) {
        const [eff, amt] = this.trainingRewards[this.training];
        this.resolve(eff, amt);
      } else if (this.training > 20) {
        this.gainAtium(1);
      }
    }
  }

  // ── Interactive decisions (overridden by bots and WebPlayer) ──

  senseCheckIn(_card: Action): boolean { return false; }
  killEnemyAllyIn(_allies: Ally[]): number { return -1; }
  cloudAlly(_card: Card, _ally: Ally): boolean { return false; }
  eliminateIn(_remaining = 1): number { return -1; }
  pullIn(): number { return -1; }
  discardIn(_choices: Card[], _remaining = 1): number { return -1; }
  subdueIn(_choices: Card[]): number { return -1; }
  soarIn(_choices: Card[]): number { return -1; }
  confrontationIn(_choices: Seekable[]): number { return -1; }
  informantIn(_card: Card): boolean { return false; }
  keeperIn(_choices: Card[]): number { return -1; }
  chooseIn(options: string[]): number {
    // Duralumin: bots take the double-flare option rather than top-decking
    // the card forever. (options alternate effect/amount.)
    const dura = options.indexOf("duralumin");
    return dura >= 0 ? dura / 2 : 0;
  }
  refreshIn(_step = 1, _total = 1): number { return 0; }
  pushIn(): number { return -1; }
  riotIn(_riotable: Ally[]): Ally { return _riotable[0]; }
  seekIn(_twice: boolean, _seeker: boolean, _choices: Seekable[]): [number, number] { return [-1, -1]; }
  cloudP(_card: Action): boolean { return false; }

  // ── Well of Ascension decisions ──
  // Defaults are the bot behaviour (simple heuristics, not tuned); WebPlayer
  // overrides each one with a prompt. `kind` doubles as the prompt type.

  /** Pick one of `cards` (index) or -1 to decline (only when `optional`). */
  pickCardIn(kind: string, cards: Card[], _context: string, optional: boolean): number {
    if (cards.length === 0) return -1;
    switch (kind) {
      // Gains / uses: take the most expensive option.
      case "use_any_ally":
      case "homeland":
      case "market_ally":
      case "elim_top_cost":
      case "search_ally": {
        let best = 0;
        for (let i = 1; i < cards.length; i++) if (cards[i].cost > cards[best].cost) best = i;
        return best;
      }
      default:
        // Discards / exchanges / self-eliminations / reorders: decline when
        // allowed, otherwise keep the existing order.
        return optional ? -1 : 0;
    }
  }

  /** Choose how many (0..max) — Coinshot boxings, Traverse boxings. */
  amountIn(_kind: string, max: number, _context: string): number { return max; }

  /** Pick a metal index from `metals`, or -1 to stop (when `optional`). */
  metalPickIn(kind: string, metals: number[], _context: string, optional: boolean): number {
    if (metals.length === 0) return -1;
    if (kind === "aluminum") {
      // Flare one spare token for 2 eliminations, then stop.
      return this.woa.eliminated === 0 ? metals[metals.length - 1] : -1;
    }
    if (kind === "flare_all") {
      // Prefer a metal the opponent still has unused, so it actually bites.
      const opp = this.opponent();
      return metals.find((m) => opp.metalTokens[m] === 0) ?? metals[0];
    }
    if (kind === "disciple") return -1;
    return optional ? -1 : metals[0];
  }

  /** Yes/no decision. */
  confirmIn(kind: string, _context: string): boolean {
    return kind === "convince";
  }

  /** Purely informational message for the player (WebPlayer shows it). */
  noticeIn(_kind: string, _context: string, _cards: Card[] = []): void { /* bots ignore */ }

  /** Off-turn: an opponent forces this player to flare a metal (from
   *  `metals`, all currently unused) or discard a card. Returns the metal to
   *  flare, or -1 to discard instead. Humans use the same heuristic — the
   *  session has no off-turn prompt for this yet. */
  flareOrDiscardIn(metals: number[], _context: string): number {
    if (metals.length === 0) return -1;
    // Give up the metal least represented in next turn's hand.
    let best = metals[0];
    let bestCount = Infinity;
    for (const m of metals) {
      const count = this.deck.hand.filter(
        (c) => c instanceof Action && (c.metal === m || Math.floor(c.metal / 2) * 2 === Math.floor(m / 2) * 2),
      ).length;
      if (count < bestCount) { best = m; bestCount = count; }
    }
    return best;
  }

  /** Off-turn elimination choice (Urteau on a forced flare). Bots use their
   *  normal eliminate heuristic; WebPlayer prompts the defender. */
  offTurnEliminateIn(): number {
    return this.eliminateIn();
  }

  /** Off-turn forced discard: the card this player gives up (index into hand). */
  forcedDiscardIn(_context: string): number {
    const hand = this.deck.hand;
    if (hand.length === 0) return -1;
    let best = 0;
    const score = (c: Card) => (c instanceof Ally ? 100 : 0) + c.cost;
    for (let i = 1; i < hand.length; i++) if (score(hand[i]) < score(hand[best])) best = i;
    return best;
  }

  // ── Sense check ──

  /** True if `card` can be spent right now as an off-turn sense block. The
   *  single gate for every sense check (engine + session) so React cards
   *  (Intrude: needs an unused Tin token to flare) stay consistent. */
  isSenseCard(card: Card): card is Action {
    if (!(card instanceof Action) || card.data[9] !== "sense") return false;
    const react = card.def.reactFlare;
    return react === undefined || this.metalTokens[react] === 0;
  }

  senseCards(): Action[] {
    return this.deck.hand.filter((c): c is Action => this.isSenseCard(c));
  }

  senseCheck(): number {
    for (const card of this.senseCards()) {
      if (this.senseCheckIn(card)) {
        const idx = this.deck.hand.indexOf(card);
        if (idx !== -1) this.deck.hand.splice(idx, 1);
        this.deck.discard.push(card);
        this.onReactUsed(card);
        return parseInt(card.data[10], 10);
      }
    }
    return 0;
  }

  /** React side effects (Intrude): flare the printed metal off-turn (spent
   *  until refreshed, Urteau/Koloss trigger) and draw. The draw is deferred like an end-of-turn
   *  draw so allies/funding wait for the owner's next turn. */
  onReactUsed(card: Action) {
    const m = card.def.reactFlare;
    if (m === undefined) return;
    this.flareOffTurn(m);
    const n = card.def.reactDraw ?? 0;
    if (n > 0) this.deck.draw(n, this, { deferred: true });
  }

  // ── Complex abilities ──

  killEnemyAlly(_amount = 0) {
    const [options, opp] = this.game.validTargets(this, true);
    if (options.length > 0) {
      const choice = this.killEnemyAllyIn(options);
      if (choice !== -1) {
        // Enqueue; drained at the end of the current performAction so the
        // session can pause for a human defender's cloudA decision between
        // the resolve and the actual removal. attackerIndex lets the drain
        // re-pick if the queued target is dead by drain time (matters when
        // two K rewards fire in one mission.progress with deterministic
        // bot picks).
        this.game.pendingKills.push({
          attackerIndex: this.turnOrder,
          defenderIndex: opp.turnOrder,
          targetAllyId: options[choice].id,
        });
      }
    }
  }

  /** Try to kill the given ally. Returns the cloudA card that protected it
   *  (and was discarded) on a save, or null when the ally actually died.
   *  Bots auto-decide via `cloudAlly`. Humans never auto-protect here — the
   *  session promotes the kill into an `ally_defense` phase upstream and
   *  resolves through `applyKillAlly` directly. */
  killAlly(ally: Ally): Action | null {
    // Check for cloudA protection (bot auto-decide path)
    for (const card of [...this.deck.hand]) {
      if (card instanceof Action && card.data[9] === "cloudA") {
        if (this.cloudAlly(card, ally)) {
          const idx = this.deck.hand.indexOf(card);
          if (idx !== -1) this.deck.hand.splice(idx, 1);
          this.deck.discard.push(card);
          return card;
        }
      }
    }
    this.applyKillAlly(ally);
    return null;
  }

  /** Remove an ally + undo its on-play effects without checking cloudA. Used
   *  by `resolveAllyDefense` when the defender declines to spend a cloudA. */
  /** Cards discarded by discardChosen during the current action, so the
   *  session can say what was discarded. Session-managed; not game state. */
  discardedThisAction?: Card[];
  /** What opponents did in response to this player's forced flares /
   *  discards during the current action ("Bot flared Pewter"), for the log. */
  forcedOutcomesThisAction?: string[];

  applyKillAlly(ally: Ally) {
    this.removeAllyFromPlay(ally);
    this.deck.discard.push(ally);
  }

  /** Take an ally out of play, undoing its ongoing effect. The caller decides
   *  where the card goes (discard when killed, market trash when eliminated). */
  removeAllyFromPlay(ally: Ally) {
    if (ally.name === "Noble") this.extraBurn(-1);
    if (ally.name === "Crewleader") this.permDraw(-1);
    if (ally.name === "Smoker") this.smoking = false;
    const idx = this.allies.indexOf(ally);
    if (idx !== -1) this.allies.splice(idx, 1);
    // Should it come back this turn, it comes back unused.
    this.woa.usedAllyIds = this.woa.usedAllyIds.filter((id) => id !== ally.id);
  }

  /** Cards in hand that could protect the given ally from being killed.
   *  Used by the session to decide whether to prompt a human defender. */
  cloudAllyCards(): Action[] {
    return this.deck.hand.filter(
      (c): c is Action => c instanceof Action && c.data[9] === "cloudA",
    );
  }

  /** Eliminate up to `amount` cards from hand, discard, or allies in play.
   *  Choice indices: hand, then discard, then allies (see eliminateIn).
   *  `offTurn`: the choice is made during an opponent's turn (Urteau on a
   *  forced flare). */
  eliminate(amount: number, offTurn = false) {
    for (let i = 0; i < amount; i++) {
      const choice = offTurn ? this.offTurnEliminateIn() : this.eliminateIn(amount - i);
      if (choice === -1) break;
      const pileSize = this.deck.hand.length + this.deck.discard.length;
      let removed: Card;
      if (choice >= pileSize) {
        const ally = this.allies[choice - pileSize];
        if (!ally) break;
        this.removeAllyFromPlay(ally);
        removed = ally;
      } else {
        removed = this.deck.eliminate(choice);
      }
      // Record here (single self-deck elimination path) so BOT eliminations
      // count too — the session's diff-based recording only covers human
      // actions, which made bot eliminatedCounts read 0 forever.
      this.eliminatedCardNames.push(removed.name);
      this.game.market.discard.push(removed);
      this.woa.eliminated += 1;
    }
  }

  pull(amount: number) {
    for (let i = 0; i < amount; i++) {
      const choice = this.pullIn();
      if (choice === -1) return;
      const card = this.deck.discard[choice];
      this.deck.cards.unshift(card);
      this.deck.discard.splice(choice, 1);
    }
  }

  /** Cards in hand that may legally be discarded. Mirrors the Keeper (special15)
   *  filter: an Action that has already been burned or fed metal is committed
   *  for the turn, and discarding spent Funding has to hand back its money. */
  discardableHand(): Card[] {
    const choices: Card[] = [];
    for (const c of this.deck.hand) {
      if (c instanceof Funding && this.curMoney < 1) continue;
      if (c instanceof Action && (c.burned || c.metalUsed > 0)) continue;
      if (this._active_card && c.id === this._active_card.id) continue;
      choices.push(c);
    }
    return choices;
  }

  /** Call before an in-play ally's ability resolves, whatever triggered it,
   *  so not even that ability can discard the ally. */
  private _markAllyUsed(ally: Ally) {
    this.woa.usedAllyIds.push(ally.id);
  }

  /** An ongoing effect of the named ally just triggered on this player's turn:
   *  that ally is used. With several copies, one that can't be discarded
   *  anyway takes the credit. */
  private _markOngoingUsed(name: string) {
    const fresh = this.freshUnusedAllies();
    const copies = this.allies.filter((a) => a.name === name);
    if (copies.length > 0 && copies.every((a) => fresh.includes(a))) this._markAllyUsed(copies[0]);
  }

  /** Burn slots taken this turn: burned metal tokens plus atium. */
  burnSlotsUsed(): number {
    return this.metalTokens.slice(0, -1).filter((v) => v === 1).length + this.metalTokens[8];
  }

  /** Allies that came into play this turn and that nothing has used: no
   *  ability, no ongoing trigger. Physically they'd still be in hand, so
   *  discard effects may take them. */
  freshUnusedAllies(): Ally[] {
    const kept = new Set([...this.woa.alliesAtLastTurnEnd, ...this.woa.usedAllyIds]);
    // Noble's ongoing effect is a burn slot; it's in use once every slot is.
    const nobleBurnUsed = this.burnSlotsUsed() >= this.burns;
    return this.allies.filter((a) => !kept.has(a.id) && !(a.name === "Noble" && nobleBurnUsed));
  }

  /** Everything a discard effect may take: discardable hand cards, then
   *  fresh unused allies. */
  discardOptions(): Card[] {
    return [...this.discardableHand(), ...this.freshUnusedAllies()];
  }

  /** Discard one card chosen from discardOptions(): Funding hands back its
   *  money; an ally leaves play (undoing its on-play effect). */
  discardChosen(card: Card) {
    // For the activity log (session reads and clears it around each action).
    (this.discardedThisAction ??= []).push(card);
    if (card instanceof Ally && this.allies.includes(card)) {
      this.applyKillAlly(card);
      return;
    }
    if (card instanceof Funding) this.curMoney -= 1;
    const idx = this.deck.hand.indexOf(card);
    if (idx !== -1) this.deck.hand.splice(idx, 1);
    this.deck.discard.push(card);
  }

  /** Kar I / Without a Trace: discard up to `amount` cards, then draw one
   *  card per discard. All discards come first, so a freshly drawn card can't
   *  be discarded by the same effect. */
  discardDraw(amount: number) {
    let discarded = 0;
    for (let i = 0; i < amount; i++) {
      const choices = this.discardOptions();
      if (choices.length === 0) break;
      const choice = this.discardIn(choices, amount - i);
      if (choice < 0 || choice >= choices.length) break;
      this.discardChosen(choices[choice]);
      discarded++;
    }
    if (discarded > 0) this.draw(discarded);
  }

  choose(options: string) {
    const ops = options.slice(1, -1).split("/"); // strip parens, split
    const choice = this.chooseIn(ops);
    this.resolve(ops[2 * choice], ops[2 * choice + 1]);
  }

  /** Metals a refresh can pick: flared ones. Atium is left out: its slot
   *  counts the atium burned this turn, so two of them would read as flared. */
  refreshableMetals(): number[] {
    const out: number[] = [];
    for (let m = 0; m < 8; m++) if (this.metalTokens[m] === 2 || this.metalTokens[m] === 4) out.push(m);
    return out;
  }

  refresh(amount: number) {
    // R rewards can refresh more than one metal. In particular, the first
    // player to reach the top of Skaa Caverns receives R × 8 (all eight
    // non-atium metals), so each refresh must consume one unit of the reward.
    // Prompt label "k of N": only as many picks as there are flared metals.
    const total = Math.min(amount, this.refreshableMetals().length);
    for (let i = 0; i < amount; i++) {
      const choice = this.refreshIn(i + 1, total);
      if (!this.refreshableMetals().includes(choice)) continue;
      this.metalTokens[choice] = this.metalTokens[choice] === 4 ? 3 : 0;
    }
  }

  push(_amount = 1) {
    const choice = this.pushIn();
    if (choice > -1) {
      const card = this.game.market.hand[choice];
      this.game.market.discard.push(card);
      this.game.market.buy(card);
    }
  }

  riot(_amount: number) {
    if (this.allyAbilitiesBlocked()) return;
    const riotable: Ally[] = [];
    for (const ally of this.allies) {
      if (ally.availableRiot) riotable.push(ally);
    }
    if (riotable.length > 0) {
      const choice = this.riotIn(riotable);
      this._markAllyUsed(choice);
      choice.riot(this);
    }
  }

  seek(amount: number): Seekable | null {
    let seeker = false;
    let twice = false;
    if (amount === -6) { amount = 6; twice = true; }
    else if (amount === -5) { amount = 5; seeker = true; }

    // Metal-less Items can be sought too — their top ability is their effect.
    const choices: Seekable[] = [];
    for (const c of this.game.market.hand) {
      if (c.cost <= amount && (c instanceof Action || c instanceof Item)) choices.push(c);
    }
    if (choices.length === 0) return null;
    if (choices.length === 1) twice = false;

    const [choice, choice2] = this.seekIn(twice, seeker, choices);
    if (choice > -1) {
      this._applySeekChoice(choices[choice]);
      if (twice && choice2 > -1) {
        this._applySeekChoice(choices[choice2]);
      } else if (seeker) {
        choices[choice].sought = true;
        return choices[choice];
      }
    }
    return null;
  }

  /** Apply one seek pick: snapshot stats before/after ability1 and emit a
   *  seek event for the session to surface in the activity log. Keeps the
   *  heal/damage/etc. earned via seek visible instead of folding silently
   *  into the parent action's effect line. */
  private _applySeekChoice(card: Card, via?: string) {
    const before = {
      health: this.curHealth, damage: this.curDamage, money: this.curMoney,
      mission: this.curMission, training: this.training,
    };
    this.useTopAbility(card);
    const after = {
      health: this.curHealth, damage: this.curDamage, money: this.curMoney,
      mission: this.curMission, training: this.training,
    };
    this.game.seekEvents.push({
      playerIndex: this.turnOrder,
      cardName: card.name,
      card: card.toJSON(),
      ...(via ? { via } : {}),
      before, after,
    });
  }

  /** Apply incoming damage, auto-consuming any cloudP (Coppercloud) cards
   *  the player's bot override opts into. Returns the cards that were
   *  used — callers (session.ts) log them so bot defensive plays show up
   *  in the activity feed the same way cloudA usage does. Humans' cloudP
   *  override returns false, so this list is always empty for them; their
   *  cloudP decisions go through the cloud_defense prompt + resolveCloud
   *  path instead. */
  takeDamage(amount: number): Action[] {
    const cardsUsed: Action[] = [];
    for (const card of [...this.deck.hand]) {
      if (card instanceof Action && card.data[9] === "cloudP") {
        if (this.cloudP(card)) {
          amount = Math.max(amount - parseInt(card.data[10], 10), 0);
          const idx = this.deck.hand.indexOf(card);
          if (idx !== -1) this.deck.hand.splice(idx, 1);
          this.deck.discard.push(card);
          cardsUsed.push(card);
        }
      }
    }
    this.curHealth -= amount;
    if (amount > 0 && this.smoking) this.curHealth += 1;
    if (this.curHealth <= 0) this.alive = false;
    return cardsUsed;
  }

  // ── Special abilities ──

  private _isLowest(m: Mission): boolean {
    const ours = m.playerRanks[this.turnOrder];
    if (ours <= 0) return false;
    let someoneHigher = false;
    for (let i = 0; i < m.playerRanks.length; i++) {
      if (i === this.turnOrder) continue;
      const r = m.playerRanks[i];
      if (r > 0 && r <= ours) return false;
      if (r > ours) someoneHigher = true;
    }
    return someoneHigher;
  }

  private _isHighest(m: Mission): boolean {
    // First player to reach the top of a mission stays "highest" forever,
    // even if an opponent later ties their rank.
    if (m.topReachedBy === this.turnOrder) return true;
    if (m.topReachedBy !== null) return false;
    const ours = m.playerRanks[this.turnOrder];
    if (ours <= 0) return false;
    for (let i = 0; i < m.playerRanks.length; i++) {
      if (i === this.turnOrder) continue;
      if (m.playerRanks[i] >= ours && m.playerRanks[i] > 0) return false;
    }
    return true;
  }

  special1() { // Investigate: +1 money per mission you're lowest on
    const count = this.game.missions.filter((m) => this._isLowest(m)).length;
    this.money(count);
  }
  special2() { // Eavesdrop: advance 1 on every mission you're lowest on
    for (const m of this.game.missions) {
      if (this._isLowest(m)) m.progress(this.turnOrder, 1);
    }
  }
  special3() { // Lookout: draw per mission you're highest on
    const count = this.game.missions.filter((m) => this._isHighest(m)).length;
    this.draw(count);
  }
  special4() { // Hyperaware: +3 damage per mission you're highest on
    const count = this.game.missions.filter((m) => this._isHighest(m)).length;
    this.damage(count * 3);
  }
  special5() { // Coppercloud: draw 1 if lowest on any mission
    for (const m of this.game.missions) {
      if (this._isLowest(m)) { this.draw(1); return; }
    }
  }
  special6() { // House War tier 2: mission += damage, damage = 0
    this.curMission += this.curDamage;
    this.curDamage = 0;
  }
  special7() { // Dominate tier 2: damage += mission, mission = 0
    this.curDamage += this.curMission;
    this.curMission = 0;
  }
  special8() { // Subdue: gain a market card costing <= 5
    const choices = this.game.market.hand.filter((c) => c.cost <= 5);
    const choice = this.subdueIn(choices);
    if (choice === -1) return;
    this.acquire(choices[choice]);
    this.game.market.buy(choices[choice]);
  }
  special9() { // Soar: buy an eliminated card using money/boxings
    const choices = this.game.market.discard.filter((c) => c.cost <= this.curMoney + this.curBoxings);
    const choice = this.soarIn(choices);
    if (choice === -1) return;
    const card = choices[choice];
    if (card.cost <= this.curMoney) {
      this.curMoney -= card.cost;
    } else {
      const boxingsCost = card.cost - this.curMoney;
      this.curMoney = 0;
      this.curBoxings -= boxingsCost;
    }
    // A Buy + Eliminate ally may have already spent an ability before it
    // entered market trash. Soar returns the same card object, so reset its
    // per-turn state before it can be drawn and auto-played again.
    if (card instanceof Ally) card.reset();
    this.acquire(card);
    const idx = this.game.market.discard.indexOf(card);
    if (idx !== -1) this.game.market.discard.splice(idx, 1);
  }
  special10() { // Precise Shot: gain any eliminated card to hand
    const choices = this.game.market.discard;
    const choice = this.soarIn(choices);
    if (choice === -1) return;
    this.deck.hand.push(choices[choice]);
    this.game.market.discard.splice(choice, 1);
  }
  special11() { // Maelstrom: kill all opponent allies + clear market
    // Enqueue per-ally kill requests. Each one becomes an individually-
    // saveable event when the session drains; bot defenders still get to
    // exercise cloudAlly per ally. Market clear runs inline below — it
    // doesn't interact with the kill order.
    for (const player of this.game.players) {
      if (player !== this) {
        for (const ally of player.allies) {
          this.game.pendingKills.push({
            attackerIndex: this.turnOrder,
            defenderIndex: player.turnOrder,
            targetAllyId: ally.id,
          });
        }
      }
    }
    // Trash the cards currently in market.hand (snapshot first — market.buy
    // refills hand from cards/discard, so iterating market.hand directly is
    // an infinite loop). Move each to market.discard, then refill hand once
    // by drawing the original count.
    const cleared = [...this.game.market.hand];
    this.game.market.hand = [];
    for (const card of cleared) {
      this.game.market.discard.push(card);
    }
    this.game.market.draw(cleared.length);
  }
  special12() { // Confrontation 1: play first ability of an eliminated action (or Item)
    const choices: Seekable[] = [];
    for (const card of this.game.market.discard) {
      // Skip Confrontation itself — its ability1 is special12, which would recurse
      if ((card instanceof Action || card instanceof Item) && card.name !== "Confrontation") choices.push(card);
    }
    if (choices.length === 0) return;
    const choice = this.confrontationIn(choices);
    if (choice === -1) return;
    this.useTopAbility(choices[choice]);
  }
  special13() { // Confrontation 2: instant victory
    this.game.victoryType = "C";
    this.game.winner = this;
  }
  special14() { // Informant: look at top of deck, optionally eliminate
    if (this.deck.cards.length > 0 && this.informantIn(this.deck.cards[0])) {
      this.game.market.discard.push(this.deck.cards[0]);
      this.deck.cards.shift();
    }
  }
  special15() { // Keeper: set aside a card from hand
    if (this.deck.hand.length === 0) return;
    const choices: Card[] = [];
    for (const c of this.deck.hand) {
      if (c instanceof Funding && this.curMoney < 1) continue;
      if (c instanceof Action && (c.burned || c.metalUsed > 0)) continue;
      choices.push(c);
    }
    if (choices.length === 0) return;
    const choice = this.keeperIn(choices);
    // keeperIn may return -1 (decline to set aside) or an out-of-range index
    if (choice < 0 || choice >= choices.length) return;
    const card = choices[choice];
    if (card instanceof Funding) this.curMoney -= 1;
    this.deck.setAside.push(card);
    const idx = this.deck.hand.indexOf(card);
    if (idx !== -1) this.deck.hand.splice(idx, 1);
  }
  /** Seeker 1: seek an Action and keep the selected card on this exact ally.
   * The market-wide `sought` marker remains useful for UI state, but is not
   * reliable when more than one Seeker has been used in the same turn. */
  resolveSeekerAbility1(seeker: Ally) {
    const soughtCard = this.seek(-5);
    seeker.soughtCardId = soughtCard?.id ?? null;
  }

  /** Seeker 2: replay only the card selected by this Seeker's ability 1. */
  resolveSeekerAbility2(seeker: Ally) {
    const soughtCard = this.game.market.hand.find((c) => c.id === seeker.soughtCardId);
    if (soughtCard instanceof Action || soughtCard instanceof Item) this.useTopAbility(soughtCard);
  }

  special16() { // Legacy fallback for effects that still resolve special16 directly
    const soughtCard = this.game.market.hand.find((c) => c.sought);
    if (soughtCard instanceof Action || soughtCard instanceof Item) this.useTopAbility(soughtCard);
  }
  special17() { // Mercenary: gain any eliminated card to discard
    const choices = this.game.market.discard;
    const choice = this.soarIn(choices);
    if (choice === -1) return;
    this.acquire(choices[choice]);
    this.game.market.discard.splice(choice, 1);
  }

  // ── Well of Ascension effects ──

  /** True while this player is at the top of the named mission (its
   *  PERMANENT perk is active). */
  hasMissionPerk(missionName: string): boolean {
    return this.game.missions.some((m) => m.name === missionName && m.playerRanks[this.turnOrder] >= 12);
  }

  /** The Homeland (ONE-TIME): search the Market deck for an Ally and put it
   *  into play, then shuffle the Market deck. */
  homeland() {
    const deck = this.game.market.cards;
    const allies = deck.filter((c): c is Ally => c instanceof Ally);
    const i = this.pickCardIn("homeland", allies, "The Homeland: choose an Ally from the Market deck to put into play", false);
    if (i >= 0 && i < allies.length) {
      deck.splice(deck.indexOf(allies[i]), 1);
      this._putAllyInPlay(allies[i]);
    }
    shuffle(deck, this.game.market.rng);
  }

  opponent(): Player {
    return this.game.players[(this.turnOrder + 1) % this.game.players.length];
  }

  hasAlly(name: string): boolean {
    return this.allies.some((a) => a.name === name);
  }

  /** Metals whose token is unused this turn (0..7). */
  unusedMetals(): number[] {
    const out: number[] = [];
    for (let m = 0; m < 8; m++) if (this.metalTokens[m] === 0) out.push(m);
    return out;
  }

  /** Flare metal token `m` on your own turn: the token is spent until
   *  refreshed, and it supplies its metal (×2 under Duralumin). Single path
   *  for the flare_metal action and every effect that flares, so the
   *  ongoing triggers (Koloss, Disciple) apply uniformly. */
  flareToken(m: number) {
    if (m < 0 || m > 7 || this.metalTokens[m] !== 0) return;
    this.metalTokens[m] = 4;
    let provides = m;
    if (this.hasAlly("Disciple") && !this.woa.discipleUsed) {
      const others = [0, 1, 2, 3, 4, 5, 6, 7].filter((x) => x !== m);
      const pick = this.metalPickIn("disciple", others, `Disciple: count the flared ${METAL_NAMES[m]} as another metal?`, true);
      if (pick !== -1) { provides = pick; this.woa.discipleUsed = true; this._markOngoingUsed("Disciple"); }
    }
    const copies = this.woa.duralumin ? 2 : 1;
    this.metalAvailable[provides] += copies;
    this.metalBurned[provides] += copies;
    if (m === 0 && this.hasAlly("Koloss")) {
      this._markOngoingUsed("Koloss");
      this.draw(1);
    }
    this.urteauOnFlare(false);
  }

  /** Urteau used this game turn (once per turn, any player's turn). */
  urteauUsedThisTurn(): boolean {
    return this.woa.urteauTurn === this.game.turncount;
  }

  /** Urteau (PERMANENT): once per turn, when you flare a metal — on your
   *  turn or forced on an opponent's — you may eliminate a card. */
  urteauOnFlare(offTurn: boolean) {
    if (this.urteauUsedThisTurn() || !this.hasMissionPerk("Urteau")) return;
    const before = this.woa.eliminated;
    this.eliminate(1, offTurn);
    if (this.woa.eliminated > before) this.woa.urteauTurn = this.game.turncount;
  }

  /** An effect of this player forces `target` to flare metal `m` off-turn.
   *  Returns true when the token was actually unused (and is now spent). */
  forceFlare(target: Player, m: number): boolean {
    if (target === this || target.metalTokens[m] !== 0) return false;
    this.woa.oppLoss += 1;
    (this.forcedOutcomesThisAction ??= []).push(`${target.name} flared ${METAL_NAMES[m]}`);
    target.flareOffTurn(m);
    return true;
  }

  /** Flare metal `m` on another player's turn (forced, or Intrude's react):
   *  the token is spent until refreshed and gives no metal now, but flare
   *  triggers still fire — Urteau, and Koloss (draw deferred to this
   *  player's next turn like an end-of-turn draw). */
  flareOffTurn(m: number) {
    if (this.metalTokens[m] !== 0) return;
    this.metalTokens[m] = 2;
    this.urteauOnFlare(true);
    if (m === 0 && this.hasAlly("Koloss")) this.deck.draw(1, this, { deferred: true });
  }

  /** `target` discards a card of their choosing from their (next-turn) hand. */
  forceDiscard(target: Player): boolean {
    const idx = target.forcedDiscardIn(`${this.name}: discard a card from your hand`);
    if (idx < 0 || idx >= target.deck.hand.length) {
      (this.forcedOutcomesThisAction ??= []).push(`${target.name} had nothing to discard`);
      return false;
    }
    const [card] = target.deck.hand.splice(idx, 1);
    card.pending = false;
    target.deck.discard.push(card);
    this.woa.oppLoss += 1;
    (this.forcedOutcomesThisAction ??= []).push(`${target.name} discarded ${card.name}`);
    return true;
  }

  /** Move one of this player's own cards to the market trash, counting it as
   *  an elimination this turn. */
  private _eliminateOwn(card: Card) {
    this.eliminatedCardNames.push(card.name);
    this.game.market.discard.push(card);
    this.woa.eliminated += 1;
  }

  /** Acquire a card (buy / gain) into the discard pile — or onto the deck
   *  when Convince is pending and the player opts in. */
  acquire(card: Card) {
    if (this.woa.convince) {
      this.woa.convince = false;
      if (this.confirmIn("convince", `Convince: put ${card.name} on top of your deck?`)) {
        this.deck.cards.unshift(card);
        return;
      }
    }
    this.deck.discard.push(card);
  }

  /** Put an ally straight into play (Senator / Tracker / Atium-style gains
   *  into hand — this engine plays allies the moment they reach the hand). */
  private _putAllyInPlay(ally: Ally) {
    ally.reset();
    ally.play(this);
    this.allies.push(ally);
  }

  /** Resolve the top ability of any card on this player's behalf. */
  /** Use any card's top ability on this player's behalf. Items go through
   *  useItem so "this card" effects follow the card wherever it is. */
  useTopAbility(card: Card) {
    if (card instanceof Item) this.useItem(card);
    else if (card instanceof Action) card.ability1(this);
    else if (card instanceof Ally && card.def.ability1Effect) this.resolve(card.def.ability1Effect, card.def.ability1Amount ?? "");
  }

  /** Metal tokens + cards currently burning (Scheme). */
  burningCount(): number {
    let n = this.metalTokens[8];
    for (let m = 0; m < 8; m++) if (this.metalTokens[m] === 1 || this.metalTokens[m] === 4) n += 1;
    for (const c of this.deck.hand) if (c instanceof Action && c.burned) n += 1;
    return n;
  }

  /** Scheme. Its own method so the game review can tell when it's paid for. */
  damagePerBurning(n: number) {
    this.damage(n * this.burningCount());
  }

  coinshot(max: number) {
    const cap = Math.min(max, this.curBoxings);
    if (cap <= 0) return;
    const k = Math.max(0, Math.min(cap, this.amountIn("coinshot", cap, `Coinshot: pay up to ${cap} boxing${cap > 1 ? "s" : ""} for 3 damage each`)));
    this.curBoxings -= k;
    this.woa.coinshotSpent += k;
    this.damage(3 * k);
  }

  discardForBx() {
    for (;;) {
      const choices = this.discardOptions();
      if (choices.length === 0) return;
      const i = this.pickCardIn("traverse_discard", choices, "Traverse: discard any number of cards, gaining a boxing for each", true);
      if (i < 0 || i >= choices.length) return;
      this.discardChosen(choices[i]);
      this.curBoxings += 1;
    }
  }

  bxDraw(max: number) {
    const cap = Math.min(max, this.curBoxings);
    if (cap <= 0) return;
    const k = Math.max(0, Math.min(cap, this.amountIn("traverse_draw", cap, `Traverse: spend up to ${cap} boxings, draw a card for each`)));
    this.curBoxings -= k;
    this.draw(k);
  }

  revealFunding() {
    const opp = this.opponent();
    const n = opp.deck.hand.filter((c) => c instanceof Funding).length;
    this.noticeIn("notice", `Pinpoint: ${opp.name} has ${n} Funding card${n === 1 ? "" : "s"} in hand.`);
  }

  useOppCard() {
    const hand = this.opponent().deck.hand;
    if (hand.length === 0) return;
    // Deterministic "random" pick: prompt replays re-run this action from a
    // snapshot, so it must not consume RNG state the snapshot doesn't restore.
    let h = this.game.turncount * 31 + hand.length * 7;
    for (const c of hand) h = (h * 33 + c.id) % 1000003;
    const card = hand[h % hand.length];
    this.noticeIn("notice", `Pinpoint revealed ${card.name}.`, [card]);
    this.useTopAbility(card);
  }

  atiumDuel() {
    const revealed = this.game.market.cards.splice(0, 3);
    this.woa.duelCardIds = revealed.map((c) => c.id);
    this.game.market.discard.push(...revealed);
    for (const c of revealed) {
      if (c.name === "Atium Duel") continue; // no recursive duels
      this._applySeekChoice(c, "Atium Duel");
    }
  }

  atiumDuelAgain() {
    for (const id of this.woa.duelCardIds) {
      const c = this.game.market.discard.find((x) => x.id === id);
      if (c && c.name !== "Atium Duel") this._applySeekChoice(c, "Atium Duel");
    }
  }

  useAnyAlly() {
    const allies = this.game.players.flatMap((p) => p.allies).filter((a) => a.def.ability1Effect);
    const i = this.pickCardIn("use_any_ally", allies, "Incite Anarchy: use the top ability of an Ally in play", false);
    if (i < 0 || i >= allies.length) return;
    this._markAllyUsed(allies[i]);
    this.useTopAbility(allies[i]);
  }

  marketAlly() {
    const allies = this.game.market.hand.filter((c): c is Ally => c instanceof Ally && !!c.def.ability1Effect);
    const i = this.pickCardIn("market_ally", allies, "Incite Anarchy: activate an Ally in the Market, then eliminate it", false);
    if (i < 0 || i >= allies.length) return;
    const ally = allies[i];
    this.useTopAbility(ally);
    this.game.market.discard.push(ally);
    this.game.market.buy(ally);
  }

  elimTopCost(maxCost: number) {
    const choices = this.game.market.discard.filter((c) =>
      c.cost <= maxCost && c.name !== "Confrontation" &&
      (c instanceof Action || c instanceof Item || (c instanceof Ally && !!c.def.ability1Effect)));
    const i = this.pickCardIn("elim_top_cost", choices, `Use the top ability of an eliminated card costing ${maxCost} or less`, true);
    if (i >= 0 && i < choices.length) this.useTopAbility(choices[i]);
  }

  searchElim() {
    const cards = this.deck.cards;
    if (cards.length === 0) return;
    const i = this.pickCardIn("search_elim", [...cards], "Covert Soothe: choose a card in your deck to eliminate", true);
    if (i >= 0 && i < cards.length) {
      const [card] = cards.splice(i, 1);
      this._eliminateOwn(card);
    }
    shuffle(this.deck.cards, this.deck.rng);
  }

  flareAll() {
    const metals = this.unusedMetals();
    const m = this.metalPickIn("flare_all", metals, "Scheme: flare a metal — every other player flares it too", false);
    if (m < 0) return;
    this.flareToken(m);
    for (const p of this.game.players) if (p !== this) this.forceFlare(p, m);
  }

  forceFlareOrDiscard() {
    for (const p of this.game.players) {
      if (p === this) continue;
      const m = p.flareOrDiscardIn(p.unusedMetals(), `${this.name}: flare a metal of your choice, or discard a card`);
      if (m >= 0 && this.forceFlare(p, m)) continue;
      this.forceDiscard(p);
    }
  }

  forceCopperOrDiscard() {
    for (const p of this.game.players) {
      if (p === this) continue;
      const m = p.flareOrDiscardIn(p.metalTokens[3] === 0 ? [3] : [], `${this.name}: flare Copper, or discard a card`);
      if (m === 3 && this.forceFlare(p, 3)) continue;
      this.forceDiscard(p);
    }
  }

  savantMarket() {
    for (const c of [...this.game.market.hand]) {
      if (c instanceof Action) this.resolveSavant(c);
    }
  }

  /** Resolve a card's Savant (burn) effect, twice under Research. */
  resolveSavant(card: Action) {
    const b = card.burnEffect;
    if (!b) return;
    this.resolve(b[0], b[1]);
    if (this.woa.savantDouble) this.resolve(b[0], b[1]);
  }

  stealBx(n: number) {
    for (const p of this.game.players) {
      if (p === this) continue;
      const k = Math.min(n, p.curBoxings);
      p.curBoxings -= k;
      this.curBoxings += k;
    }
  }

  refreshForce() {
    const spent = this.refreshableMetals();
    if (spent.length === 0) return;
    let m = spent.length === 1 ? spent[0] : this.refreshIn();
    if (!spent.includes(m)) m = spent[0];
    this.metalTokens[m] = this.metalTokens[m] === 4 ? 3 : 0;
    for (const p of this.game.players) if (p !== this) this.forceFlare(p, m);
  }

  exchangeTop() {
    const choices = this.discardableHand();
    const i = this.pickCardIn("exchange_top", choices, "Researcher: put a card from your hand on top of your deck and take the top card", true);
    if (i < 0 || i >= choices.length) return;
    const card = choices[i];
    if (card instanceof Funding) this.curMoney -= 1;
    this.deck.hand.splice(this.deck.hand.indexOf(card), 1);
    this.draw(1);
    this.deck.cards.unshift(card);
  }

  exchangeElim() {
    const trash = this.game.market.discard;
    const choices = this.discardableHand().filter((h) => trash.some((t) => t.cost === h.cost));
    const i = this.pickCardIn("exchange_elim_give", choices, "Tracker: choose a card from your hand to exchange", true);
    if (i < 0 || i >= choices.length) return;
    const give = choices[i];
    const takes = trash.filter((t) => t.cost === give.cost);
    const j = this.pickCardIn("exchange_elim_take", takes, `Tracker: take an eliminated card costing ${give.cost}`, false);
    if (j < 0 || j >= takes.length) return;
    const take = takes[j];
    if (give instanceof Funding) this.curMoney -= 1;
    this.deck.hand.splice(this.deck.hand.indexOf(give), 1);
    this._eliminateOwn(give);
    trash.splice(trash.indexOf(take), 1);
    if (take instanceof Ally) this._putAllyInPlay(take);
    else {
      this.deck.hand.push(take);
      if (take instanceof Funding) take.play(this);
    }
  }

  searchAlly() {
    const pool = [...this.deck.discard, ...this.deck.cards].filter((c): c is Ally => c instanceof Ally);
    const i = this.pickCardIn("search_ally", pool, "Senator: put an Ally from your discard pile or deck into play", true);
    if (i >= 0 && i < pool.length) {
      const ally = pool[i];
      for (const zone of [this.deck.discard, this.deck.cards]) {
        const k = zone.indexOf(ally);
        if (k !== -1) zone.splice(k, 1);
      }
      this._putAllyInPlay(ally);
    }
    shuffle(this.deck.cards, this.deck.rng);
  }

  elimToMarketTop() {
    const trash = this.game.market.discard;
    const i = this.pickCardIn("elim_to_market_top", [...trash], "Revolutionary: put an eliminated card on top of the Market deck", true);
    if (i < 0 || i >= trash.length) return;
    const [card] = trash.splice(i, 1);
    this.game.market.cards.unshift(card);
  }

  peekDeck() {
    this.noticeIn("peek_deck", "Gold: your deck, top to bottom", [...this.deck.cards]);
  }

  electrum() {
    // Decide everything on a copy first. Prompts roll the session back to a
    // snapshot that rebuilds zones from card ids, so cards must never sit
    // outside a zone while a prompt can still fire.
    const n = Math.min(5, this.deck.cards.length);
    const top = this.deck.cards.slice(0, n);
    const discards: Card[] = [];
    for (;;) {
      const i = this.pickCardIn("electrum_discard", top, "Electrum: discard any of your top cards", true);
      if (i < 0 || i >= top.length) break;
      discards.push(...top.splice(i, 1));
    }
    // Put the rest back in any order: pick the new top card first.
    const ordered: Card[] = [];
    while (top.length > 1) {
      const i = this.pickCardIn("electrum_order", top, "Electrum: choose the next card from the top of your deck", false);
      ordered.push(...top.splice(i >= 0 && i < top.length ? i : 0, 1));
    }
    ordered.push(...top);
    this.deck.cards.splice(0, n, ...ordered);
    this.deck.discard.push(...discards);
  }

  aluminum() {
    for (;;) {
      const metals = this.unusedMetals();
      const m = this.metalPickIn("aluminum", metals, "Aluminum: flare a metal to eliminate up to 2 cards (Skip when done)", true);
      if (m < 0 || !metals.includes(m)) return;
      this.flareToken(m);
      this.eliminate(2);
    }
  }

  /** Buy + Eliminate: use the eliminated card's top ability. Items resolve
   *  their effect; self-referencing parts (Duralumin's top-deck, Supply
   *  Cache / Atium Bead self-elimination) do nothing — it's already gone. */
  useBoughtEliminated(card: Card) {
    // Buy + Eliminate: the card stays eliminated whatever its effect says.
    if (card instanceof Item) this.useItem(card, false);
    else (card as Action).ability1(this);
  }

  /** Zone of the Item whose effect is resolving (null when none). */
  private _itemZone: "hand" | "market" | "trash" | "elsewhere" | null = null;

  /** Play an Item card from hand. */
  playItem(card: Item) {
    if (this.deck.hand.includes(card)) this.useItem(card);
  }

  /** Resolve an Item's effect, then move it according to "this card" parts
   *  of the effect (Duralumin top-deck, Atium Bead / Supply Cache
   *  self-eliminate), from wherever it was used:
   *    hand   → discard (default) / top of deck / eliminated
   *    market (Seek) → stays, or top of your deck / eliminated (market refills)
   *    eliminated pile (Confrontation, Targeted Silence, Atium Duel) → stays, or
   *      top of your deck; Buy + Eliminate (canLeaveTrash = false) always stays
   *  The card stays in its zone until the effect finishes: a prompt mid-
   *  effect rolls back to a snapshot that only restores cards in a zone. */
  useItem(card: Item, canLeaveTrash = true) {
    const market = this.game.market;
    const zone = this.deck.hand.includes(card) ? "hand"
      : market.hand.includes(card) ? "market"
      : market.discard.includes(card) ? "trash"
      : "elsewhere";
    // In hand it's the active card, so discard / eliminate choices skip it.
    if (zone === "hand") this._active_card = card;
    this.woa.itemDest = zone === "hand" ? "discard" : "stay";
    this._itemZone = zone;
    try {
      const [effect, amount] = card.effect;
      this.resolve(effect, amount);
    } finally {
      this._itemZone = null;
    }
    const dest = this.woa.itemDest as WoaTurnState["itemDest"];
    this.woa.itemDest = "discard";

    if (zone === "hand") {
      this._active_card = null;
      const idx = this.deck.hand.indexOf(card);
      // A bot's eliminate heuristic may have already taken the card itself.
      if (idx === -1) return;
      this.deck.hand.splice(idx, 1);
      if (dest === "top") this.deck.cards.unshift(card);
      else if (dest === "elim") this._eliminateOwn(card);
      else this.deck.discard.push(card);
    } else if (zone === "market" && market.hand.includes(card)) {
      if (dest === "top") {
        market.buy(card); // removes it and refills the market
        this.deck.cards.unshift(card);
      } else if (dest === "elim") {
        market.discard.push(card);
        market.buy(card);
      }
    } else if (zone === "trash" && canLeaveTrash && market.discard.includes(card)) {
      if (dest === "top") {
        market.discard.splice(market.discard.indexOf(card), 1);
        this.deck.cards.unshift(card);
      }
    }
  }

  /** King (ongoing): opponents who aren't burning Zinc or Copper can't use
   *  ally abilities on their turn. */
  allyAbilitiesBlocked(): boolean {
    if (this.metalBurned[4] > 0 || this.metalBurned[3] > 0) return false;
    return this.game.players.some((p) => p !== this && p.hasAlly("King"));
  }

  /** Bodyguard (ongoing): buying a 2nd boxing in a turn grants one extra. */
  private _countBoxingsBought(n: number) {
    if (n <= 0) return;
    this.woa.boxingsBought += n;
    if (this.woa.boxingsBought >= 2 && !this.woa.bodyguardPaid && this.hasAlly("Bodyguard")) {
      this.woa.bodyguardPaid = true;
      this._markOngoingUsed("Bodyguard");
      this.curBoxings += 1;
    }
  }

  // ── Metal token helpers ──

  resetToken(val: number): number {
    if (val === 1 || val === 3) return 0;
    if (val === 4) return 2;
    return val;
  }

  // ── End of turn ──
  // Shared by Player.performAction("end_actions") (bots / self-play) and the
  // session's human flow, which runs the two halves at different times
  // (cleanup waits until after the damage phase). Keep end-of-turn rules here.

  /** Close the actions phase: leftover money → boxings, clear pools, metal
   *  tokens and once-per-turn abilities. Returns the boxings gained. */
  endActions(): number {
    const boxings = Math.floor(this.curMoney / 2);
    this._countBoxingsBought(boxings);
    this.curBoxings += boxings;
    this.curMoney = 0;  // pMoney is applied at the start of the next turn instead
    this.curMission = 0;
    this.metalTokens = this.metalTokens.map((v) => this.resetToken(v));
    this.metalTokens[8] = 0;
    this.metalAvailable = new Array(9).fill(0);
    this.metalBurned = new Array(9).fill(0);
    this.charAbility1 = true;
    this.charAbility2 = true;
    this.charAbility3 = true;
    return boxings;
  }

  /** Discard and redraw, reset allies and per-turn expansion state. */
  endTurnCleanup(game: Game) {
    this.deck.cleanUp(this, game.market);
    for (const ally of this.allies) ally.reset();
    this.woa = freshWoaTurn();
    this.woa.alliesAtLastTurnEnd = this.allies.map((a) => a.id);
  }

  // ── Action generation ──

  availableActions(game: Game): GameActionInternal[] {
    const actions: GameActionInternal[] = [];
    let idx = 0;
    const isBurnSlotAvailable = () => this.burnSlotsUsed() < this.burns;

    actions.push({ type: "end_actions", index: idx++ });

    if (this.curMoney >= 2) {
      actions.push({ type: "buy_boxing", index: idx++ });
    }
    if (this.curBoxings > 0) {
      actions.push({ type: "use_boxing", index: idx++ });
    }

    // Mission advances
    if (this.curMission > 0) {
      for (const mission of game.missions) {
        if (mission.playerRanks[this.turnOrder] < 12) {
          actions.push({ type: "advance_mission", index: idx++, mission });
        }
      }
    }

    // Card actions (burn, refresh, use metal)
    for (const card of this.deck.hand) {
      if (card instanceof Item) {
        actions.push({ type: "play_item", index: idx++, card });
        continue;
      }
      if (!(card instanceof Action)) continue;
      const actionCard = card;
      if (!actionCard.burned) {
        if (actionCard.metalUsed === 0) {
          if (actionCard.metal === 8) {
            // Atium cards can be burned as any metal
            for (let m = 0; m < 9; m++) {
              actions.push({ type: "burn_card", index: idx++, card: actionCard, metalIndex: m });
            }
          } else {
            const base = Math.floor(actionCard.metal / 2) * 2;
            actions.push({ type: "burn_card", index: idx++, card: actionCard, metalIndex: base });
            actions.push({ type: "burn_card", index: idx++, card: actionCard, metalIndex: base + 1 });
          }
          // Refresh options
          if (actionCard.metal === 8) {
            for (let i = 0; i < this.metalTokens.length; i++) {
              if (this.metalTokens[i] === 2 || this.metalTokens[i] === 4) {
                actions.push({ type: "refresh_metal", index: idx++, card: actionCard, metalIndex: i });
              }
            }
          } else {
            const base = Math.floor(actionCard.metal / 2) * 2;
            if (this.metalTokens[base] === 2 || this.metalTokens[base] === 4) {
              actions.push({ type: "refresh_metal", index: idx++, card: actionCard, metalIndex: base });
            }
            if (this.metalTokens[base + 1] === 2 || this.metalTokens[base + 1] === 4) {
              actions.push({ type: "refresh_metal", index: idx++, card: actionCard, metalIndex: base + 1 });
            }
          }
        }
        if (actionCard.metalUsed < actionCard.capacity && this.metalAvailable[actionCard.nextMetal]) {
          actions.push({ type: "use_metal", index: idx++, card: actionCard });
        }
      }
    }

    // Burn/flare metal tokens
    for (let metal = 0; metal < this.metalTokens.length - 1; metal++) {
      if (this.metalTokens[metal] === 0) {
        if (isBurnSlotAvailable()) {
          actions.push({ type: "burn_metal", index: idx++, metalIndex: metal });
          // Duralumin (WoA): flares count as two copies this turn and may be
          // made while burn slots remain (Henry's ruling, 2026-12-09).
          if (this.woa.duralumin) actions.push({ type: "flare_metal", index: idx++, metalIndex: metal });
        } else {
          actions.push({ type: "flare_metal", index: idx++, metalIndex: metal });
        }
      }
    }
    // Atium token burn
    if (this.atium > 0 && isBurnSlotAvailable()) {
      actions.push({ type: "burn_metal", index: idx++, metalIndex: 8 });
    }

    // Buy from market
    for (const card of game.market.hand) {
      if (card.cost <= this.curMoney) {
        actions.push({ type: "buy", index: idx++, card });
        if (this.training >= 8 && this.charAbility2 &&
            (card instanceof Action || card instanceof Item || (card instanceof Ally && card.def.ability1Effect))) {
          actions.push({ type: "buy_eliminate", index: idx++, card });
        }
      }
    }

    // Well of Ascension mission perks (once per turn).
    if (!this.woa.fadrexUsed && this.curBoxings >= 2 && this.hasMissionPerk("Fadrex City")) {
      actions.push({ type: "mission_fadrex", index: idx++ });
    }
    if (!this.woa.wellUsed && this.hasMissionPerk("The Well") && this.discardOptions().length > 0) {
      actions.push({ type: "mission_well", index: idx++ });
    }

    // Ally abilities (none while an opponent's King locks them out)
    for (const ally of (this.allyAbilitiesBlocked() ? [] : this.allies)) {
      if (ally.available1 && this.metalBurned[ally.metal] > 0) {
        actions.push({ type: "ally_ability_1", index: idx++, card: ally });
      }
      if (ally.available2 && this.metalBurned[ally.metal] > 1) {
        actions.push({ type: "ally_ability_2", index: idx++, card: ally });
      }
    }

    // Character abilities
    if (this.charAbility1 && this.training >= 5 && this.metalBurned[parseInt(this.ability1metal)] > 0) {
      actions.push({ type: "char_ability_1", index: idx++ });
    }
    if (this.charAbility3 && this.training >= 13 && this.metalBurned[8] > 0) {
      actions.push({ type: "char_ability_3", index: idx++ });
    }

    // Atium as any metal
    if (this.atium > 0 && isBurnSlotAvailable()) {
      for (let i = 0; i < 9; i++) {
        actions.push({ type: "use_atium", index: idx++, metalIndex: i });
      }
    }

    // Buy with boxings
    for (const card of game.market.hand) {
      if (card.cost > this.curMoney && card.cost <= this.curMoney + this.curBoxings) {
        const boxingsCost = card.cost - this.curMoney;
        actions.push({ type: "buy_with_boxings", index: idx++, card, boxingsCost });
        if (this.training >= 8 && this.charAbility2 &&
            (card instanceof Action || card instanceof Item || (card instanceof Ally && card.def.ability1Effect))) {
          actions.push({ type: "buy_elim_boxings", index: idx++, card, boxingsCost });
        }
      }
    }

    return actions;
  }

  // ── Action execution ──

  performAction(action: GameActionInternal, game: Game) {
    // Track active card for self-elimination prevention
    if (action.type === "burn_card" || action.type === "use_metal") {
      this._active_card = "card" in action ? action.card : null;
    } else {
      this._active_card = null;
    }

    switch (action.type) {
      case "end_actions": {
        this.endActions();
        this.endTurnCleanup(game);
        break;
      }
      case "advance_mission": {
        const sense = game.senseCheck(this);
        if (sense > 0) {
          this.curMission -= sense;
        } else {
          this.curMission -= 1;
          action.mission.progress(this.turnOrder, 1);
        }
        break;
      }
      case "burn_card": {
        action.card.burn(this);
        // Research: Savant effects resolve a second time.
        const savant = action.card.burnEffect;
        if (savant && this.woa.savantDouble) this.resolve(savant[0], savant[1]);
        this.metalAvailable[action.metalIndex] += 1;
        this.metalBurned[action.metalIndex] += 1;
        if (action.card.metal === 8 && action.metalIndex !== 8) {
          this.metalBurned[8] += 1;
        }
        break;
      }
      case "refresh_metal": {
        const idx = this.deck.hand.indexOf(action.card);
        if (idx !== -1) this.deck.hand.splice(idx, 1);
        this.deck.discard.push(action.card);
        if (this.metalTokens[action.metalIndex] === 4) {
          this.metalTokens[action.metalIndex] = 3;
        } else {
          this.metalTokens[action.metalIndex] = 0;
        }
        break;
      }
      case "use_metal": {
        const card = action.card as Action;
        const metal = card.nextMetal;
        if (this.metalAvailable[metal] > 0) {
          this.metalAvailable[metal] -= 1;
          card.addMetal(this);
        } else if (this.metalAvailable[8]) {
          this.metalAvailable[8] -= 1;
          this.metalBurned[metal] += 1;
          card.addMetal(this);
        }
        break;
      }
      case "burn_metal": {
        const mi = action.metalIndex;
        if (mi === 8) {
          this.metalTokens[8] += 1;
          this.atium -= 1;
        } else {
          this.metalTokens[mi] = 1; // burned
        }
        this.metalAvailable[mi] += 1;
        this.metalBurned[mi] += 1;
        break;
      }
      case "flare_metal": {
        this.flareToken(action.metalIndex);
        break;
      }
      case "buy": {
        this.curMoney -= action.card.cost;
        this.acquire(action.card);
        game.market.buy(action.card);
        break;
      }
      case "buy_eliminate": {
        this.curMoney -= action.card.cost;
        this.charAbility2 = false;
        game.market.discard.push(action.card);
        game.market.buy(action.card);
        this.woa.eliminated += 1; // counts toward Lead's "per card eliminated this turn"
        this.useBoughtEliminated(action.card);
        break;
      }
      case "ally_ability_1": {
        this._markAllyUsed(action.card as Ally);
        (action.card as Ally).ability1(this);
        break;
      }
      case "ally_ability_2": {
        this._markAllyUsed(action.card as Ally);
        (action.card as Ally).ability2(this);
        break;
      }
      case "char_ability_1": {
        this.resolve(this.ability1effect, this.ability1amount);
        this.charAbility1 = false;
        break;
      }
      case "char_ability_3": {
        this.resolve(this.ability3effect, this.ability3amount);
        this.charAbility3 = false;
        break;
      }
      case "use_atium": {
        const mi = action.metalIndex;
        this.metalAvailable[mi] += 1;
        this.metalBurned[mi] += 1;
        if (mi !== 8) this.metalBurned[8] += 1;
        this.atium -= 1;
        this.metalTokens[8] += 1;
        break;
      }
      case "buy_with_boxings": {
        this.curMoney = 0;
        this.curBoxings -= action.boxingsCost;
        this.acquire(action.card);
        game.market.buy(action.card);
        break;
      }
      case "buy_elim_boxings": {
        this.curMoney = 0;
        this.curBoxings -= action.boxingsCost;
        this.charAbility2 = false;
        game.market.discard.push(action.card);
        game.market.buy(action.card);
        this.woa.eliminated += 1; // counts toward Lead's "per card eliminated this turn"
        this.useBoughtEliminated(action.card);
        break;
      }
      case "buy_boxing": {
        this.curMoney -= 2;
        this.curBoxings += 1;
        this._countBoxingsBought(1);
        break;
      }
      case "use_boxing": {
        this.curBoxings -= 1;
        this.curMoney += 1;
        break;
      }
      case "play_item": {
        this.playItem(action.card as Item);
        break;
      }
      case "mission_fadrex": { // Fadrex City: pay 2 boxings, train 1
        this.woa.fadrexUsed = true;
        this.curBoxings -= 2;
        this.train(1);
        break;
      }
      case "mission_well": { // The Well: discard a card to draw a card
        this.woa.wellUsed = true;
        this.discardDraw(1);
        break;
      }
    }

    // Lookahead simulations call performAction directly (not via
    // Player.takeActions's loop), so they bypass the inline kill drain
    // there. Drain inline in sim mode so the simulator sees post-kill
    // state when it scores the candidate. Real play leaves the queue for
    // the session's pause-aware drain.
    if ((this as Player & { _simulating?: boolean })._simulating) {
      game.drainPendingKills();
    }
  }

  // ── Clone ──

  /** Deep-clone this player for lookahead simulation. Caller must pass the
   *  cloned game, the cloned deck, and a cardMap populated by prior clones
   *  (market + other players' decks) so ally references resolve correctly. */
  clone(newGame: Game, newDeck: PlayerDeck, cardMap: Map<number, Card>): Player {
    const p = new (this.constructor as new (
      deck: PlayerDeck, game: Game, turnOrder: number, name?: string, character?: string
    ) => Player)(newDeck, newGame, this.turnOrder, this.name, this.character);
    copyPlayerState(p, this, cardMap);
    return p;
  }

  // ── Serialization ──

  serializeAction(action: GameActionInternal, _game: Game): SerializedGameAction {
    const code = ACTION_TYPE_TO_CODE[action.type];

    switch (action.type) {
      case "end_actions":
        return { type: action.type, code, index: action.index, description: "End actions (move to damage phase)" };
      case "advance_mission":
        return { type: action.type, code, index: action.index, description: `Advance mission ${action.mission.name}`, missionName: action.mission.name };
      case "burn_card":
        return { type: action.type, code, index: action.index, description: `Burn ${action.card.name} for ${METAL_NAMES[action.metalIndex]}`, cardId: action.card.id, metalIndex: action.metalIndex };
      case "refresh_metal":
        return { type: action.type, code, index: action.index, description: `Use ${action.card.name} to refresh ${METAL_NAMES[action.metalIndex]}`, cardId: action.card.id, metalIndex: action.metalIndex };
      case "use_metal":
        // serializeAction is called by the bot wrapper BEFORE the action is
        // performed, so metalUsed reflects the pre-action count. The ability
        // about to fire is metalUsed + 1.
        return { type: action.type, code, index: action.index, description: `Used ability ${(action.card as Action).metalUsed + 1} of ${action.card.name}`, cardId: action.card.id };
      case "burn_metal":
        return { type: action.type, code, index: action.index, description: `Burn ${METAL_NAMES[action.metalIndex]}`, metalIndex: action.metalIndex };
      case "flare_metal":
        return { type: action.type, code, index: action.index, description: `Flare ${METAL_NAMES[action.metalIndex]}`, metalIndex: action.metalIndex };
      case "buy":
        return { type: action.type, code, index: action.index, description: `Buy ${action.card.name}`, cardId: action.card.id };
      case "buy_eliminate":
        return { type: action.type, code, index: action.index, description: `Buy ${action.card.name} and eliminate (use first ability)`, cardId: action.card.id };
      case "ally_ability_1":
        return { type: action.type, code, index: action.index, description: `Use first ability of ally ${action.card.name}`, cardId: action.card.id };
      case "ally_ability_2":
        return { type: action.type, code, index: action.index, description: `Use second ability of ally ${action.card.name}`, cardId: action.card.id };
      case "char_ability_1":
        return { type: action.type, code, index: action.index, description: "Use first character ability" };
      case "char_ability_3":
        return { type: action.type, code, index: action.index, description: "Use third character ability" };
      case "use_atium":
        return { type: action.type, code, index: action.index, description: `Use atium token for ${METAL_NAMES[action.metalIndex]}`, metalIndex: action.metalIndex };
      case "buy_with_boxings":
        return { type: action.type, code, index: action.index, description: `Buy ${action.card.name} using all money and ${action.boxingsCost} boxings`, cardId: action.card.id, boxingsCost: action.boxingsCost };
      case "buy_elim_boxings":
        return { type: action.type, code, index: action.index, description: `Buy ${action.card.name} using all money and ${action.boxingsCost} boxings and eliminate`, cardId: action.card.id, boxingsCost: action.boxingsCost };
      case "buy_boxing":
        return { type: action.type, code, index: action.index, description: "Buy a boxing (2 money → 1 boxing)" };
      case "use_boxing":
        return { type: action.type, code, index: action.index, description: "Use a boxing (1 boxing → 1 money)" };
      case "play_item":
        return { type: action.type, code, index: action.index, description: `Play ${action.card.name}`, cardId: action.card.id };
      case "mission_fadrex":
        return { type: action.type, code, index: action.index, description: "Fadrex City: pay 2 boxings to train" };
      case "mission_well":
        return { type: action.type, code, index: action.index, description: "The Well: discard a card, draw a card" };
    }
  }

  serializeActions(game: Game): [SerializedGameAction[], GameActionInternal[]] {
    const actions = this.availableActions(game);
    const serialized = actions.map((a, i) => {
      a.index = i;
      const s = this.serializeAction(a, game);
      s.code = ACTION_TYPE_TO_CODE[s.type];
      return s;
    });
    return [serialized, actions];
  }

  // ── State serialization ──

  toJSON(revealHand = true, revealDeck = false) {
    return {
      name: this.name,
      character: this.character,
      turnOrder: this.turnOrder,
      alive: this.alive,
      health: this.curHealth,
      damage: this.curDamage,
      money: this.curMoney,
      mission: this.curMission,
      boxings: this.curBoxings,
      hand: revealHand ? this.deck.hand.map((c) => c.toJSON()) : [],
      handSize: this.deck.hand.length,
      deckSize: this.deck.cards.length,
      discardSize: this.deck.discard.length,
      discard: revealHand ? this.deck.discard.map((c) => c.toJSON()) : [],
      deck: revealDeck ? this.deck.cards.map((c) => c.toJSON()) : [],
      allies: this.allies.map((a) => a.toJSON()),
      metalTokens: [...this.metalTokens],
      metalAvailable: [...this.metalAvailable],
      metalBurned: [...this.metalBurned],
      metalNames: [...METAL_NAMES],
      burns: this.burns,
      atium: this.atium,
      training: this.training,
      maxHandSize: this.handSize,
      pDamage: this.pDamage,
      pMoney: this.pMoney,
      charAbility1: this.charAbility1,
      charAbility2: this.charAbility2,
      charAbility3: this.charAbility3,
      ability1metal: this.ability1metal,
      ability1effect: this.ability1effect,
      ability1amount: this.ability1amount,
      // Well of Ascension mission perks held (rank 12) and this turn's use.
      missionPerks: [
        ...(this.hasMissionPerk("Fadrex City") ? [{ mission: "Fadrex City", used: this.woa.fadrexUsed }] : []),
        ...(this.hasMissionPerk("The Well") ? [{ mission: "The Well", used: this.woa.wellUsed }] : []),
        ...(this.hasMissionPerk("Urteau") ? [{ mission: "Urteau", used: this.urteauUsedThisTurn() }] : []),
      ],
      // Researcher / Tracker ongoing: the owner may look at these at any time.
      ...(revealHand && this.hasAlly("Researcher") && this.deck.cards[0]
        ? { peekDeckTop: this.deck.cards[0].toJSON() } : {}),
      ...(revealHand && this.hasAlly("Tracker") && this.game.market.cards[0]
        ? { peekMarketTop: this.game.market.cards[0].toJSON() } : {}),
    };
  }
}
