/** An expected failure: printed as one `release: <reason>` line, followed by any `details`. */
export class Failure extends Error {
  constructor(message, exitCode = 1, details = []) {
    super(message);
    this.name = "Failure";
    this.exitCode = exitCode;
    this.details = details;
  }
}
