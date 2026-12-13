import axios, {
  type AxiosError,
  type AxiosInstance,
  type InternalAxiosRequestConfig,
} from "axios";
import { HelpScoutApiError, HelpScoutValidationError } from "./errors";
import type * as Types from "./types";

// Defaults
const BASE_URL_V2 = "https://api.helpscout.net/v2/";
const BASE_URL_V3 = "https://api.helpscout.net/v3/";
const RATE_LIMIT = 200; // tightest rate limit possible is 150 ms between calls
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_RETRIES = 3;
const MAX_BACKOFF_MS = 30000;
const MAX_REDIRECTS = 5;
const TOKEN_EXPIRY_BUFFER_MS = 60000;

/** Maximum v3 search query length in UTF-16 code units (`query.length`). */
const MAX_SEARCH_QUERY_LENGTH = 500;

const EMBEDDED_KEY_SYMBOL = Symbol("helpScoutEmbeddedKey");

const V3_LIST_RESOURCES = new Set([
  "customers",
  "customers/search",
  "conversations",
  "conversations/search",
]);

const SEARCH_RESOURCES = new Set<Types.SearchResource>([
  "conversations",
  "customers",
]);

const REMOVED_V2_LIST_PARAMS = [
  "query",
  "mailbox",
  "assigned_to",
  "folder",
  "page",
] as const;

const TRANSIENT_NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "ECONNABORTED",
  "EPIPE",
  "EAI_AGAIN",
  "ERR_NETWORK",
]);

// RFC 9110 idempotent methods safe to replay on ambiguous 5xx / network failures.
// Non-idempotent writes (POST, PATCH) are excluded so a dropped response after a
// committed write cannot duplicate replies, notes, or resources.
const IDEMPOTENT_HTTP_METHODS = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
  "PUT",
  "DELETE",
]);

interface RetryableRequestConfig extends InternalAxiosRequestConfig {
  _authRetried?: boolean;
  _authToken?: string;
  _retryCount?: number;
  _redirectCount?: number;
}

interface ResolvedListEndpoint {
  url: string;
  embeddedKey: string;
  v3ListResource?: "conversations" | "customers";
  isV3Search?: boolean;
}

interface ResolvedGetEndpoint {
  url: string;
  normalizedSubResource: string;
  hasSubResource: boolean;
  hasSubResourceId: boolean;
}

type NoParent = [parentResource?: undefined, parentResourceId?: undefined];
type ParentPair<Name extends string, Id extends string | number> = [
  parentResource: Exclude<Name, "">,
  parentResourceId: Exclude<Id, "">,
];
type ParentArguments<Name extends string, Id extends string | number> =
  | NoParent
  | ParentPair<Name, Id>;

// A sub-resource can be read on its own. Only an item ID requires a name.
type SubResourceArguments<Name extends string> =
  | [subResource?: string | undefined, subResourceId?: "" | undefined]
  | [subResource: Exclude<Name, "">, subResourceId: string | number | undefined];

type QueryInput<P> = P | string | URLSearchParams;
type ListCall<R extends string, P = Types.ListParamsForResource<R>> =
  [P] extends [never]
    ? never
    : [
        resource: R,
        ...params: [P] extends [{ query: string }]
          ? [queryParams: QueryInput<P>]
          : [queryParams?: QueryInput<P> | null | undefined],
        ...parent: NoParent,
      ];

type ChildListCall<
  R extends string,
  P,
  Name extends string,
  Id extends string | number = string | number
> = [P] extends [never]
  ? never
  : [
      resource: R,
      queryParams: QueryInput<P> | null | undefined,
      ...parent: ParentPair<Name, Id>,
    ];

// With only <T>, TypeScript cannot infer R. Enumerate common spellings for
// that overload. Inferred and explicitly supplied paths use NormalizedResource.
type Path<R extends string> = `${"" | " "}${"" | "/"}${R}${"" | "/"}${"" | " "}`;
type V2Resource =
  | "customer-properties"
  | "mailboxes"
  | "organizations"
  | "tags"
  | "teams"
  | "users"
  | "webhooks"
  | "workflows";
type CustomerCollection =
  | "chats"
  | "emails"
  | "phones"
  | "social-profiles"
  | "websites";
// Both numeric and string IDs use the same collections. Address is a single object.
type V2ListPath =
  | V2Resource
  | `${V2Resource}/${string}`
  | `customers/${string}/${CustomerCollection}`;
type V3ListResource =
  | Types.SearchResource
  | `${Types.SearchResource}/search`
  | `conversations/${string}/threads`
  | "system-users";

type ChildPath<R extends string, Known extends string> = string extends R
  ? Path<Known>
  : Types.NormalizedResource<R> extends Known
    ? R
    : never;

type KnownChildListArguments<R extends string, ThreadParent extends string> =
  | ChildListCall<ChildPath<R, "threads">, Types.ListThreadsParams, ThreadParent>
  | ChildListCall<ChildPath<R, CustomerCollection>, Types.QueryParams, Path<"customers">>
  | ChildListCall<R, Types.QueryParams, Path<V2Resource>>;

type KnownListArguments =
  | { [K in V3ListResource]: ListCall<Path<K>> }[V3ListResource]
  | ListCall<Path<V2ListPath>>
  | KnownChildListArguments<string, Path<"conversations">>;

// With explicit <T, R>, TypeScript cannot infer the parent. Keep the known
// pairs for ambiguous child names until the caller supplies a parent type.
type DefaultListParent<R extends string> =
  Types.NormalizedResource<R> extends "threads" | "address" ? never : string;

type ListArguments<
  R extends string,
  Name extends string,
  Id extends string | number
> = [R] extends [never]
  ? KnownListArguments
  : R extends string
    ? ListCall<R> | ([Name] extends [never]
        // Existing <T, "threads"> calls can use page filters with any parent.
        ? KnownChildListArguments<R, string>
        : ChildListCall<R, Types.ChildListParams<R, Name>, Name, Id>)
    : never;

// Only cursor is common to both endpoints when the resource is a union.
type SearchArguments =
  | [
      resource: "conversations",
      query: string,
      queryParams?: Types.SearchConversationsParams,
    ]
  | [
      resource: Types.SearchResource,
      query: string,
      queryParams?: Types.SearchCustomersParams,
    ];

// Omit from each member of a union so that the pairing of inboxId and
// customFieldsByIds survives.
type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function normalizeBaseUrl(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function deriveV3BaseUrl(v2BaseUrl: string): string {
  if (/\/v2\/$/i.test(v2BaseUrl)) {
    return v2BaseUrl.replace(/\/v2\/$/i, "/v3/");
  }
  return BASE_URL_V3;
}

function normalizeSegment(segment: string): string {
  return segment.replace(/^\/+|\/+$/g, "");
}

function isNumericId(id: unknown): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

function parseConversationId(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value.trim())) {
    return undefined;
  }
  const id = Number(value);
  return isNumericId(id) ? id : undefined;
}

/** Match the event once, even when moved messages also carry the "merged" action. */
export function isConversationMergeEvent(
  thread: Types.ConversationThread | null | undefined
): thread is Types.ConversationMergeEvent {
  return (
    thread?.type === "lineitem" &&
    thread.action?.type === "merged" &&
    isNumericId(thread.action.associatedEntities?.originalConversation)
  );
}

function resourceIdSegment(
  id: string | number,
  field: "conversationId" | "threadId"
): string {
  if (isNumericId(id)) {
    return String(id);
  }
  if (typeof id === "string" && /^[1-9]\d*$/.test(id.trim())) {
    return id.trim();
  }
  throw new HelpScoutValidationError({
    code: "INVALID_RESOURCE_ID",
    field,
    message: `Invalid ${field}: expected a positive integer`,
  });
}

