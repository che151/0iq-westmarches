// An error whose message is safe and friendly to show to the player as-is.
export class GameError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GameError';
  }
}

// The person isn't a player yet. The bot answers with a Join button instead of plain text.
export class NotRegisteredError extends GameError {
  constructor() {
    super("You're not registered yet. Press 👋 **Join** below, or use `/register`.");
    this.name = 'NotRegisteredError';
  }
}
