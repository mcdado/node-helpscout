export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

export type ApiVersion = "v2" | "v3";

export interface ApiCredentials {
  clientId: string;
  clientSecret: string;
}

export interface ClientOptions {
  baseUrl: string;
  baseUrlV3: string;
  rateLimit: number;
  /** Request timeout in milliseconds applied to API and OAuth2 requests. */
  timeout: number;
  /** Maximum retry attempts for 429 rate limits, and for 5xx / transient network errors on idempotent requests (GET/HEAD/OPTIONS/PUT/DELETE). */
  maxRetries: number;
  /** When true, preserves raw error details (rejectedValue, source, raw response data, and AxiosError cause) for debugging. Defaults to false (PII-safe). */
  includeErrorDetails: boolean;
}

export interface OptionsParams {
  baseUrl?: string;
  baseUrlV3?: string;
  rateLimit?: number;
  /** Request timeout in milliseconds applied to API and OAuth2 requests (default: 30000). */
  timeout?: number;
  /** Maximum retry attempts for 429 rate limits, and for 5xx / transient network errors on idempotent requests (default: 3). */
  maxRetries?: number;
  /** Opt in to preserving raw Help Scout error details (rejectedValue, source, raw response data, and AxiosError cause) for debugging (default: false). */
  includeErrorDetails?: boolean;
}

export interface ApiRequestOptions {
  /** Target API version for relative URLs ("v2" uses options.baseUrl, "v3" uses options.baseUrlV3). */
  version?: ApiVersion;
  /** Explicit base URL override for relative URLs. Takes precedence over version. */
  baseUrl?: string;
  /** Optional per-request timeout override in milliseconds. */
  timeout?: number;
}

export interface ApiAuthTokenResponse {
  refresh_token: string;
  token_type: string;
  access_token: string;
  expires_in: number;
}

export interface ApiAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface AccessToken {
  expiresAt: number;
}

export type SuccessCallback<T> = (result: T) => void;

export type SearchResource = "conversations" | "customers";

export type ConversationStatus =
  | "active"
  | "pending"
  | "closed"
  | "spam"
  | "open"
  | "all";

export type ThreadStatus =
  | "active"
  | "closed"
  | "inbox_predefined"
  | "open"
  | "pending"
  | "spam";

export type ConversationSortField =
  | "createdAt"
  | "modifiedAt"
  | "waitingSince"
  | "number";

export type SortOrder = "asc" | "desc";

export interface ListConversationsParams {
  inboxId?: number | string | Array<number | string>;
  contactId?: number | string | Array<number | string>;
  assignedId?: number | string;
  status?: ConversationStatus | ConversationStatus[] | string;
  tag?: string | string[];
  email?: string;
  number?: number | string;
  viewId?: string;
  embed?: "threads";
  sortField?: ConversationSortField;
  sortOrder?: SortOrder;
  /** Filter conversations created after this ISO-8601 timestamp. */
  createdSince?: string;
  /** Filter conversations modified after this ISO-8601 timestamp. */
  modifiedSince?: string;
  /** Filter by custom field IDs (`fieldId:value`). Requires a single `inboxId`. */
  customFieldsByIds?: string | string[];
  cursor?: string;
  /** @deprecated Removed in v3. Use `search("conversations", query, ...)` instead. */
  query?: never;
  /** @deprecated Removed in v3. Use `inboxId` instead. */
  mailbox?: never;
  /** @deprecated Removed in v3. Use `assignedId` instead. */
  assigned_to?: never;
  /** @deprecated Removed in v3. Filter by `viewId`, `status`, or `inboxId` instead. */
  folder?: never;
  /** @deprecated Removed in v3. Use `cursor`, `listPage()`, `fetchNextPage()`, or `listAll()` instead. */
  page?: never;
  [key: string]: any;
}

