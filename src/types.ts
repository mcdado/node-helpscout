export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";

export interface ApiCredentials {
  clientId: string;
  clientSecret: string;
}

export interface ClientOptions {
  baseUrl: string;
  baseUrlV3: string;
  rateLimit: number;
}

export interface OptionsParams {
  baseUrl?: string;
  baseUrlV3?: string;
  rateLimit?: number;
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
