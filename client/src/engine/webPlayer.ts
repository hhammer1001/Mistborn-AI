/**
 * WebPlayer: A Player subclass for web-based play.
 *
 * The session manager drives the turn loop instead of playTurn(), so selectAction
 * is never called. The *In methods either use saved prompt responses or throw
 * PromptNeeded to request user input from the frontend.
 */

import { Player } from "./player";
import { Card, Action, Ally } from "./card";
import type { Seekable } from "./card";
import { PromptNeeded } from "./prompt";
import type { PromptOption } from "./prompt";
import type { PlayerDeck } from "./deck";
import type { Game } from "./game";
import type { GameActionInternal } from "./types";

/** pickCardIn kinds that repeat until Skip with no draw/reveal in between,
 *  so the UI can collect every pick in one toggle list. */
const MULTI_PICK_KINDS = new Set(["traverse_discard", "electrum_discard"]);

/** pickCardIn kinds whose options are shown most expensive first. */
const SORT_BY_COST_KINDS = new Set(["homeland"]);

export class WebPlayer extends Player {
  _promptQueues: Record<string, (number | boolean)[]> = {};
  /** Null until the defender has been prompted for the current advance_mission.
   *  Set by resolveSense before the advance is re-executed, then reset to null
   *  so the next advance in the same turn prompts again.
   *  -1 = decided not to use; positive = id of the sense card to consume. */
  _sense_flag: number | null = null;

  constructor(deck: PlayerDeck, game: Game, turnOrder: number, name = "Player", character = "Kelsier") {
    super(deck, game, turnOrder, name, character);
  }

  setPromptResponse(promptType: string, value: number | boolean) {
    if (this._promptQueues[promptType]) {
      this._promptQueues[promptType].push(value);
    } else {
      this._promptQueues[promptType] = [value];
    }
  }

  clearPromptResponses() {
    this._promptQueues = {};
  }

  /** Answers replay in the order they were given, so one action can ask the
   *  same prompt type more than once (e.g. Atium Duel revealing two "choose"
   *  cards). A single last-value slot made the second ask loop forever. */
  private _getResponse(promptType: string): number | boolean | undefined {
    return this._getQueueResponse(promptType);
  }

  private _getQueueResponse(promptType: string): number | boolean | undefined {
    const q = this._promptQueues[promptType];
    if (q && q.length > 0) return q.shift();
    return undefined;
  }

  override selectAction(_actions: GameActionInternal[], _game: Game): GameActionInternal {
    throw new Error("WebPlayer.selectAction should not be called directly");
  }

  override assignDamageIn(targets: Ally[]): number {
    if (targets.length === 0) return -1;
    return targets.reduce((best, ally, i) =>
      ally.health > targets[best].health ? i : best, 0);
  }

  override senseCheckIn(card: Action): boolean {
    return this._sense_flag !== null && this._sense_flag === card.id;
  }

  override killEnemyAllyIn(allies: Ally[]): number {
    if (allies.length === 0) return -1;
    const resp = this._getResponse("kill_ally");
    if (resp !== undefined) return Number(resp);

    const options: PromptOption[] = allies.map((a, i) => ({
      index: i, name: a.name, cardId: a.id, source: "opponent-allies",
    }));
    throw new PromptNeeded("kill_ally", options, "Choose an opponent's Ally to destroy");
  }

  override cloudAlly(_card: Card, _ally: Ally): boolean {
    return false;
  }

  override eliminateIn(remaining = 1): number {
    const resp = this._getQueueResponse("eliminate");
    if (resp !== undefined) return Number(resp);

    const h = this.deck.hand.length;
    const d = this.deck.discard.length;
    if (h + d + this.allies.length === 0) return -1;

    const options: PromptOption[] = [];
    for (let i = 0; i < this.deck.hand.length; i++) {
      const c = this.deck.hand[i];
      if (this._active_card && c.id === this._active_card.id) continue;
      options.push({ index: i, name: c.name, source: "hand", cardId: c.id });
    }
    for (let i = 0; i < this.deck.discard.length; i++) {
      const c = this.deck.discard[i];
      options.push({ index: i + h, name: c.name, source: "discard", cardId: c.id });
    }
    for (let i = 0; i < this.allies.length; i++) {
      const a = this.allies[i];
      options.push({ index: i + h + d, name: a.name, source: "in play", cardId: a.id, card: a.toJSON() });
    }
    if (options.length === 0) return -1;
    options.push({ index: -1, name: "Skip", source: "skip" });
    const max = Math.min(remaining, options.length - 1);
    throw new PromptNeeded("eliminate", options,
      max > 1 ? `Choose up to ${max} cards to eliminate` : "Choose a card to eliminate").asMulti(max);
  }