export interface SearchConversationsParams {
  cursor?: string;
  embed?: "threads";
  sortField?: ConversationSortField;
  sortOrder?: SortOrder;
  [key: string]: any;
}

export interface ListCustomersParams {
  firstName?: string;
  lastName?: string;
  email?: string;
  createdSince?: string;
  modifiedSince?: string;
  cursor?: string;
  /** @deprecated Removed in v3. Use `search("customers", query, ...)` instead. */
  query?: never;
  /** @deprecated Removed in v3. Mailbox filtering is no longer supported on List Customers v3. */
  mailbox?: never;
  /** @deprecated Removed in v3. Not supported on List Customers v3. */
  assigned_to?: never;
  /** @deprecated Removed in v3. Not supported on List Customers v3. */
  folder?: never;
  /** @deprecated Removed in v3. Use `cursor`, `listPage()`, `fetchNextPage()`, or `listAll()` instead. */
  page?: never;
  [key: string]: any;
}

export interface SearchCustomersParams {
  cursor?: string;
  [key: string]: any;
}

export interface ListThreadsParams {
  page?: number;
  [key: string]: any;
}

export type SearchQueryParams =
  | SearchConversationsParams
  | SearchCustomersParams;

export type QueryParams =
  | ListConversationsParams
  | ListCustomersParams
  | ListThreadsParams
  | Record<string, any>;

export type ListParamsForResource<R extends string> = R extends "conversations"
  ? ListConversationsParams
  : R extends "customers"
    ? ListCustomersParams
    : QueryParams;

export interface HalLink {
  href: string;
}

export interface HalLinks {
  self?: HalLink;
  first?: HalLink;
  prev?: HalLink;
  next?: HalLink;
  last?: HalLink;
  [key: string]: HalLink | undefined;
}

export interface PageMetadata {
  size: number;
  totalElements: number;
  totalPages: number;
  number: number;
}

export interface PaginatedResponse<T = any> {
  items: T[];
  nextCursor?: string;
  nextUrl?: string;
  hasMore: boolean;
  links: HalLinks;
  page?: PageMetadata;
}

export interface PaginationOptions {
  /** Maximum number of pages to fetch before stopping. */
  maxPages?: number;
  /** Optional delay in milliseconds between consecutive page requests. */
  delayMs?: number;
}

export interface ThreadAttachment {
  fileName: string;
  mimeType: string;
  /** Base64-encoded file content. */
  data: string;
}

export interface AddNoteOptions {
  user?: number;
  attachments?: ThreadAttachment[];
  imported?: boolean;
  createdAt?: string;
  status?: ThreadStatus;
  [key: string]: any;
}

export interface ReplyCustomer {
  id?: number;
  email?: string;
  [key: string]: any;
}

export interface ReplyPayload {
  text: string;
  customer: ReplyCustomer;
  user?: number;
  draft?: boolean;
  imported?: boolean;
  createdAt?: string;
  status?: ThreadStatus;
  assignTo?: number;
  cc?: string[];
  bcc?: string[];
  attachments?: ThreadAttachment[];
  [key: string]: any;
}

/** Stable identifiers for input checks performed locally by the SDK. */
export type HelpScoutValidationErrorCode =
  | "QUERY_TOO_LONG"
  | "EMPTY_QUERY"
  | "UNSUPPORTED_SEARCH_RESOURCE"
  | "UNSUPPORTED_PARAMETER"
  | "INVALID_CONVERSATION_NUMBER"
  | "INVALID_RESOURCE_ID"
  | "MISSING_CREDENTIALS";

export interface HelpScoutApiErrorDetail {
  path?: string;
  message?: string;
  /** Preserved only when `includeErrorDetails: true` is configured on the client. */
  rejectedValue?: any;
  /** Preserved only when `includeErrorDetails: true` is configured on the client. */
  source?: string;
}

export interface HelpScoutApiErrorResponse {
  status: number;
  statusText: string;
  headers: any;
  data: any;
}
