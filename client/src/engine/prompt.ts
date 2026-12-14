/**
 * Prompt system for interactive WebPlayer decisions.
 *
 * When a *In method needs user input, it throws PromptNeeded.
 * The session catches this, saves the prompt, and returns it to the frontend.
 * When the frontend responds, the session replays the action with the saved response.
 */

export interface PromptOption {
  index: number;
  [key: string]: unknown;
}

export class PromptNeeded extends Error {
  promptType: string;
  options: PromptOption[];
  context: string;
  /** Seat that must answer, when it isn't the player whose action is
   *  resolving — e.g. an opponent's forced flare-or-discard. */
  playerIndex?: number;
  /** Multi-pick: the same question repeats up to `max` times, Skip ending it
   *  early. The UI shows it as one toggle list and answers with every picked
   *  cardId at once (GameSession.respondToPrompt with an array). */
  multi?: { max: number };

  constructor(promptType: string, options: PromptOption[], context = "", playerIndex?: number) {
    super(`Prompt needed: ${promptType}`);
    this.name = "PromptNeeded";
    this.promptType = promptType;
    this.options = options;
    this.context = context;
    this.playerIndex = playerIndex;
  }

  /** Mark as a multi-pick prompt (see `multi`); returns this for chaining. */
  asMulti(max: number): this {
    if (max > 1) this.multi = { max };
    return this;
  }

  toJSON() {
    return {
      type: this.promptType,
      options: this.options,
      context: this.context,
      ...(this.multi ? { multi: this.multi } : {}),
    };
  }
}