/**
 * True when the URL parser would read a path segment as syntax: a separator,
 * a query, a fragment or a dot segment, which it also accepts as %2e.
 */
function altersPath(segment: string): boolean {
  return /[/\\?#]/.test(segment) || /^(?:\.|%2e){1,2}$/i.test(segment);
}

const RESOURCE_NAME_MESSAGES = {
  resource: "Provide a valid resource name",
  parentResource:
    "Provide a valid parentResource with parentResourceId or omit both",
  subResource: "Provide a valid subResource when specifying a subResourceId",
};

function requireResourceName(
  value: unknown,
  field: keyof typeof RESOURCE_NAME_MESSAGES
): string {
  const name =
    typeof value === "string" ? value.replace(/^[\s/]+|[\s/]+$/g, "") : "";
  // Inner slashes may nest the resource, but no part may act as path syntax.
  if (name === "" || name.split("/").some(altersPath)) {
    throw new HelpScoutValidationError({
      code: "UNSUPPORTED_PARAMETER",
      field,
      message: RESOURCE_NAME_MESSAGES[field],
    });
  }
  return name;
}

/**
 * Keep opaque string IDs while rejecting invalid runtime values and any that
 * would send the request to another path. Returns the trimmed segment.
 */
function requireId(id: unknown, field: string): string {
  const segment =
    typeof id === "string" ? id.trim() : Number.isFinite(id) ? String(id) : "";
  if (segment === "" || altersPath(segment)) {
    throw new HelpScoutValidationError({
      code: "INVALID_RESOURCE_ID",
      field,
      message: `A valid ${field} is required`,
    });
  }
  return segment;
}

// These routes act on the named resource itself, with no trailing item ID.
const WRITES_WITHOUT_ITEM_ID = [
  { methods: ["PUT", "DELETE"], path: /^customers\/[^/]+\/address$/ },
  { methods: ["PATCH"], path: /^customers\/[^/]+\/properties$/ },
  { methods: ["PUT"], path: /^conversations\/[^/]+\/(tags|fields)$/ },
  { methods: ["PUT", "DELETE"], path: /^conversations\/[^/]+\/snooze$/ },
  { methods: ["PUT"], path: /^mailboxes\/[^/]+\/routing$/ },
  { methods: ["PUT"], path: /^users\/[^/]+\/status$/ },
  { methods: ["PUT"], path: /^teams\/[^/]+\/members$/ },
  {
    methods: ["PUT", "PATCH", "DELETE"],
    path: /^conversations\/[^/]+\/threads\/[^/]+\/schedule$/,
  },
];

/** HAL collection names are usually the final path segment. */
function listEmbeddedKey(path: string): string {
  if (path === "users/status") return "userStatuses";
  if (path === "organizations/properties") return "organization-properties";
  if (/^teams\/[^/]+\/members$/.test(path)) return "users";

  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function foreignOriginError(): HelpScoutValidationError {
  // Neither the URL nor a parser error (which can include the input) is safe
  // to log. Both may contain personal data in the path or query string.
  return new HelpScoutValidationError({
    code: "FOREIGN_ORIGIN",
    field: "url",
    message:
      "Request URL does not resolve to the configured Help Scout API origin; the request was not sent",
  });
}

// URLs that carry their own authority: an optional scheme followed by two
// slashes or backslashes ("https://host", "//host", "/\host", "\\host").
// WHATWG URL parsers treat "\" like "/" in http(s) URLs, so all of these can
// point at a host other than the base URL's.
const URL_WITH_AUTHORITY_PATTERN = /^([a-z][a-z\d+\-.]*:)?[\\/]{2}/i;
const URL_SCHEME_PATTERN = /^[a-z][a-z\d+\-.]*:/i;

/**
 * API paths like "/mailboxes" stay under the base path (e.g. "/v2/").
 * HAL links and redirect locations use standard URL resolution instead.
 */
function resolveUrl(
  url: unknown,
  baseUrl: string,
  kind: "request" | "link" = "link"
): string {
  // URL parsers strip some whitespace and controls before parsing. Reject
  // ambiguous input before deciding whether it is a path or an authority.
  if (typeof url !== "string" || /^\s|[\x00-\x1f\x7f]/.test(url)) {
    throw foreignOriginError();
  }
  const hasAuthority = URL_WITH_AUTHORITY_PATTERN.test(url);
  if (!hasAuthority && URL_SCHEME_PATTERN.test(url)) {
    throw foreignOriginError();
  }

  try {
    if (kind === "request" && !hasAuthority) {
      return new URL(normalizeBaseUrl(baseUrl) + url.replace(/^\/+/, "")).href;
    }
    return new URL(url, baseUrl || undefined).href;
  } catch {
    throw foreignOriginError();
  }
}

function getOrigin(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    // A blob: URL can inherit an HTTPS origin without being an HTTP URL.
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.origin
      : undefined;
  } catch {
    return undefined;
  }
}

function createdConversationIdFromLocation(
  location: unknown,
  endpoint: string
): number | undefined {
  if (typeof location !== "string") {
    return undefined;
  }

  const value = location.trim();
  if (!value || /[\\\s\x00-\x1f\x7f]/.test(value)) {
    return undefined;
  }

  let collection: URL;
  try {
    collection = new URL(endpoint);
  } catch {
    return undefined;
  }

  // Compare the literal path so URL normalization cannot turn a path like
  // conversations/123/threads/.. into a conversation detail URL.
  const reference = value.split(/[?#]/, 1)[0];
  // "//host/path" names its own host and takes the scheme of the request.
  const absolute = reference.startsWith("//")
    ? collection.protocol + reference
    : reference;
  const path = absolute.replace(/^https?:\/\/[^/@]+(?=\/)/i, "");
  if (path !== absolute && getOrigin(absolute) !== collection.origin) {
    return undefined;
  }
  const prefix = path.startsWith("/")
    ? collection.pathname + "/"
    : "conversations/";
  // %2f and %2F are the same escape. Nothing else is normalized.
  const upperCaseEscapes = (text: string) =>
    text.replace(/%[0-9a-f]{2}/gi, (escape) => escape.toUpperCase());
  if (!upperCaseEscapes(path).startsWith(upperCaseEscapes(prefix))) {
    return undefined;
  }
  const segment = path.slice(prefix.length).replace(/\/$/, "");
  return parseConversationId(segment);
}

// The option can sit in the URL or in the request params that Axios appends to it.
function requestsThreadEmbed(url: URL, params: unknown): boolean {
  if (url.searchParams.getAll("embed").includes("threads")) {
    return true;
  }
  if (params instanceof URLSearchParams) {
    return params.getAll("embed").includes("threads");
  }
  // Axios sends an array as embed[]=threads, which is a different option.
  return (
    typeof params === "object" &&
    params !== null &&
    (params as Record<string, unknown>).embed === "threads"
  );
}

// Help Scout can omit embed=threads from the Location of a merged conversation.
// Only carry this literal option between two v3 conversation detail URLs.
function preserveThreadEmbed(
  from: string,
  params: unknown,
  to: string,
  baseUrlV3: string
): string {
  const source = new URL(from);
  if (!requestsThreadEmbed(source, params)) {
    return to;
  }
  const target = new URL(to);
  let root: URL;
  try {
    root = new URL("conversations/", baseUrlV3);
  } catch {
    // An unusable v3 base must not block an already allowed v2 redirect.
    return to;
  }
  const isConversation = (url: URL) =>
    url.origin === root.origin &&
    url.pathname.startsWith(root.pathname) &&
    /^[1-9]\d*\/?$/.test(url.pathname.slice(root.pathname.length));

  if (
    !isConversation(source) ||
    !isConversation(target) ||
    target.searchParams.has("embed")
  ) {
    return to;
  }
  // Keep the redirect's own query string intact, including its encoding.
  target.search += (target.search ? "&" : "?") + "embed=threads";
  return target.href;
}

function inferEmbeddedKeyFromUrl(
  url: string,
  baseUrl: string,
  baseUrlV3: string
): string {
  try {
    const parsed = new URL(url, baseUrl);
    const pathname = normalizeSegment(parsed.pathname);
    // A custom collection can share the last segment, even on a different
    // origin with the same base path. Only the v3 endpoint uses an underscore.
    if (pathname === "system-users" || pathname.endsWith("/system-users")) {
      const endpoint = new URL("system-users", baseUrlV3);
      if (
        parsed.origin === endpoint.origin &&
        pathname === normalizeSegment(endpoint.pathname)
      ) {
        return "system_users";
      }
    }
    if (
      pathname.endsWith("/conversations/search") ||
      pathname === "conversations/search"
    ) {
      return "conversations";
    }
    if (
      pathname.endsWith("/customers/search") ||
      pathname === "customers/search"
    ) {
      return "customers";
    }
    // Serialized pages no longer carry the private collection key. Strip the
    // configured v2 base path before matching the endpoint, including on proxies.
    const basePath = new URL(baseUrl).pathname;
    return listEmbeddedKey(
      parsed.pathname.startsWith(basePath)
        ? normalizeSegment(parsed.pathname.slice(basePath.length))
        : pathname
    );
  } catch {
    return listEmbeddedKey(normalizeSegment(url.split("?")[0]));
  }
}

function extractCursorFromUrl(
  url: string | undefined,
  baseUrl: string
): string | undefined {
  if (!url) {
    return undefined;
  }
  try {
    const parsed = new URL(url, baseUrl);
    const cursor = parsed.searchParams.get("cursor");
    return cursor !== null && cursor !== "" ? cursor : undefined;
  } catch {
    return undefined;
  }
}

function getHeaderCaseInsensitive(headers: any, name: string): any {
  if (!headers) {
    return undefined;
  }
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  const lower = name.toLowerCase();
  if (headers[lower] !== undefined) {
    return headers[lower];
  }
  const keys = Object.keys(headers);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === lower) {
      return headers[keys[i]];
    }
  }
  return undefined;
}

function parseRetryAfterMs(headers: any, fallbackMs: number): number {
  const raw =
    getHeaderCaseInsensitive(headers, "x-ratelimit-retry-after") ??
    getHeaderCaseInsensitive(headers, "retry-after");
  if (raw !== undefined && raw !== null) {
    const trimmed = String(raw).trim();
    if (trimmed !== "") {
      const seconds = Number(trimmed);
      if (Number.isFinite(seconds) && seconds > 0) {
        return Math.ceil(seconds * 1000);
      }
      const dateMs = Date.parse(trimmed);
      if (Number.isFinite(dateMs)) {
        const deltaMs = dateMs - Date.now();
        return deltaMs > 0 ? deltaMs : fallbackMs;
      }
    }
  }
  return fallbackMs;
}

function computeBackoffMs(baseMs: number, retryAttempt: number): number {
  if (baseMs <= 0) {
    return 0;
  }
  return Math.min(baseMs * Math.pow(2, retryAttempt), MAX_BACKOFF_MS);
}

function isTransientNetworkError(error: AxiosError): boolean {
  return (
    typeof error.code === "string" &&
    TRANSIENT_NETWORK_ERROR_CODES.has(error.code)
  );
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Apply the same length check to search helpers and direct list calls. */
function validateSearchQueryLength(query: string): void {
  if (query.length > MAX_SEARCH_QUERY_LENGTH) {
    throw new HelpScoutValidationError({
      code: "QUERY_TOO_LONG",
      field: "query",
      limit: MAX_SEARCH_QUERY_LENGTH,
      actual: query.length,
      message: `Search query exceeds Help Scout's ${MAX_SEARCH_QUERY_LENGTH}-character limit (received ${query.length} characters)`,
    });
  }
}

function describeRemovedV2Param(
  param: (typeof REMOVED_V2_LIST_PARAMS)[number],
  resource: "conversations" | "customers"
): string {
  switch (param) {
    case "query":
      return `"query" (use search("${resource}", query, params) instead)`;
    case "mailbox":
      return resource === "conversations"
        ? `"mailbox" (use "inboxId" instead)`
        : `"mailbox" (mailbox filtering is no longer supported on List Customers v3)`;
    case "assigned_to":
      return `"assigned_to" (use "assignedId" instead)`;
    case "folder":
      return `"folder" (filter by "viewId", "status", or "inboxId" instead)`;
    case "page":
      return `"page" (use cursor pagination via "cursor", listPage(), fetchNextPage(), or listAll() instead)`;
  }
}

class HelpScoutClient {
  apiCredentials: HelpScoutClient.ApiCredentials;
  apiTokens: HelpScoutClient.ApiAuthTokens | undefined;
  options: HelpScoutClient.ClientOptions;
  httpClient: AxiosInstance;
  #authPromise: Promise<HelpScoutClient.ApiAuthTokens> | undefined;

  constructor(
    credentials: HelpScoutClient.ApiCredentials,
    options?: HelpScoutClient.OptionsParams
  ) {
    this.apiCredentials = credentials;

    const baseUrl = normalizeBaseUrl(options?.baseUrl ?? BASE_URL_V2);
    const baseUrlV3 = normalizeBaseUrl(
      options?.baseUrlV3 ?? deriveV3BaseUrl(baseUrl)
    );

    this.options = {
      baseUrl,
      baseUrlV3,
      rateLimit: options?.rateLimit ?? RATE_LIMIT,
      timeout: options?.timeout ?? DEFAULT_TIMEOUT_MS,
      maxRetries: options?.maxRetries ?? DEFAULT_MAX_RETRIES,
      includeErrorDetails: options?.includeErrorDetails ?? false,
    };

    this.httpClient = axios.create({
      baseURL: this.options.baseUrl,
      timeout: this.options.timeout,
      headers: {
        "Content-Type": "application/json",
      },
    });

    this.httpClient.interceptors.request.use(async (config) => {
      // Every request made through httpClient (including retries, redirects
      // and direct httpClient calls) is resolved and checked here, before the
      // Bearer token is attached. The checked absolute URL replaces url and
      // baseURL, so axios sends exactly the URL that was checked.
      config.url = this.#assertAllowedRequestUrl(
        config.url,
        config.baseURL ?? this.options.baseUrl
      );
      config.baseURL = undefined;
      // Automatic redirects bypass this interceptor. Enforce manual handling
      // even on direct httpClient calls, for both Node HTTP and fetch.
      config.maxRedirects = 0;
      config.fetchOptions = { ...config.fetchOptions, redirect: "manual" };

      if (this.apiTokens !== undefined) {
        config.headers.Authorization = `Bearer ${this.apiTokens.accessToken}`;
        (config as RetryableRequestConfig)._authToken =
          this.apiTokens.accessToken;
      }
      return config;
    });

    this.httpClient.interceptors.response.use(
      (response) => response,
      async (error) => {
        if (error instanceof HelpScoutApiError) {
          return await Promise.reject(error);
        }

        if (!axios.isAxiosError(error)) {
          return await Promise.reject(error);
        }

        if (!error.config) {
          return await Promise.reject(
            error.response !== undefined
              ? HelpScoutApiError.fromAxiosError(error, {
                  includeErrorDetails: this.options.includeErrorDetails,
                })
              : error
          );
        }

        const requestConfig = error.config as RetryableRequestConfig;
        const status = error.response?.status;
        const method = (requestConfig.method ?? "GET").toUpperCase();

        // Follow 301s for merged conversations only on configured origins.
        // A blocked redirect retains the original HTTP error and status.
        if (status === 301 && (method === "GET" || method === "HEAD")) {
          const location = getHeaderCaseInsensitive(
            error.response?.headers,
            "location"
          );
          const redirects = requestConfig._redirectCount ?? 0;
          if (
            typeof location === "string" &&
            location.trim() !== "" &&
            redirects < MAX_REDIRECTS
          ) {
            let nextUrl: string | undefined;
            try {
              const candidateUrl = resolveUrl(
                location,
                requestConfig.url ?? this.options.baseUrl
              );
              if (this.#isAllowedOrigin(candidateUrl)) {
                nextUrl =
                  method === "GET" && requestConfig.url
                    ? preserveThreadEmbed(
                        requestConfig.url,
                        requestConfig.params,
                        candidateUrl,
                        this.options.baseUrlV3
                      )
                    : candidateUrl;
              }
            } catch {
              nextUrl = undefined;
            }
            if (nextUrl !== undefined) {
              requestConfig._redirectCount = redirects + 1;
              requestConfig.url = nextUrl;
              requestConfig.params = undefined;
              return await this.httpClient.request(requestConfig);
            }
          }
        }

        if (status === 401 && !requestConfig._authRetried) {
          requestConfig._authRetried = true;
          await this.#refreshTokenAfterUnauthorized(requestConfig._authToken);
          return await this.httpClient.request(requestConfig);
        }

        if (status === 429) {
          const retries = requestConfig._retryCount ?? 0;
          if (retries < this.options.maxRetries) {
            requestConfig._retryCount = retries + 1;
            const fallbackMs = computeBackoffMs(
              this.options.rateLimit,
              retries
            );
            const retryAfterMs = parseRetryAfterMs(
              error.response?.headers,
              fallbackMs
            );
            await sleep(retryAfterMs);
            return await this.httpClient.request(requestConfig);
          }
        }

        const isServerError =
          status !== undefined && status >= 500 && status <= 599;
        const isTransientNetwork =
          error.response === undefined && isTransientNetworkError(error);

        if (
          (isServerError || isTransientNetwork) &&
          IDEMPOTENT_HTTP_METHODS.has(method)
        ) {
          const retries = requestConfig._retryCount ?? 0;
          if (retries < this.options.maxRetries) {
            requestConfig._retryCount = retries + 1;
            const backoffMs = computeBackoffMs(this.options.rateLimit, retries);
            const delayMs = isServerError
              ? parseRetryAfterMs(error.response?.headers, backoffMs)
              : backoffMs;
            await sleep(delayMs);
            return await this.httpClient.request(requestConfig);
          }
        }

        if (error.response !== undefined) {
          return await Promise.reject(
            HelpScoutApiError.fromAxiosError(error, {
              includeErrorDetails: this.options.includeErrorDetails,
            })
          );
        }

        return await Promise.reject(error);
      }
    );
  }

  /**
   * The single origin check used for requests and 301 redirects: a URL is
   * allowed only if its origin (scheme, host and port) matches the origin of
   * options.baseUrl or options.baseUrlV3.
   */
  #isAllowedOrigin(url: string): boolean {
    const origin = getOrigin(url);
    if (origin === undefined) {
      return false;
    }
    return (
      origin === getOrigin(this.options.baseUrl) ||
      origin === getOrigin(this.options.baseUrlV3)
    );
  }

  /** Resolve a request URL and reject it unless it stays on an allowed origin. */
  #assertAllowedRequestUrl(url: unknown, baseUrl: string): string {
    const resolved = resolveUrl(url, baseUrl, "request");
    if (!this.#isAllowedOrigin(resolved)) {
      throw foreignOriginError();
    }
    return resolved;
  }

  #isTokenValid(): boolean {
    return (
      this.apiTokens !== undefined && this.apiTokens.expiresAt > Date.now()
    );
  }

  #startTokenFetch(): Promise<HelpScoutClient.ApiAuthTokens> {
    if (this.#authPromise === undefined) {
      const promise = this.#fetchAccessToken();
      this.#authPromise = promise;
      promise.then(
        () => {
          if (this.#authPromise === promise) {
            this.#authPromise = undefined;
          }
        },
        () => {
          if (this.#authPromise === promise) {
            this.#authPromise = undefined;
          }
        }
      );
    }
    return this.#authPromise;
  }

  async #refreshTokenAfterUnauthorized(failedToken?: string): Promise<void> {
    if (this.#authPromise !== undefined) {
      await this.#authPromise;
      return;
    }

    if (
      this.apiTokens !== undefined &&
      this.apiTokens.expiresAt > Date.now() &&
      (failedToken === undefined || this.apiTokens.accessToken !== failedToken)
    ) {
      return;
    }

    this.apiTokens = undefined;
    await this.#startTokenFetch();
  }

  async authenticate(): Promise<void> {
    if (this.#authPromise !== undefined) {
      await this.#authPromise;
      return;
    }

    if (!this.#isTokenValid()) {
      await this.#startTokenFetch();
    }
  }

  async #fetchAccessToken(): Promise<HelpScoutClient.ApiAuthTokens> {
    if (!this.apiCredentials?.clientId || !this.apiCredentials.clientSecret) {
      throw new HelpScoutValidationError({
        code: "MISSING_CREDENTIALS",
        field: this.apiCredentials?.clientId ? "clientSecret" : "clientId",
        message:
          "Client ID and Client Secret are required to authenticate with HelpScout API",
      });
    }

    let response;
    try {
      response = await axios({
        url: this.options.baseUrl + "oauth2/token",
        method: "POST",
        timeout: this.options.timeout,
        // Never replay the form containing the client secret on a redirect.
        maxRedirects: 0,
        fetchOptions: { redirect: "manual" },
        // Sent as a form body so the credentials stay out of the URL.
        data: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: this.apiCredentials.clientId,
          client_secret: this.apiCredentials.clientSecret,
        }),
      });
    } catch (error) {
      if (axios.isAxiosError(error) && error.response !== undefined) {
        throw HelpScoutApiError.fromAxiosError(error, {
          includeErrorDetails: this.options.includeErrorDetails,
        });
      }
      throw error;
    }

    const tokenData = response.data;
    const rawExpiresIn = tokenData?.expires_in;
    const expiresIn = Number(rawExpiresIn);
    if (
      typeof tokenData?.access_token !== "string" ||
      tokenData.access_token === "" ||
      typeof rawExpiresIn === "boolean" ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0
    ) {
      throw new Error(
        "HelpScout API returned an invalid response from the OAuth2 token endpoint"
      );
    }

    this.apiTokens = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: Date.now() + expiresIn * 1000 - TOKEN_EXPIRY_BUFFER_MS,
    };

    return this.apiTokens;
  }

  #resolveParent([parentResource, parentResourceId]: [
    name?: string,
    id?: string | number,
  ]): { name: string; segment: string } {
    if (parentResource === undefined && parentResourceId === undefined) {
      return { name: "", segment: "" };
    }
    const name = requireResourceName(parentResource, "parentResource");
    const id = requireId(parentResourceId, "parentResourceId");
    return { name, segment: `${name}/${id}/` };
  }

  #resolveWriteEndpoint(
    method: "PUT" | "PATCH" | "DELETE",
    resource: string,
    resourceId: string | number,
    parent: ParentArguments<string, string | number>
  ): string {
    const { segment } = this.#resolveParent(parent);
    const path = segment + requireResourceName(resource, "resource");
    // Older JavaScript callers also omit the ID with undefined on PUT.
    if (
      (resourceId === "" || (method === "PUT" && resourceId === undefined)) &&
      !path.split("/").some(altersPath) &&
      WRITES_WITHOUT_ITEM_ID.some(
        (route) => route.methods.includes(method) && route.path.test(path)
      )
    ) {
      return this.options.baseUrl + path;
    }
    const id = requireId(resourceId, "resourceId");
    return `${this.options.baseUrl}${path}/${id}`;
  }

  #normalizeQueryParams(
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null
  ): Record<string, any> | URLSearchParams | undefined {
    if (
      queryParams === undefined ||
      queryParams === null ||
      queryParams === ""
    ) {
      return undefined;
    }

    if (typeof queryParams === "string") {
      const trimmed = queryParams.startsWith("?")
        ? queryParams.slice(1)
        : queryParams;
      return trimmed === "" ? undefined : new URLSearchParams(trimmed);
    }

    if (queryParams instanceof URLSearchParams) {
      return queryParams;
    }

    const cleaned: Record<string, any> = {};
    const keys = Object.keys(queryParams);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const value = queryParams[key];
      if (value === undefined || value === null) {
        continue;
      }
      if (Array.isArray(value)) {
        if (value.length > 0) {
          cleaned[key] = value.join(",");
        }
      } else {
        cleaned[key] = value;
      }
    }

    return Object.keys(cleaned).length > 0 ? cleaned : undefined;
  }

  #validateListParams(
    endpoint: ResolvedListEndpoint,
    params: Record<string, any> | URLSearchParams | undefined
  ): void {
    if (params === undefined) {
      return;
    }

    const resource = endpoint.v3ListResource;
    if (resource !== undefined) {
      const offending = REMOVED_V2_LIST_PARAMS.filter((param) =>
        params instanceof URLSearchParams
          ? params.has(param)
          : Object.prototype.hasOwnProperty.call(params, param)
      );

      if (offending.length > 0) {
        const descriptions = offending.map((param) =>
          describeRemovedV2Param(param, resource)
        );
        throw new HelpScoutValidationError({
          code: "UNSUPPORTED_PARAMETER",
          field: offending[0],
          message: `Removed v2 query parameter(s) are not supported on GET /v3/${resource}: ${descriptions.join("; ")}`,
        });
      }
    }

    if (endpoint.isV3Search) {
      const queryValue =
        params instanceof URLSearchParams ? params.get("query") : params.query;
      if (typeof queryValue === "string") {
        validateSearchQueryLength(queryValue);
      }
    }
  }

  #resolveListEndpoint(
    resource: string,
    parentResource?: string,
    parentResourceId?: string | number
  ): ResolvedListEndpoint {
    const normalizedResource = requireResourceName(resource, "resource");
    const parent = this.#resolveParent([parentResource, parentResourceId]);
    if (!parent.name) {
      if (V3_LIST_RESOURCES.has(normalizedResource)) {
        const isV3Search = normalizedResource.endsWith("/search");
        const embeddedKey = isV3Search
          ? normalizedResource.slice(0, -"/search".length)
          : normalizedResource;
        return {
          url: this.options.baseUrlV3 + normalizedResource,
          embeddedKey,
          v3ListResource:
            normalizedResource === "conversations" ||
            normalizedResource === "customers"
              ? normalizedResource
              : undefined,
          isV3Search,
        };
      }

      // These v3 collections use page numbers instead of cursors.
      if (
        normalizedResource === "system-users" ||
        /^conversations\/[^/]+\/threads$/.test(normalizedResource)
      ) {
        return {
          url: this.options.baseUrlV3 + normalizedResource,
          embeddedKey: normalizedResource === "system-users" ? "system_users" : "threads",
        };
      }
    }

    if (parent.name === "conversations" && normalizedResource === "threads") {
      return {
        url: this.options.baseUrlV3 + parent.segment + normalizedResource,
        embeddedKey: "threads",
      };
    }

    const path = parent.segment + normalizedResource;
    return { url: this.options.baseUrl + path, embeddedKey: listEmbeddedKey(path) };
  }

  #resolveGetEndpoint(
    resource: string,
    resourceId: string | number,
    subResource?: string,
    subResourceId?: string | number
  ): ResolvedGetEndpoint {
    const normalizedResource = requireResourceName(resource, "resource");
    const id = requireId(resourceId, "resourceId");
    const hasSubResourceId =
      subResourceId !== undefined && subResourceId !== "";
    const normalizedSubResource =
      !hasSubResourceId && (subResource === undefined || subResource === "")
        ? ""
        : requireResourceName(subResource, "subResource");
    const hasSubResource = normalizedSubResource !== "";

    const isV3GetConversation =
      normalizedResource === "conversations" && !hasSubResource;
    const isV3ListThreads =
      normalizedResource === "conversations" &&
      normalizedSubResource === "threads" &&
      !hasSubResourceId;

    const isV3SystemUser =
      normalizedResource === "system-users" && !hasSubResource;

    const baseUrl =
      isV3GetConversation || isV3ListThreads || isV3SystemUser
        ? this.options.baseUrlV3
        : this.options.baseUrl;

    const subResourcePath = hasSubResource
      ? hasSubResourceId
        ? `/${normalizedSubResource}/${requireId(subResourceId, "subResourceId")}`
        : `/${normalizedSubResource}`
      : "";

    return {
      url: `${baseUrl}${normalizedResource}/${id}${subResourcePath}`,
      normalizedSubResource,
      hasSubResource,
      hasSubResourceId,
    };
  }

  async #fetchPage<T = any>(
    url: string,
    embeddedKey: string,
    params?: Record<string, any> | URLSearchParams
  ): Promise<HelpScoutClient.PaginatedResponse<T>> {
    const response = await this.sendApiRequest("GET", url, undefined, params);
    const data = response.data ?? {};
    // List Saved Replies returns a plain array without a HAL envelope.
    const rawItems = Array.isArray(data) ? data : data._embedded?.[embeddedKey];
    const items: T[] = Array.isArray(rawItems) ? rawItems : [];
    const links: HelpScoutClient.HalLinks = data._links ?? {};
    const nextHref = links.next?.href;
    const nextUrl = nextHref ? resolveUrl(nextHref, url) : undefined;
    const nextCursor = extractCursorFromUrl(nextUrl, url);

    const result: HelpScoutClient.PaginatedResponse<T> = {
      items,
      nextCursor,
      nextUrl,
      hasMore: nextUrl !== undefined,
      links,
    };

    if (data.page !== undefined) {
      result.page = data.page;
    }

    Object.defineProperty(result, EMBEDDED_KEY_SYMBOL, {
      value: embeddedKey,
      enumerable: false,
      configurable: false,
      writable: false,
    });

    return result;
  }

  async #fetchAllPages<T = any>(
    initialUrl: string,
    embeddedKey: string,
    params?: Record<string, any> | URLSearchParams,
    options?: HelpScoutClient.PaginationOptions,
    resolveFirstPage404?: () => Promise<string>
  ): Promise<T[]> {
    const maxPages = options?.maxPages;
    const delayMs = options?.delayMs ?? 0;

    if (maxPages !== undefined && maxPages <= 0) {
      return [];
    }

    const allItems: T[] = [];
    const visitedUrls = new Set<string>();

    let currentPage: HelpScoutClient.PaginatedResponse<T>;
    try {
      currentPage = await this.#fetchPage<T>(initialUrl, embeddedKey, params);
    } catch (error) {
      if (
        !resolveFirstPage404 ||
        !(error instanceof HelpScoutApiError) ||
        error.status !== 404
      ) {
        throw error;
      }
      const resolvedUrl = await resolveFirstPage404();
      if (resolvedUrl === initialUrl) {
        throw error;
      }
      // Retry once, before collecting any items. Later page errors must propagate.
      initialUrl = resolvedUrl;
      currentPage = await this.#fetchPage<T>(initialUrl, embeddedKey, params);
    }
    allItems.push(...currentPage.items);

    if (currentPage.links.self?.href) {
      visitedUrls.add(resolveUrl(currentPage.links.self.href, initialUrl));
    }

    let pagesFetched = 1;

    while (
      currentPage.hasMore &&
      currentPage.nextUrl !== undefined &&
      (maxPages === undefined || pagesFetched < maxPages)
    ) {
      const nextUrl = currentPage.nextUrl;
      if (visitedUrls.has(nextUrl)) {
        break;
      }
      visitedUrls.add(nextUrl);

      if (delayMs > 0) {
        await sleep(delayMs);
      }

      // Follow _links.next directly without re-passing queryParams, as it already
      // contains the cursor/page token and original filters/sort parameters.
      currentPage = await this.#fetchPage<T>(nextUrl, embeddedKey);
      allItems.push(...currentPage.items);
      pagesFetched++;
    }

    return allItems;
  }

  #validateSearchInput(
    resource: HelpScoutClient.SearchResource,
    query: string
  ): void {
    if (!SEARCH_RESOURCES.has(resource)) {
      throw new HelpScoutValidationError({
        code: "UNSUPPORTED_SEARCH_RESOURCE",
        field: "resource",
        message:
          'Search is only supported for "conversations" and "customers" resources',
      });
    }
    if (typeof query !== "string" || query.trim() === "") {
      throw new HelpScoutValidationError({
        code: "EMPTY_QUERY",
        field: "query",
        message: "A non-empty query string is required for search",
      });
    }
    validateSearchQueryLength(query);
  }

  async sendApiRequest(
    method: HelpScoutClient.HttpMethod,
    url: string,
    data: any = undefined,
    params?: Record<string, any> | URLSearchParams,
    requestOptions?: HelpScoutClient.ApiRequestOptions
  ): Promise<any> {
    // requestOptions.baseUrl was removed before 3.0.0: reject it rather than
    // silently sending the request to the default base URL.
    if ((requestOptions as any)?.baseUrl !== undefined) {
      throw new HelpScoutValidationError({
        code: "UNSUPPORTED_PARAMETER",
        field: "baseUrl",
        message:
          'requestOptions.baseUrl is not supported: pass a path with { version: "v2" | "v3" }, or an absolute URL on the configured API origin',
      });
    }

    // Check the URL before authenticating, like the other local validations.
    // The request interceptor checks it again before attaching the token.
    const targetUrl = this.#assertAllowedRequestUrl(
      url,
      requestOptions?.version === "v3"
        ? this.options.baseUrlV3
        : this.options.baseUrl
    );

    await this.authenticate();

    const requestConfig: Record<string, any> = {
      url: targetUrl,
      method,
      data,
      params,
    };
    if (requestOptions?.timeout !== undefined) {
      requestConfig.timeout = requestOptions.timeout;
    }

    const res = await this.httpClient(requestConfig);

    return res;
  }

  /** Raw Resource-ID header, if present. Location is only used by createConversation(). */
  async create<Name extends string, Id extends string | number>(
    resource: string,
    data: any,
    ...parent: ParentArguments<Name, Id>
  ): Promise<string | undefined> {
    const { segment } = this.#resolveParent(parent);
    const normalizedResource = requireResourceName(resource, "resource");

    const resourceRes = await this.sendApiRequest(
      "POST",
      this.options.baseUrl + segment + normalizedResource,
      data
    );

    // HTTP adapters can join repeated headers into a comma-separated string.
    const resourceId = getHeaderCaseInsensitive(resourceRes.headers, "resource-id");
    return typeof resourceId === "string" && !resourceId.includes(",")
      ? resourceId
      : undefined;
  }

  /**
   * Prefer Resource-ID, then read the conversation ID from the Location of the
   * same 201 response. Return undefined if neither identifies a positive safe
   * integer. The request goes through sendApiRequest(), not create().
   */
  async createConversation(
    payload: HelpScoutClient.CreateConversationPayload
  ): Promise<number | undefined> {
    if (!Array.isArray(payload?.threads) || payload.threads.length === 0) {
      throw new HelpScoutValidationError({
        code: "INVALID_CONVERSATION_THREADS",
        field: "threads",
        message: "Creating a conversation requires a non-empty array of threads",
      });
    }
    const endpoint = this.options.baseUrl + "conversations";
    const { status, headers } = await this.sendApiRequest(
      "POST",
      endpoint,
      payload
    );
    const resourceId = parseConversationId(
      getHeaderCaseInsensitive(headers, "resource-id")
    );
    // Location identifies the created resource only in a 201 response.
    if (resourceId !== undefined || status !== 201) {
      return resourceId;
    }
    return createdConversationIdFromLocation(
      getHeaderCaseInsensitive(headers, "location"),
      endpoint
    );
  }

  async listPage<
    T = any,
    R extends string = never,
    Name extends string = DefaultListParent<R>,
    Id extends string | number = string | number
  >(
    ...args: ListArguments<R, Name, Id>
  ): Promise<HelpScoutClient.PaginatedResponse<T>>;
  async listPage<T = any>(
    resource: string,
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null,
    parentResource?: string,
    parentResourceId?: string | number
  ): Promise<HelpScoutClient.PaginatedResponse<T>> {
    const endpoint = this.#resolveListEndpoint(
      resource,
      parentResource,
      parentResourceId
    );
    const params = this.#normalizeQueryParams(queryParams);
    this.#validateListParams(endpoint, params);
    return await this.#fetchPage<T>(endpoint.url, endpoint.embeddedKey, params);
  }

  async list<
    T = any,
    R extends string = never,
    Name extends string = DefaultListParent<R>,
    Id extends string | number = string | number
  >(...args: ListArguments<R, Name, Id>): Promise<T[]> {
    const page = await this.listPage<T, R, Name, Id>(...args);
    return page.items;
  }

  // Keep the four-argument form separate so TypeScript can infer literal
  // parent arguments even when there are no pagination options.
  async listAll<
    T = any,
    R extends string = never,
    Name extends string = DefaultListParent<R>,
    Id extends string | number = string | number
  >(
    ...args:
      | ListArguments<R, Name, Id>
      | [
          ...ListArguments<R, Name, Id>,
          options: HelpScoutClient.PaginationOptions | undefined,
        ]
  ): Promise<T[]>;
  async listAll<T = any>(
    resource: string,
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null,
    parentResource?: string,
    parentResourceId?: string | number,
    options?: HelpScoutClient.PaginationOptions
  ): Promise<T[]> {
    const endpoint = this.#resolveListEndpoint(
      resource,
      parentResource,
      parentResourceId
    );
    const params = this.#normalizeQueryParams(queryParams);
    this.#validateListParams(endpoint, params);
    return await this.#fetchAllPages<T>(
      endpoint.url,
      endpoint.embeddedKey,
      params,
      options
    );
  }

  async fetchNextPage<T = any>(
    prevPage: HelpScoutClient.PaginatedResponse<T>,
    embeddedKey?: string
  ): Promise<HelpScoutClient.PaginatedResponse<T> | null> {
    if (!prevPage || !prevPage.hasMore || !prevPage.nextUrl) {
      return null;
    }

    const nextUrl = resolveUrl(prevPage.nextUrl, this.options.baseUrl);
    const resolvedEmbeddedKey =
      embeddedKey ??
      (prevPage as any)[EMBEDDED_KEY_SYMBOL] ??
      inferEmbeddedKeyFromUrl(nextUrl, this.options.baseUrl, this.options.baseUrlV3);

    return await this.#fetchPage<T>(nextUrl, resolvedEmbeddedKey);
  }

  async searchPage<T = any>(
    ...args: SearchArguments
  ): Promise<HelpScoutClient.PaginatedResponse<T>>;
  async searchPage<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: HelpScoutClient.SearchQueryParams
  ): Promise<HelpScoutClient.PaginatedResponse<T>> {
    this.#validateSearchInput(resource, query);
    const url = `${this.options.baseUrlV3}${resource}/search`;
    const mergedParams = this.#normalizeQueryParams(
      Object.assign({}, queryParams, { query })
    );
    return await this.#fetchPage<T>(url, resource, mergedParams);
  }

  async search<T = any>(...args: SearchArguments): Promise<T[]>;
  async search<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: { cursor?: string }
  ): Promise<T[]> {
    const page = await this.searchPage<T>(resource, query, queryParams);
    return page.items;
  }

  async searchAll<T = any>(
    ...args: [...SearchArguments, options?: HelpScoutClient.PaginationOptions]
  ): Promise<T[]>;
  async searchAll<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: HelpScoutClient.SearchQueryParams,
    options?: HelpScoutClient.PaginationOptions
  ): Promise<T[]> {
    this.#validateSearchInput(resource, query);
    const url = `${this.options.baseUrlV3}${resource}/search`;
    const mergedParams = this.#normalizeQueryParams(
      Object.assign({}, queryParams, { query })
    );
    return await this.#fetchAllPages<T>(url, resource, mergedParams, options);
  }

  async get(
    resource: "customers",
    resourceId: string | number,
    embed: undefined,
    subResource: "address",
    subResourceId?: "" | undefined
  ): Promise<HelpScoutClient.CustomerAddress>;
  async get<T = any, Name extends string = string>(
    resource: string,
    resourceId: string | number,
    embed?: string[] | string,
    ...sub: SubResourceArguments<Name>
  ): Promise<T>;
  async get<T = any>(
    resource: string,
    resourceId: string | number,
    embed?: string[] | string,
    subResource?: string,
    subResourceId?: string | number
  ): Promise<T> {
    const { url, normalizedSubResource, hasSubResource, hasSubResourceId } =
      this.#resolveGetEndpoint(resource, resourceId, subResource, subResourceId);

    const embedList = Array.isArray(embed)
      ? embed.filter((e) => typeof e === "string" && e.trim() !== "")
      : typeof embed === "string" && embed.trim() !== ""
        ? [embed.trim()]
        : [];

    const embedQueryStr =
      embedList.length > 0
        ? "?embed=" +
          embedList.map((e) => encodeURIComponent(e)).join("&embed=")
        : "";

    const resourceRes = await this.sendApiRequest(
      "GET",
      `${url}${embedQueryStr}`
    );

    if (
      hasSubResource &&
      !hasSubResourceId &&
      resourceRes.data?._embedded?.[normalizedSubResource] !== undefined
    ) {
      return resourceRes.data._embedded[normalizedSubResource];
    }

    return resourceRes.data;
  }

  async updatePut<Name extends string, Id extends string | number>(
    resource: string,
    resourceId: string | number,
    data: any,
    ...parent: ParentArguments<Name, Id>
  ): Promise<void> {
    const url = this.#resolveWriteEndpoint("PUT", resource, resourceId, parent);
    await this.sendApiRequest("PUT", url, data);
  }

  async updatePatch<Name extends string, Id extends string | number>(
    resource: string,
    resourceId: string | number,
    data: any,
    ...parent: ParentArguments<Name, Id>
  ): Promise<void> {
    const url = this.#resolveWriteEndpoint("PATCH", resource, resourceId, parent);
    await this.sendApiRequest("PATCH", url, data);
  }

  async delete<Name extends string, Id extends string | number>(
    resource: string,
    resourceId: string | number,
    ...parent: ParentArguments<Name, Id>
  ): Promise<void> {
    const url = this.#resolveWriteEndpoint("DELETE", resource, resourceId, parent);
    await this.sendApiRequest("DELETE", url);
  }

  /** Fetch the current v3 conversation, following merge redirects. */
  async getConversation(
    conversationId: string | number,
    options: { embed: "threads" }
  ): Promise<HelpScoutClient.ConversationWithThreads>;
  async getConversation(
    conversationId: string | number,
    options?: HelpScoutClient.GetConversationOptions
  ): Promise<HelpScoutClient.Conversation>;
  async getConversation(
    conversationId: string | number,
    options?: HelpScoutClient.GetConversationOptions
  ): Promise<HelpScoutClient.Conversation> {
    const embed =
      typeof options?.embed === "string" ? options.embed.trim() : options?.embed;
    const conversation = await this.get<HelpScoutClient.Conversation>(
      "conversations",
      resourceIdSegment(conversationId, "conversationId"),
      embed
    );
    if (!isNumericId(conversation?.id)) {
      throw new Error("Help Scout returned an invalid conversation ID");
    }
    if (embed === "threads" && !Array.isArray(conversation._embedded?.threads)) {
      throw new Error(
        "Help Scout returned a conversation without the requested threads"
      );
    }
    return conversation;
  }

  /** Follow merged conversation redirects with a GET before writing to the current ID. */
  async resolveConversationId(conversationId: string | number): Promise<number> {
    return (await this.getConversation(conversationId)).id;
  }

  /** Fetch all v3 thread pages in API order, including notes and events. */
  async getConversationThreads(
    conversationId: string | number,
    options?: HelpScoutClient.GetConversationThreadsOptions
  ): Promise<HelpScoutClient.ConversationThread[]> {
    const id = resourceIdSegment(conversationId, "conversationId");
    const threadsUrl = (value: string | number) =>
      this.#resolveListEndpoint("threads", "conversations", value).url;
    return this.#fetchAllPages<HelpScoutClient.ConversationThread>(
      threadsUrl(id),
      "threads",
      undefined,
      options,
      options?.resolveMerged === true
        ? async () => threadsUrl(await this.resolveConversationId(id))
        : undefined
    );
  }

  /** Apply one Help Scout patch operation to the supplied conversation ID. */
  async updateConversation(
    conversationId: string | number,
    patch: HelpScoutClient.UpdateConversationPayload
  ): Promise<void> {
    return this.updatePatch(
      "conversations",
      resourceIdSegment(conversationId, "conversationId"),
      patch
    );
  }

  /** Upload one base64-encoded attachment to an existing conversation thread. */
  async uploadThreadAttachment(
    conversationId: string | number,
    threadId: string | number,
    attachment: HelpScoutClient.ThreadAttachment
  ): Promise<void> {
    const conversation = resourceIdSegment(conversationId, "conversationId");
    const thread = resourceIdSegment(threadId, "threadId");
    await this.create(
      `conversations/${conversation}/threads/${thread}/attachments`,
      attachment
    );
  }

  async getAttachmentData(
    conversationId: string | number,
    attachmentId: string | number
  ): Promise<string> {
    const conversation = requireId(conversationId, "conversationId");
    const attachment = requireId(attachmentId, "attachmentId");

    const res = await this.sendApiRequest(
      "GET",
      `${this.options.baseUrl}conversations/${conversation}/attachments/${attachment}/data`
    );

    if (typeof res.data?.data !== "string") {
      throw new Error(
        "HelpScout API returned an invalid attachment data response"
      );
    }

    return res.data.data;
  }

  /** Raw Resource-ID of the new note thread, if returned. */
  async addNoteToConversation(
    conversationId: string | number,
    text: string,
    options?: HelpScoutClient.AddNoteOptions
  ): Promise<string | undefined> {
    const conversation = requireId(conversationId, "conversationId");
    const payload: Record<string, any> = { text };
    if (options) {
      const keys = Object.keys(options);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key !== "text" && options[key] !== undefined) {
          payload[key] = options[key];
        }
      }
    }

    return await this.create("notes", payload, "conversations", conversation);
  }

  /** Raw Resource-ID of the new reply thread, if returned. */
  async addReplyToConversation(
    conversationId: string | number,
    payload: HelpScoutClient.ReplyPayload
  ): Promise<string | undefined> {
    const conversation = requireId(conversationId, "conversationId");
    return await this.create("reply", payload, "conversations", conversation);
  }

  async getConversationByNumber<T = HelpScoutClient.Conversation>(
    number: number | string,
    queryParams?: OmitEach<HelpScoutClient.ListConversationsParams, "number">
  ): Promise<T | null> {
    const trimmed = typeof number === "string" ? number.trim() : number;
    const targetNumber = Number(trimmed);
    if (
      trimmed === "" ||
      !Number.isInteger(targetNumber) ||
      targetNumber <= 0
    ) {
      throw new HelpScoutValidationError({
        code: "INVALID_CONVERSATION_NUMBER",
        field: "number",
        message: "Invalid conversation number: expected a positive integer",
      });
    }

    const params: HelpScoutClient.ListConversationsParams = Object.assign(
      { status: "all" as const },
      queryParams,
      { number: targetNumber }
    );

    const conversations = await this.list<T, "conversations">(
      "conversations",
      params
    );
    for (let i = 0; i < conversations.length; i++) {
      const conversation: any = conversations[i];
      if (Number(conversation?.number) === targetNumber) {
        return conversation;
      }
    }

    return null;
  }
}

