import type { AxiosError, AxiosResponse } from "axios";
import type {
  HelpScoutApiErrorDetail,
  HelpScoutApiErrorResponse,
  HelpScoutValidationErrorCode,
} from "./types";

/** A local input failure with no HTTP status or request data. */
export class HelpScoutValidationError extends Error {
  /** Stable identifier for handling the failure without parsing the message. */
  readonly code: HelpScoutValidationErrorCode;
  /** First offending parameter name, when applicable. */
  readonly field?: string;
  /** Maximum allowed length for a query that exceeded the limit. */
  readonly limit?: number;
  /** Length of the submitted query, measured using JavaScript string length. */
  readonly actual?: number;

  constructor(options: {
    code: HelpScoutValidationErrorCode;
    message: string;
    field?: string;
    limit?: number;
    actual?: number;
  }) {
    super(options.message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "HelpScoutValidationError";
    this.code = options.code;
    if (options.field !== undefined) {
      this.field = options.field;
    }
    if (options.limit !== undefined) {
      this.limit = options.limit;
    }
    if (options.actual !== undefined) {
      this.actual = options.actual;
    }
  }
}

function sanitizeEmbeddedErrors(
  rawErrors: unknown,
  includeDetails: boolean
): HelpScoutApiErrorDetail[] {
  if (!Array.isArray(rawErrors)) {
    return [];
  }

  const sanitized: HelpScoutApiErrorDetail[] = [];
  for (let i = 0; i < rawErrors.length; i++) {
    const entry = rawErrors[i];
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const detail: HelpScoutApiErrorDetail = {};
    if (typeof entry.path === "string") {
      detail.path = entry.path;
    }
    if (typeof entry.message === "string") {
      detail.message = entry.message;
    }
    if (includeDetails) {
      if (entry.rejectedValue !== undefined) {
        detail.rejectedValue = entry.rejectedValue;
      }
      if (typeof entry.source === "string") {
        detail.source = entry.source;
      }
    }
    sanitized.push(detail);
  }
  return sanitized;
}

function sanitizeResponseData(data: any, includeDetails: boolean): any {
  if (includeDetails || !data || typeof data !== "object") {
    return data;
  }

  if (
    data._embedded &&
    typeof data._embedded === "object" &&
    Array.isArray(data._embedded.errors)
  ) {
    return Object.assign({}, data, {
      _embedded: Object.assign({}, data._embedded, {
        errors: sanitizeEmbeddedErrors(data._embedded.errors, false),
      }),
    });
  }

  return data;
}

function sanitizeResponse(
  response: AxiosResponse,
  includeDetails: boolean
): HelpScoutApiErrorResponse {
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    data: sanitizeResponseData(response.data, includeDetails),
  };
}

function sanitizeCause(error: AxiosError, includeDetails: boolean): unknown {
  if (includeDetails) {
    return error;
  }

  const status = error.response?.status;
  const scrubbedMessage =
    status !== undefined
      ? `Request failed with status code ${status}`
      : error.message || "Help Scout API request failed";
  const scrubbed = new Error(scrubbedMessage);
  scrubbed.name = error.name || "AxiosError";
  if (error.code !== undefined) {
    (scrubbed as any).code = error.code;
  }
  return scrubbed;
}

function extractErrorMessage(
  response: AxiosResponse,
  fallback?: string
): string {
  const data = response.data;
  if (data && typeof data === "object") {
    if (typeof data.message === "string" && data.message.trim() !== "") {
      return data.message;
    }
    if (
      typeof data.error_description === "string" &&
      data.error_description.trim() !== ""
    ) {
      return data.error_description;
    }
    if (typeof data.error === "string" && data.error.trim() !== "") {
      return data.error;
    }
  }

  if (typeof fallback === "string" && fallback.trim() !== "") {
    return fallback;
  }

  return `Help Scout API request failed with status code ${response.status}`;
}

/** An HTTP error response from Help Scout, including the OAuth token endpoint. */
export class HelpScoutApiError extends Error {
  readonly status: number;
  readonly logRef?: string;
  readonly _embedded: { errors: HelpScoutApiErrorDetail[] };
  readonly response?: HelpScoutApiErrorResponse;
  readonly cause?: unknown;

  constructor(options: {
    status: number;
    message: string;
    logRef?: string;
    errors?: HelpScoutApiErrorDetail[];
    response?: HelpScoutApiErrorResponse;
    cause?: unknown;
    includeErrorDetails?: boolean;
  }) {
    super(options.message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "HelpScoutApiError";
    this.status = options.status;
    if (options.logRef !== undefined) {
      this.logRef = options.logRef;
    }
    this._embedded = {
      errors: sanitizeEmbeddedErrors(
        options.errors,
        options.includeErrorDetails === true
      ),
    };

    if (options.response !== undefined) {
      Object.defineProperty(this, "response", {
        value: options.response,
        enumerable: false,
        configurable: true,
        writable: false,
      });
    }

    if (options.cause !== undefined) {
      Object.defineProperty(this, "cause", {
        value: options.cause,
        enumerable: false,
        configurable: true,
        writable: false,
      });
    }
  }

  /** Wrap an HTTP response or rethrow the original transport error unchanged. */
  static fromAxiosError(
    error: AxiosError,
    options?: { includeErrorDetails?: boolean }
  ): HelpScoutApiError {
    const includeDetails = options?.includeErrorDetails === true;
    const response = error.response;
    if (!response) {
      throw error;
    }
    const status = response.status;
    const data: any = response.data;
    const logRef =
      data && typeof data === "object" && typeof data.logRef === "string"
        ? data.logRef
        : undefined;
    const errors =
      data &&
      typeof data === "object" &&
      data._embedded &&
      typeof data._embedded === "object"
        ? sanitizeEmbeddedErrors(data._embedded.errors, includeDetails)
        : [];
    const message = extractErrorMessage(response, error.message);

    return new HelpScoutApiError({
      status,
      message,
      logRef,
      errors,
      response: sanitizeResponse(response, includeDetails),
      cause: sanitizeCause(error, includeDetails),
      includeErrorDetails: includeDetails,
    });
  }

  toJSON(): {
    name: string;
    status: number;
    message: string;
    logRef?: string;
    _embedded: { errors: HelpScoutApiErrorDetail[] };
  } {
    const serialized: {
      name: string;
      status: number;
      message: string;
      logRef?: string;
      _embedded: { errors: HelpScoutApiErrorDetail[] };
    } = {
      name: this.name,
      status: this.status,
      message: this.message,
      _embedded: this._embedded,
    };
    if (this.logRef !== undefined) {
      serialized.logRef = this.logRef;
    }
    return serialized;
  }
}
