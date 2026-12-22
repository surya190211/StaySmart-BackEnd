import axios from 'axios';
import { ProviderError } from './providerError.js';

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_COOLDOWN_MS = 30000;

// providerId -> { state: 'CLOSED'|'OPEN'|'HALF_OPEN', consecutiveFailures, openUntilMs, halfOpenInFlight, lastErrorCode, lastErrorMessage }
const providerCircuits = new Map();

function getOrCreateCircuit(providerId) {
  const key = String(providerId || 'unknown').toLowerCase();
  if (!providerCircuits.has(key)) {
    providerCircuits.set(key, {
      state: 'CLOSED',
      consecutiveFailures: 0,
      openUntilMs: 0,
      halfOpenInFlight: false,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
  }
  return providerCircuits.get(key);
}

/**
 * Enforces CLOSED / OPEN / single-probe HALF_OPEN state transitions without allowing concurrent half-open floods
 * or hiding the underlying upstream error cause.
 */
export function assertCircuitClosed(providerId) {
  if (!providerId) return false;
  const entry = getOrCreateCircuit(providerId);
  const now = Date.now();

  if (entry.state === 'OPEN' || entry.openUntilMs > now) {
    if (entry.openUntilMs > now) {
      const remainingSec = Math.max(1, Math.ceil((entry.openUntilMs - now) / 1000));
      const causeDetail = entry.lastErrorCode
        ? ` Last upstream error [${entry.lastErrorCode}]${entry.lastErrorMessage ? `: ${entry.lastErrorMessage}` : ''}`
        : '';
      throw new ProviderError(
        `Provider "${providerId}" circuit breaker is temporarily open. Retry in ${remainingSec}s.${causeDetail}`,
        {
          statusCode: 503,
          code: 'CIRCUIT_OPEN',
          providerId,
          retryable: true,
          lastErrorCode: entry.lastErrorCode,
          retryAfterSeconds: remainingSec,
        }
      );
    }

    // Cooldown expired -> enter single-probe HALF_OPEN state
    entry.state = 'HALF_OPEN';
    entry.openUntilMs = 0;
  }

  if (entry.state === 'HALF_OPEN') {
    if (entry.halfOpenInFlight) {
      throw new ProviderError(
        `Provider "${providerId}" recovery probe is in progress. Please retry shortly.`,
        {
          statusCode: 503,
          code: 'CIRCUIT_OPEN',
          providerId,
          retryable: true,
          lastErrorCode: entry.lastErrorCode,
          retryAfterSeconds: 2,
        }
      );
    }
    entry.halfOpenInFlight = true;
    return true;
  }

  return false;
}

export function recordProviderSuccess(providerId) {
  if (!providerId) return;
  const entry = getOrCreateCircuit(providerId);
  entry.state = 'CLOSED';
  entry.consecutiveFailures = 0;
  entry.openUntilMs = 0;
  entry.halfOpenInFlight = false;
  entry.lastErrorCode = null;
  entry.lastErrorMessage = null;
}

export function recordProviderFailure(
  providerId,
  code,
  {
    threshold = DEFAULT_FAILURE_THRESHOLD,
    cooldownMs = DEFAULT_COOLDOWN_MS,
    message = null,
  } = {}
) {
  if (!providerId) return;
  const entry = getOrCreateCircuit(providerId);
  const wasHalfOpen = entry.state === 'HALF_OPEN';
  entry.halfOpenInFlight = false;
  entry.consecutiveFailures = wasHalfOpen ? threshold : entry.consecutiveFailures + 1;
  entry.lastErrorCode = code || 'PROVIDER_UNAVAILABLE';
  entry.lastErrorMessage = message ? String(message).slice(0, 180) : entry.lastErrorMessage;

  if (wasHalfOpen || entry.consecutiveFailures >= threshold) {
    entry.state = 'OPEN';
    entry.openUntilMs = Date.now() + cooldownMs;
  }
}

export function getProviderCircuitStatus(providerId = null) {
  const now = Date.now();
  const formatEntry = (c) => {
    const activeState =
      c.state === 'HALF_OPEN'
        ? 'HALF_OPEN'
        : c.openUntilMs > now
          ? 'OPEN'
          : c.state === 'OPEN' && c.openUntilMs <= now
            ? 'HALF_OPEN'
            : 'CLOSED';
    return {
      state: activeState,
      consecutiveFailures: c.consecutiveFailures,
      retryAfterSeconds: activeState === 'OPEN' ? Math.max(1, Math.ceil((c.openUntilMs - now) / 1000)) : 0,
      lastErrorCode: c.lastErrorCode,
      lastErrorMessage: c.lastErrorMessage,
    };
  };

  if (providerId) {
    return formatEntry(getOrCreateCircuit(providerId));
  }
  const out = {};
  for (const [id, c] of providerCircuits.entries()) {
    out[id] = formatEntry(c);
  }
  return out;
}

export function resetProviderCircuits() {
  providerCircuits.clear();
}

export async function requestWithRetry(
  config,
  { providerId, maxRetries = 2, timeoutMs = 8000, circuitOptions = {} } = {}
) {
  const isHalfOpenProbe = assertCircuitClosed(providerId);
  const effectiveRetries = isHalfOpenProbe ? 0 : maxRetries;
  let attempt = 0;

  while (true) {
    try {
      const response = await axios({
        timeout: timeoutMs,
        ...config,
      });
      recordProviderSuccess(providerId);
      return response;
    } catch (err) {
      const status = err.response?.status;
      const rawErrorText = String(
        err.response?.data?.errors?.[0]?.detail || err.response?.data?.error || err.message || ''
      );

      const isQuota403 = status === 403 && /quota|rate\s*limit/i.test(rawErrorText);
      if (isQuota403 || status === 429) {
        const msg = isQuota403
          ? `Evaluation API quota exceeded for hotel provider "${providerId}": ${rawErrorText}.`
          : `Rate limit exceeded for hotel provider "${providerId}". Please retry shortly.`;
        if (isQuota403 || attempt >= effectiveRetries) {
          recordProviderFailure(providerId, 'PROVIDER_RATE_LIMITED', {
            threshold: isQuota403 ? 1 : circuitOptions.threshold ?? DEFAULT_FAILURE_THRESHOLD,
            cooldownMs: isQuota403 ? 60000 : circuitOptions.cooldownMs ?? DEFAULT_COOLDOWN_MS,
            message: rawErrorText || msg,
            ...circuitOptions,
          });
          throw new ProviderError(msg, {
            statusCode: 429,
            code: 'PROVIDER_RATE_LIMITED',
            providerId,
            retryable: !isQuota403,
          });
        }
        attempt++;
        const delayMs = 300 * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      // Never count credential auth failures (401/403 non-quota) as transient circuit trips
      if (status === 401 || status === 403) {
        if (isHalfOpenProbe && providerId) {
          getOrCreateCircuit(providerId).halfOpenInFlight = false;
        }
        throw new ProviderError(
          `Authentication failed with hotel provider "${providerId}". Please verify API credentials and permissions.`,
          {
            statusCode: 502,
            code: 'PROVIDER_AUTH_FAILED',
            providerId,
            retryable: false,
          }
        );
      }

      // Invalid client requests (400/404/422) MUST NOT count toward opening the upstream provider circuit breaker
      if (status && status >= 400 && status < 500) {
        if (isHalfOpenProbe && providerId) {
          getOrCreateCircuit(providerId).halfOpenInFlight = false;
        }
        const detail = err.response?.data?.errors?.[0]?.detail || err.response?.data?.error || err.message;
        throw new ProviderError(
          `Invalid request rejected by hotel provider "${providerId}": ${detail}`,
          {
            statusCode: status,
            code: 'PROVIDER_INVALID_REQUEST',
            providerId,
            retryable: false,
          }
        );
      }

      const isDnsError = err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN';
      const isNetworkError =
        err.code === 'ECONNREFUSED' ||
        err.code === 'ECONNRESET' ||
        err.code === 'ENETUNREACH' ||
        err.code === 'ERR_NETWORK';
      const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT';
      const isServerError = Boolean(status && status >= 500 && status <= 599);
      const isTransient = isTimeout || isServerError || isNetworkError || isDnsError;

      if (isTransient && attempt < effectiveRetries) {
        attempt++;
        const delayMs = 300 * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      const classifiedCode = isDnsError
        ? 'PROVIDER_DNS_FAILED'
        : isTimeout
          ? 'PROVIDER_TIMEOUT'
          : isNetworkError
            ? 'PROVIDER_NETWORK_ERROR'
            : isServerError
              ? 'PROVIDER_SERVER_ERROR'
              : 'PROVIDER_UNAVAILABLE';

      const detail = err.response?.data?.errors?.[0]?.detail || err.response?.data?.error || err.message;
      if (isTransient) {
        recordProviderFailure(providerId, classifiedCode, {
          message: detail,
          ...circuitOptions,
        });
      } else if (isHalfOpenProbe && providerId) {
        getOrCreateCircuit(providerId).halfOpenInFlight = false;
      }

      throw new ProviderError(
        `Hotel provider "${providerId}" request failed (${classifiedCode}): ${detail}`,
        {
          statusCode: isTimeout ? 504 : 503,
          code: classifiedCode,
          providerId,
          retryable: isTransient,
        }
      );
    }
  }
}