namespace HelpScoutClient {
  export type HttpMethod = Types.HttpMethod;
  export type ApiVersion = Types.ApiVersion;
  export type ApiCredentials = Types.ApiCredentials;
  export type ClientOptions = Types.ClientOptions;
  export type OptionsParams = Types.OptionsParams;
  export type ApiRequestOptions = Types.ApiRequestOptions;
  export type ApiAuthTokenResponse = Types.ApiAuthTokenResponse;
  export type ApiAuthTokens = Types.ApiAuthTokens;
  export type AccessToken = Types.AccessToken;
  export type SuccessCallback<T> = Types.SuccessCallback<T>;
  export type SearchResource = Types.SearchResource;
  export type ConversationStatus = Types.ConversationStatus;
  export type ConversationStatusValue = Types.ConversationStatusValue;
  export type CreateConversationStatus = Types.CreateConversationStatus;
  export type ThreadStatus = Types.ThreadStatus;
  export type ThreadState = Types.ThreadState;
  export type ConversationSortField = Types.ConversationSortField;
  export type SortOrder = Types.SortOrder;
  export type CustomFieldFilter = Types.CustomFieldFilter;
  export type ListConversationsParams = Types.ListConversationsParams;
  export type SearchConversationsParams = Types.SearchConversationsParams;
  export type ListCustomersParams = Types.ListCustomersParams;
  export type SearchCustomersParams = Types.SearchCustomersParams;
  export type ListThreadsParams = Types.ListThreadsParams;
  export type ListSystemUsersParams = Types.ListSystemUsersParams;
  export type SearchQueryParams = Types.SearchQueryParams;
  export type QueryParams = Types.QueryParams;
  export type ListParamsForResource<R extends string> =
    Types.ListParamsForResource<R>;
  export type HalLink = Types.HalLink;
  export type HalLinks = Types.HalLinks;
  export type PageMetadata = Types.PageMetadata;
  export type PaginatedResponse<T = any> = Types.PaginatedResponse<T>;
  export type PaginationOptions = Types.PaginationOptions;
  export type GetConversationOptions = Types.GetConversationOptions;
  export type GetConversationThreadsOptions = Types.GetConversationThreadsOptions;
  export type ThreadAttachment = Types.ThreadAttachment;
  export type AddNoteOptions = Types.AddNoteOptions;
  export type ReplyCustomer = Types.ReplyCustomer;
  export type ReplyPayload = Types.ReplyPayload;
  export type ConversationCustomer = Types.ConversationCustomer;
  export type ConversationCustomField = Types.ConversationCustomField;
  export type CreateThreadType = Types.CreateThreadType;
  export type CreateConversationThread = Types.CreateConversationThread;
  export type CreateConversationPayload = Types.CreateConversationPayload;
  export type UpdateConversationPayload = Types.UpdateConversationPayload;
  export type ConversationPerson = Types.ConversationPerson;
  export type ConversationSource = Types.ConversationSource;
  export type ConversationSourceType = Types.ConversationSourceType;
  export type ConversationTag = Types.ConversationTag;
  export type ThreadAttachmentMetadata = Types.ThreadAttachmentMetadata;
  export type ThreadActionEntities = Types.ThreadActionEntities;
  export type ConversationThreadAction = Types.ConversationThreadAction;
  export type ConversationThread = Types.ConversationThread;
  export type ConversationMergeEvent = Types.ConversationMergeEvent;
  export type Conversation = Types.Conversation;
  export type ConversationWithThreads = Types.ConversationWithThreads;
  export type Customer = Types.Customer;
  export type CustomerAddress = Types.CustomerAddress;
  export type User = Types.User;
  export type SystemUser = Types.SystemUser;
  export type Mailbox = Types.Mailbox;
  export type HelpScoutValidationErrorCode = Types.HelpScoutValidationErrorCode;
  export type HelpScoutApiErrorDetail = Types.HelpScoutApiErrorDetail;
  export type HelpScoutApiErrorResponse = Types.HelpScoutApiErrorResponse;
}