  override pullIn(): number {
    const resp = this._getQueueResponse("pull");
    if (resp !== undefined) return Number(resp);

    if (this.deck.discard.length === 0) return -1;
    const options: PromptOption[] = this.deck.discard.map((c, i) => ({
      index: i, name: c.name, source: "discard", cardId: c.id,
    }));
    options.push({ index: -1, name: "Skip", source: "skip" });
    throw new PromptNeeded("pull", options, "Choose a card to pull to top of deck");
  }

  override discardIn(choices: Card[], remaining = 1): number {
    if (choices.length === 0) return -1;
    const resp = this._getQueueResponse("discard");
    if (resp !== undefined) return Number(resp);

    const options: PromptOption[] = choices.map((c, i) => ({
      index: i, name: c.name, cardId: c.id, card: c.toJSON(),
      source: c instanceof Ally && this.allies.includes(c) ? "in play" : "hand",
    }));
    options.push({ index: -1, name: "Skip", source: "skip" });
    const max = Math.min(remaining, choices.length);
    throw new PromptNeeded("discard", options,
      max > 1 ? `Choose up to ${max} cards to discard, then draw that many` : "Choose a card to discard, then draw")
      .asMulti(max);
  }

  override subdueIn(choices: Card[]): number {
    if (choices.length === 0) return -1;
    const resp = this._getResponse("subdue");
    if (resp !== undefined) return Number(resp);

    // Snapshot card data on each option so the modal can render it even
    // when state restore (after PromptNeeded throws inside a buy_eliminate
    // chain) has moved a fresh market refill back into market.cards — a
    // hidden zone the UI's findCard helper doesn't search.
    const options: PromptOption[] = choices.map((c, i) => ({
      index: i, name: c.name, cost: c.cost, cardId: c.id, source: "market", card: c.toJSON(),
    }));
    options.push({ index: -1, name: "Skip", source: "skip" });
    throw new PromptNeeded("subdue", options, "Choose a market card to gain (cost ≤ 5)");
  }

  override soarIn(choices: Card[]): number {
    if (choices.length === 0) return -1;
    const resp = this._getResponse("soar");
    if (resp !== undefined) return Number(resp);

    const options: PromptOption[] = choices.map((c, i) => ({
      index: i,
      name: c.name,
      cost: c.cost,
      cardId: c.id,
      source: "market-discard",
      card: c.toJSON(),
      highlightColor: c.cost <= this.curMoney ? "green" : "gold",
      boxingsCost: Math.max(0, c.cost - this.curMoney),
    }));
    options.push({ index: -1, name: "Skip", source: "skip" });
    throw new PromptNeeded("soar", options, "Choose an eliminated card to buy");
  }

  override confrontationIn(choices: Action[]): number {
    if (choices.length === 0) return -1;
    const resp = this._getResponse("confrontation");
    if (resp !== undefined) return Number(resp);

    const options: PromptOption[] = choices.map((c, i) => ({
      index: i, name: c.name, cardId: c.id, source: "market-discard",
    }));
    options.push({ index: -1, name: "Skip", source: "skip" });
    throw new PromptNeeded("confrontation", options, "Choose an action card to play its top ability");
  }

  override informantIn(card: Card): boolean {
    const resp = this._getResponse("informant");
    if (resp !== undefined) return Boolean(resp);
    throw new PromptNeeded("informant",
      [{ index: 1, name: `Eliminate ${card.name}` }, { index: 0, name: "Put it back" }],
      `Top of deck: ${card.name}`);
  }

  override keeperIn(choices: Card[]): number {
    const resp = this._getResponse("keeper");
    if (resp !== undefined) return Number(resp);

    const options: PromptOption[] = choices.map((c, i) => ({
      index: i, name: c.name, cardId: c.id, source: "hand",
    }));
    throw new PromptNeeded("keeper", options, "Choose a card to set aside (draw next turn)");
  }

