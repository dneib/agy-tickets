/** Domain or transport error carrying an HTTP status code and optional JSON details. */
export class ServiceError extends Error {
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ServiceError';
    this.status = status;
    if (details) this.details = details;
  }
}
