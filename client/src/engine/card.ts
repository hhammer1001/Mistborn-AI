import type { CardDef } from "./types";
import { METAL_NAMES } from "./types";

// Global card ID counter (matches Python's _next_card_id)
let _nextCardId = 0;

export function resetCardIds() {
  _nextCardId = 0;
}

// ── Base Card ──

export class Card {
  id: number;
  def: CardDef;
  name: string;
  cost: number;
  metal: number;
  sought: boolean = false;
  /** True if this card was drawn at end of the previous turn and hasn't been
   *  "played" yet (for allies: moved to zone + play() effect; for funding:
   *  play() to give money). Cleared when played at the start of its owner's
   *  next turn. Only meaningful for Ally and Funding cards. */
  pending: boolean = false;

  constructor(def: CardDef) {
    this.id = _nextCardId++;
    this.def = def;
    this.name = def.name;
    this.cost = def.cost;
    this.metal = def.metal;
  }

  toJSON(): { id: number; name: string; type: string; cost: number; metal: number; metalName: string; sought: boolean; pending: boolean; [key: string]: unknown } {
    return {
      id: this.id,
      name: this.name,
      type: "card",
      pending: this.pending,
      cost: this.cost,
      metal: this.metal,
      metalName: this.metal >= 0 && this.metal < METAL_NAMES.length
        ? METAL_NAMES[this.metal]
        : "unknown",
      sought: this.sought,
      ...(this.def.text ? { text: this.def.text } : {}),
      ...(this.def.expansion ? { expansion: this.def.expansion } : {}),
    };
  }

  reset() {
    // Base reset — overridden by subclasses
  }

  snapshot(): Record<string, unknown> {
    return { sought: this.sought };
  }

  applySnapshot(s: Record<string, unknown>): void {
    this.sought = s.sought as boolean;
  }

  clone(): Card {
    const c = new (this.constructor as new (def: CardDef) => Card)(this.def);
    c.id = this.id;
    c.sought = this.sought;
    c.pending = this.pending;
    return c;
  }
}

// ── Action Card ──

export class Action extends Card {
  capacity: number;
  metalUsed: number = 0;
  burned: boolean = false;

  // Abilities stored from CardDef for easy access
  private _ab1Eff: string;
  private _ab1Amt: string;
  private _ab2Eff: string;
  private _ab2Amt: string;
  private _ab3Eff: string;
  private _ab3Amt: string;
  private _ab4Eff: string;
  private _ab4Amt: string;
  private _activeEff: string;
  private _activeAmt: string;
  private _burnEff: string;
  private _burnAmt: string;

  constructor(def: CardDef) {
    super(def);
    this._ab1Eff = def.ability1Effect ?? "";
    this._ab1Amt = def.ability1Amount ?? "";
    this._ab2Eff = def.ability2Effect ?? "";
    this._ab2Amt = def.ability2Amount ?? "";
    this._ab3Eff = def.ability3Effect ?? "";
    this._ab3Amt = def.ability3Amount ?? "";
    this._ab4Eff = def.ability4Effect ?? "";
    this._ab4Amt = def.ability4Amount ?? "";
    this._activeEff = def.activeEffect ?? "";
    this._activeAmt = def.activeAmount ?? "";
    this._burnEff = def.burnEffect ?? "";
    this._burnAmt = def.burnAmount ?? "";

    // Capacity = how many metal levels this card supports
    if (this._ab4Eff) {
      this.capacity = 4;
    } else if (this._ab3Eff) {
      this.capacity = 3;
    } else if (this._ab2Eff) {
      this.capacity = 2;
    } else {
      this.capacity = 1;
    }
  }

  /** Metal that feeds ability slot `slot` (1-based). Well of Ascension cards
   *  can print a different metal per ability line; base cards use `metal`. */
  slotMetal(slot: number): number {
    if (slot === 2 && this.def.ability2Metal !== undefined) return this.def.ability2Metal;
    if (slot === 3 && this.def.ability3Metal !== undefined) return this.def.ability3Metal;
    return this.metal;
  }

  /** Metal the next Use Metal on this card consumes. */
  get nextMetal(): number {
    return this.slotMetal(this.metalUsed + 1);
  }

  /** The card's burn (Savant) effect, if any. */
  get burnEffect(): [string, string] | null {
    return this._burnEff ? [this._burnEff, this._burnAmt] : null;
  }

