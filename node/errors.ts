// An error with the HTTP status a route should use for it. Agent commands report only the message.
export class ServiceError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