  override chooseIn(options: string[]): number {
    const resp = this._getResponse("choose");
    if (resp !== undefined) return Number(resp);

    const readable: PromptOption[] = [];
    for (let i = 0; i < options.length; i += 2) {
      readable.push({ index: i / 2, effect: options[i], amount: options[i + 1] });
    }
    throw new PromptNeeded("choose", readable, "Choose an effect");
  }

  override refreshIn(step = 1, total = 1): number {
    const resp = this._getQueueResponse("refresh");
    if (resp !== undefined) return Number(resp);

    const flared = this.metalTokens
      .map((val, i) => ({ i, val }))
      .filter(({ val }) => val === 2 || val === 4);
    if (flared.length <= 1) return flared[0]?.i ?? 0;

    throw new PromptNeeded("refresh",
      flared.map(({ i }) => ({ index: i, metal: this.game.metalCodes[i] })),
      total > 1 ? `Choose a metal to refresh (${step} of ${total})` : "Choose a metal to refresh");
  }

  override pushIn(): number {
    const resp = this._getResponse("push");
    if (resp !== undefined) return Number(resp);

    const market = this.game.market.hand;
    if (market.length === 0) return -1;

    const options: PromptOption[] = market.map((c, i) => ({
      index: i, name: c.name, cost: c.cost, cardId: c.id, source: "market", card: c.toJSON(),
    }));
    options.push({ index: -1, name: "Skip", source: "skip" });
    throw new PromptNeeded("push", options, "Choose a market card to eliminate");
  }

  override riotIn(riotable: Ally[]): Ally {
    if (riotable.length <= 1) return riotable[0];
    const resp = this._getResponse("riot");
    if (resp !== undefined) return riotable[Number(resp)];

    const options: PromptOption[] = riotable.map((a, i) => ({
      index: i, name: a.name, cardId: a.id, source: "allies",
    }));
    throw new PromptNeeded("riot", options, "Choose an ally to activate");
  }

  override seekIn(twice: boolean, seeker: boolean, choices: Seekable[]): [number, number] {
    if (choices.length === 0) return [-1, -1];

    // First selection
    const resp1 = this._getQueueResponse("seek");
    if (resp1 === undefined) {
      const options: PromptOption[] = choices.map((c, i) => ({
        index: i, name: c.name, cost: c.cost, cardId: c.id, source: "market", card: c.toJSON(),
      }));
      options.push({ index: -1, name: "Skip", source: "skip" });
      const ctx = twice
        ? "Pierce: choose up to 2 actions to use their top abilities (in the order picked)"
        : seeker
        ? "Seek: Choose an action to use and mark as sought"
        : "Seek: Choose an action to use its top ability";
      throw new PromptNeeded("seek", options, ctx).asMulti(twice ? 2 : 1);
    }
    const choice1 = Number(resp1);

    if (!twice || choice1 === -1) return [choice1, -1];

    // Second selection
    const resp2 = this._getQueueResponse("seek");
    if (resp2 === undefined) {
      const options: PromptOption[] = choices
        .map((c, i) => ({ index: i, name: c.name, cost: c.cost, cardId: c.id, source: "market" as const, card: c.toJSON() }))
        .filter((o) => o.index !== choice1);
      options.push({ index: -1, name: "Skip", source: "skip" });
      throw new PromptNeeded("seek", options, "Choose a 2nd action to use (different from 1st)");
    }

    return [choice1, Number(resp2)];
  }

  override cloudP(_card: Action): boolean {
    return false; // Handled by cloud_defense phase after bot turn
  }

  // ── Well of Ascension prompts ──
  // Queue-based so an effect that asks the same question repeatedly within
  // one action (Traverse discards, Electrum ordering, Aluminum flares)
  // replays every earlier answer before asking the next one.

  override pickCardIn(kind: string, cards: Card[], context: string, optional: boolean): number {
    if (cards.length === 0) return -1;
    const resp = this._getQueueResponse(kind);
    if (resp !== undefined) return Number(resp);
    const options: PromptOption[] = cards.map((c, i) => ({
      index: i, name: c.name, cost: c.cost, cardId: c.id, source: "choice", card: c.toJSON(),
    }));
    // Display order only (each option keeps its index): most expensive first.
    if (SORT_BY_COST_KINDS.has(kind)) options.sort((a, b) => Number(b.cost ?? 0) - Number(a.cost ?? 0));
    if (optional) options.push({ index: -1, name: "Skip", source: "skip" });
    const e = new PromptNeeded(kind, options, context);
    // Repeat-until-Skip discards pick any number of the listed cards at once.
    if (optional && MULTI_PICK_KINDS.has(kind)) e.asMulti(cards.length);
    throw e;
  }