  // Access abilities by data index (for compatibility with engine logic)
  // data[3]=ab1eff, data[4]=ab1amt, data[5]=ab2eff, ... data[9]=activeEff, data[10]=activeAmt, data[11]=burnEff, data[12]=burnAmt
  get data(): string[] {
    return [
      this.name,         // 0
      String(this.cost), // 1
      String(this.metal),// 2
      this._ab1Eff,      // 3
      this._ab1Amt,      // 4
      this._ab2Eff,      // 5
      this._ab2Amt,      // 6
      this._ab3Eff,      // 7
      this._ab3Amt,      // 8
      this._activeEff,   // 9
      this._activeAmt,   // 10
      this._burnEff,     // 11
      this._burnAmt,     // 12
    ];
  }

  burn(player: { resolve(effect: string, amount: string): void }) {
    this.burned = true;
    if (this._burnEff) {
      player.resolve(this._burnEff, this._burnAmt);
    }
  }

  addMetal(player: { resolve(effect: string, amount: string): void }) {
    this.metalUsed += 1;
    const idx = this.metalUsed;
    const effects = [
      [this._ab1Eff, this._ab1Amt],
      [this._ab2Eff, this._ab2Amt],
      [this._ab3Eff, this._ab3Amt],
      [this._ab4Eff, this._ab4Amt],
    ];
    if (idx >= 1 && idx <= effects.length) {
      const [eff, amt] = effects[idx - 1];
      if (eff) {
        player.resolve(eff, amt);
      }
    }
  }

  ability1(player: { resolve(effect: string, amount: string): void }) {
    player.resolve(this._ab1Eff, this._ab1Amt);
  }

  override reset() {
    this.burned = false;
    this.metalUsed = 0;
  }

  override toJSON() {
    const base = super.toJSON();
    return {
      ...base,
      type: "action" as const,
      capacity: this.capacity,
      metalUsed: this.metalUsed,
      nextMetal: this.nextMetal,
      slotMetals: Array.from({ length: this.capacity }, (_, i) => this.slotMetal(i + 1)),
      burned: this.burned,
      abilities: this._getAbilities(),
      abilitySlots: this._getAbilitySlots(),
      ...(this._activeEff ? { activeAbility: { effect: this._activeEff, amount: this._activeAmt } } : {}),
      ...(this._burnEff ? { burnAbility: { effect: this._burnEff, amount: this._burnAmt } } : {}),
    };
  }

  private _getAbilitySlots(): ({ effect: string; amount: string } | null)[] {
    const pairs: [string, string][] = [
      [this._ab1Eff, this._ab1Amt],
      [this._ab2Eff, this._ab2Amt],
      [this._ab3Eff, this._ab3Amt],
      [this._ab4Eff, this._ab4Amt],
    ];
    // Trim trailing empty slots so cards with capacity < 4 don't carry a
    // dangling null in their serialized abilitySlots.
    while (pairs.length > 0 && !pairs[pairs.length - 1][0]) pairs.pop();
    return pairs.map(([eff, amt]) => (eff ? { effect: eff, amount: amt } : null));
  }

  private _getAbilities() {
    const abilities: { effect: string; amount: string }[] = [];
    const pairs: [string, string][] = [
      [this._ab1Eff, this._ab1Amt],
      [this._ab2Eff, this._ab2Amt],
      [this._ab3Eff, this._ab3Amt],
      [this._ab4Eff, this._ab4Amt],
    ];
    for (const [eff, amt] of pairs) {
      if (eff) abilities.push({ effect: eff, amount: amt });
    }
    return abilities;
  }

  override clone(): Action {
    const c = super.clone() as Action;
    c.metalUsed = this.metalUsed;
    c.burned = this.burned;
    return c;
  }
}

// ── Ally Card ──

export class Ally extends Card {
  health: number;
  defender: boolean;
  available1: boolean = false;
  available2: boolean = false;
  availableRiot: boolean = false;
  /** The exact market Action selected by this Seeker's first ability. */
  soughtCardId: number | null = null;

  private _ab1Eff: string;
  private _ab1Amt: string;
  private _ab2Eff: string;
  private _ab2Amt: string;

  constructor(def: CardDef) {
    super(def);
    this._ab1Eff = def.ability1Effect ?? "";
    this._ab1Amt = def.ability1Amount ?? "";
    this._ab2Eff = def.ability2Effect ?? "";
    this._ab2Amt = def.ability2Amount ?? "";
    this.health = def.health ?? 0;
    this.defender = def.defenseType === "D";
    this.reset();
  }

  // data[] compatibility for engine logic that accesses card.data[N]
  get data(): string[] {
    return [
      this.name,           // 0
      String(this.cost),   // 1
      String(this.metal),  // 2
      this._ab1Eff,        // 3
      this._ab1Amt,        // 4
      this._ab2Eff,        // 5
      this._ab2Amt,        // 6
      String(this.health), // 7
      "",                  // 8 (on-play special, checked by name)
      this.defender ? "D" : "", // 9
      "",                  // 10
    ];
  }

