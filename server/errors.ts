/** Error envelope matching Tracksuit API v2: { code, message, error_code } (docs/RESEARCH.md S7, S10). */
export class ApiError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503,
    public errorCode: string | null,
    message: string,
  ) {
    super(message);
  }
  toBody() {
    return { code: String(this.status), message: this.message, error_code: this.errorCode };
  }
}
