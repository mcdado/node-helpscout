import type { AxiosError, AxiosResponse } from "axios";
import type {
  HelpScoutApiErrorDetail,
  HelpScoutApiErrorResponse,
} from "./types";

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

  static fromAxiosError(
    error: AxiosError,
    options?: { includeErrorDetails?: boolean }
  ): HelpScoutApiError {
    const includeDetails = options?.includeErrorDetails === true;
    const response = error.response;
    const status = response?.status ?? 0;
    const data: any = response?.data;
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
    const message = response
      ? extractErrorMessage(response, error.message)
      : error.message || "Help Scout API request failed";

    return new HelpScoutApiError({
      status,
      message,
      logRef,
      errors,
      response: response ? sanitizeResponse(response, includeDetails) : undefined,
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
