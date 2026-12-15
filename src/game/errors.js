// An error whose message is safe and friendly to show to the player as-is.
export class GameError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GameError';
  }
}
