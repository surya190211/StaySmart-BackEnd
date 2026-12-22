export class ProviderError extends Error {
  constructor(
    message,
    {
      statusCode = 502,
      code = 'PROVIDER_UNAVAILABLE',
      providerId = 'unknown',
      retryable = false,
      lastErrorCode = null,
      retryAfterSeconds = null,
    } = {}
  ) {
    super(message);
    this.name = 'ProviderError';
    this.statusCode = statusCode;
    this.code = code;
    this.providerId = providerId;
    this.retryable = retryable;
    if (lastErrorCode) this.lastErrorCode = lastErrorCode;
    if (typeof retryAfterSeconds === 'number') this.retryAfterSeconds = retryAfterSeconds;
  }
}