export { HelpScoutApiError, HelpScoutValidationError, MAX_SEARCH_QUERY_LENGTH };

export type {
  HttpMethod,
  ApiVersion,
  ApiCredentials,
  ClientOptions,
  OptionsParams,
  ApiRequestOptions,
  ApiAuthTokenResponse,
  ApiAuthTokens,
  AccessToken,
  SuccessCallback,
  SearchResource,
  ConversationStatus,
  ConversationStatusValue,
  CreateConversationStatus,
  ThreadStatus,
  ThreadState,
  ConversationSortField,
  SortOrder,
  CustomFieldFilter,
  ListConversationsParams,
  SearchConversationsParams,
  ListCustomersParams,
  SearchCustomersParams,
  ListThreadsParams,
  ListSystemUsersParams,
  SearchQueryParams,
  QueryParams,
  ListParamsForResource,
  HalLink,
  HalLinks,
  PageMetadata,
  PaginatedResponse,
  PaginationOptions,
  GetConversationOptions,
  GetConversationThreadsOptions,
  ThreadAttachment,
  AddNoteOptions,
  ReplyCustomer,
  ReplyPayload,
  ConversationCustomer,
  ConversationCustomField,
  CreateThreadType,
  CreateConversationThread,
  CreateConversationPayload,
  UpdateConversationPayload,
  ConversationPerson,
  ConversationSource,
  ConversationSourceType,
  ConversationTag,
  ThreadAttachmentMetadata,
  ThreadActionEntities,
  ConversationThreadAction,
  ConversationThread,
  ConversationMergeEvent,
  Conversation,
  ConversationWithThreads,
  Customer,
  CustomerAddress,
  User,
  SystemUser,
  Mailbox,
  HelpScoutValidationErrorCode,
  HelpScoutApiErrorDetail,
  HelpScoutApiErrorResponse,
} from "./types";

export default HelpScoutClient;