  ability1(player: {
    resolve(effect: string, amount: string): void;
    resolveSeekerAbility1?: (seeker: Ally) => void;
  }) {
    if (this.name === "Seeker" && player.resolveSeekerAbility1) {
      player.resolveSeekerAbility1(this);
    } else {
      player.resolve(this._ab1Eff, this._ab1Amt);
    }
    this.available1 = false;
  }

  ability2(player: {
    resolve(effect: string, amount: string): void;
    resolveSeekerAbility2?: (seeker: Ally) => void;
  }) {
    if (this.name === "Seeker" && player.resolveSeekerAbility2) {
      player.resolveSeekerAbility2(this);
    } else {
      player.resolve(this._ab2Eff, this._ab2Amt);
    }
    this.available2 = false;
  }

  riot(player: {
    resolve(effect: string, amount: string): void;
    resolveSeekerAbility1?: (seeker: Ally) => void;
  }) {
    this.availableRiot = false;
    if (this.name === "Seeker" && player.resolveSeekerAbility1) {
      player.resolveSeekerAbility1(this);
    } else {
      player.resolve(this._ab1Eff, this._ab1Amt);
    }
  }

  play(player: { extraBurn(n: number): void; permDraw(n: number): void; smoking: boolean }) {
    if (this.name === "Noble") player.extraBurn(1);
    if (this.name === "Crewleader") player.permDraw(1);
    if (this.name === "Smoker") player.smoking = true;
  }

  override reset() {
    this.soughtCardId = null;
    if (this._ab1Eff) {
      this.available1 = true;
      this.availableRiot = true;
      if (this._ab2Eff) {
        this.available2 = true;
      }
    }
  }

  override toJSON() {
    const base = super.toJSON();
    const abilities: { effect: string; amount: string }[] = [];
    if (this._ab1Eff) abilities.push({ effect: this._ab1Eff, amount: this._ab1Amt });
    if (this._ab2Eff) abilities.push({ effect: this._ab2Eff, amount: this._ab2Amt });

    return {
      ...base,
      type: "ally" as const,
      health: this.health,
      defender: this.defender,
      available1: this.available1,
      available2: this.available2,
      abilities,
    };
  }

  override clone(): Ally {
    const c = super.clone() as Ally;
    c.available1 = this.available1;
    c.available2 = this.available2;
    c.availableRiot = this.availableRiot;
    c.soughtCardId = this.soughtCardId;
    return c;
  }
}

// ── Funding Card ──

export class Funding extends Card {
  constructor(def: CardDef) {
    super(def);
  }

  play(owner: { money(n: number): void }) {
    owner.money(1);
  }

  override reset() {
    // Funding has no state to reset
  }

  override toJSON() {
    return {
      ...super.toJSON(),
      type: "funding" as const,
    };
  }
}

// ── Item Card (Well of Ascension) ──

/** A card with no metal vial (Gold, Electrum, Aluminum, Duralumin, Supply
 *  Cache, Atium Bead). Played from hand at no metal cost via `play_item`;
 *  the effect resolves through Player.resolve like any ability. Where the
 *  card goes afterwards (discard / top of deck / eliminated) is decided by
 *  the effect — see Player.playItem. */
export class Item extends Card {
  constructor(def: CardDef) {
    super(def);
  }

  get effect(): [string, string] {
    return [this.def.ability1Effect ?? "", this.def.ability1Amount ?? ""];
  }

  /** Top ability = the card's effect. Lets Seek, Atium Duel etc. use an Item
   *  sitting in the market or trash. Self-referencing parts (top-deck /
   *  eliminate this card) only apply when played from hand (Player.playItem). */
  ability1(player: { resolve(effect: string, amount: string): void }) {
    const [effect, amount] = this.effect;
    if (effect) player.resolve(effect, amount);
  }

  /** Same index layout as Action.data so card-rating code that reads
   *  data[3]/data[4] (ability 1) works for Items too. */
  get data(): string[] {
    const [effect, amount] = this.effect;
    return [this.name, String(this.cost), String(this.metal), effect, amount, "", "", "", "", "", "", "", ""];
  }

  override toJSON() {
    const [effect, amount] = this.effect;
    return {
      ...super.toJSON(),
      type: "item" as const,
      abilities: effect ? [{ effect, amount }] : [],
    };
  }
}

/** Cards whose top ability can be used from the market (Seek). */
export type Seekable = Action | Item;

// ── Factory ──

export function createCard(def: CardDef): Card {
  switch (def.cardType) {
    case 1: return new Funding(def);
    case 2: return new Action(def);
    case 3: return new Ally(def);
    case 4: return new Item(def);
    default: return new Card(def);
  }
}