  override amountIn(kind: string, max: number, context: string): number {
    const resp = this._getQueueResponse(kind);
    if (resp !== undefined) return Number(resp);
    const options: PromptOption[] = [];
    for (let n = max; n >= 0; n--) options.push({ index: n, name: String(n) });
    throw new PromptNeeded(kind, options, context);
  }

  override metalPickIn(kind: string, metals: number[], context: string, optional: boolean): number {
    if (metals.length === 0) return -1;
    const resp = this._getQueueResponse(kind);
    if (resp !== undefined) return Number(resp);
    const options: PromptOption[] = metals.map((m) => ({ index: m, metal: this.game.metalCodes[m] }));
    if (optional) options.push({ index: -1, name: "Skip", source: "skip" });
    throw new PromptNeeded(kind, options, context);
  }

  override confirmIn(kind: string, context: string): boolean {
    const resp = this._getQueueResponse(kind);
    if (resp !== undefined) return Number(resp) === 1;
    throw new PromptNeeded(kind, [{ index: 1, name: "Yes" }, { index: 0, name: "No" }], context);
  }

  /** Off-turn prompts only on the session's live game, never inside a bot's
   *  lookahead simulation (the attacker sets _simulating). */
  private _offTurnPromptsAllowed(): boolean {
    return this.game.offTurnPrompts &&
      !this.game.players.some((p) => (p as { _simulating?: boolean })._simulating);
  }

  override flareOrDiscardIn(metals: number[], context: string): number {
    if (metals.length === 0) return -1; // nothing to flare — must discard
    if (!this._offTurnPromptsAllowed()) return super.flareOrDiscardIn(metals, context);
    const resp = this._getQueueResponse("forced_flare");
    if (resp !== undefined) return Number(resp);
    const options: PromptOption[] = metals.map((m) => ({ index: m, metal: this.game.metalCodes[m] }));
    options.push({ index: -1, name: "Discard a card instead" });
    throw new PromptNeeded("forced_flare", options, context, this.turnOrder);
  }

  override offTurnEliminateIn(): number {
    // In bot lookahead (or clones) predict "skip", as the base player does.
    if (!this._offTurnPromptsAllowed()) return -1;
    const resp = this._getQueueResponse("urteau_eliminate");
    if (resp !== undefined) return Number(resp);
    const h = this.deck.hand.length;
    const options: PromptOption[] = [
      ...this.deck.hand.map((c, i) => ({ index: i, name: c.name, source: "hand", cardId: c.id, card: c.toJSON() })),
      ...this.deck.discard.map((c, i) => ({ index: i + h, name: c.name, source: "discard", cardId: c.id, card: c.toJSON() })),
    ];
    if (options.length === 0) return -1;
    options.push({ index: -1, name: "Skip", source: "skip" });
    throw new PromptNeeded("urteau_eliminate", options, "Urteau: you flared a metal — eliminate a card?", this.turnOrder);
  }

  override forcedDiscardIn(context: string): number {
    const hand = this.deck.hand;
    if (hand.length <= 1) return hand.length - 1;
    if (!this._offTurnPromptsAllowed()) return super.forcedDiscardIn(context);
    const resp = this._getQueueResponse("forced_discard");
    if (resp !== undefined) return Number(resp);
    const options: PromptOption[] = hand.map((c, i) => ({
      index: i, name: c.name, cardId: c.id, source: "hand", card: c.toJSON(),
    }));
    throw new PromptNeeded("forced_discard", options, context, this.turnOrder);
  }

  override noticeIn(kind: string, context: string, cards: Card[] = []): void {
    const resp = this._getQueueResponse(kind);
    if (resp !== undefined) return;
    const options: PromptOption[] = cards.map((c, i) => ({
      index: i + 1, name: c.name, cardId: c.id, source: "info", card: c.toJSON(),
    }));
    options.push({ index: 0, name: "OK" });
    throw new PromptNeeded(kind, options, context);
  }
}

/** Factory function matching PlayerFactory signature */
export function createWebPlayer(
  deck: PlayerDeck,
  game: Game,
  turnOrder: number,
  name: string,
  character: string,
): Player {
  return new WebPlayer(deck, game, turnOrder, name, character);
}
