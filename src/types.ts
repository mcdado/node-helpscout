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

export type CreateConversationStatus = "active" | "pending" | "closed";

/** A concrete status on a conversation, a thread or a status update. */
export type ConversationStatusValue = CreateConversationStatus | "spam";

/** List filters also accept groups of statuses. */
export type ConversationStatus = ConversationStatusValue | "open" | "all";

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

interface ConversationQueryOptions {
  cursor?: string;
  embed?: "threads";
  sortField?: ConversationSortField;
  sortOrder?: SortOrder;
}

// IDs often arrive as strings from configuration or a URL, so their content is not checked.
type IdParam = number | string;
type IdFilter = IdParam | IdParam[];
// Arrays check each element. For joined strings, check the first and last values.
type Csv<T extends string> = `${T},${T}` | `${T},${string},${T}`;
export type CustomFieldFilter = `${number}:${string}`;

interface ConversationFilters extends ConversationQueryOptions {
  contactId?: IdFilter;
  assignedId?: IdParam;
  status?: ConversationStatus | ConversationStatus[] | Csv<ConversationStatus>;
  tag?: string | string[];
  email?: string;
  number?: IdParam;
  viewId?: string;
  /** Filter conversations created after this ISO-8601 timestamp. */
  createdSince?: string;
  /** Filter conversations modified after this ISO-8601 timestamp. */
  modifiedSince?: string;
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
}

interface CustomerFilters {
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
}

// Reject filters belonging to another endpoint even on variables and spreads
// that share an otherwise valid field such as cursor.
type QueryKey =
  | keyof ConversationFilters
  | keyof CustomerFilters
  | "inboxId"
  | "customFieldsByIds";
type OnlyParams<P> = P & { [K in Exclude<QueryKey, keyof P>]?: never };

/** Custom field IDs are scoped to exactly one inbox. */
type InboxFilter =
  | { inboxId?: IdFilter; customFieldsByIds?: never }
  | {
      inboxId: IdParam | [IdParam];
      customFieldsByIds: CustomFieldFilter | CustomFieldFilter[];
    };

export type ListConversationsParams = OnlyParams<ConversationFilters & InboxFilter>;
export type ListCustomersParams = OnlyParams<CustomerFilters>;
export type SearchConversationsParams = OnlyParams<ConversationQueryOptions>;
export type SearchCustomersParams = OnlyParams<{ cursor?: string }>;
type PageParams = OnlyParams<{ page?: number }>;
export type ListThreadsParams = PageParams;
export type ListSystemUsersParams = PageParams;

export type SearchQueryParams =
  | SearchConversationsParams
  | SearchCustomersParams;

/** Generic parameters for other resources, including v2 sub-resources. */
export type QueryParams = Record<string, any>;

// Match the slashes and ECMAScript whitespace stripped by requireResourceName().
type ResourcePadding =
  | "/" | " " | "\t" | "\n" | "\r" | "\v" | "\f" | "\u00a0" | "\ufeff"
  | "\u1680" | "\u2000" | "\u2001" | "\u2002" | "\u2003" | "\u2004" | "\u2005"
  | "\u2006" | "\u2007" | "\u2008" | "\u2009" | "\u200a" | "\u2028" | "\u2029"
  | "\u202f" | "\u205f" | "\u3000";

export type NormalizedResource<R extends string> =
  R extends `${ResourcePadding}${infer Path}`
    ? NormalizedResource<Path>
    : R extends `${infer Path}${ResourcePadding}`
      ? NormalizedResource<Path>
      : R;

interface ListParams {
  conversations: ListConversationsParams;
  customers: ListCustomersParams;
  "system-users": ListSystemUsersParams;
  "conversations/search": OnlyParams<ConversationQueryOptions & { query: string }>;
  "customers/search": OnlyParams<{ query: string; cursor?: string }>;
}

export type ListParamsForResource<R extends string> =
  NormalizedResource<R> extends `customers/${string}/address`
    ? never
    : NormalizedResource<R> extends keyof ListParams
      ? ListParams[NormalizedResource<R>]
      : NormalizedResource<R> extends `conversations/${string}/threads`
        ? ListThreadsParams
        : QueryParams;

// Apply the same rules to a split path as to a direct list request.
export type ChildListParams<R extends string, Parent extends string> =
  ListParamsForResource<`${NormalizedResource<Parent>}/${string}/${NormalizedResource<R>}`>;

export interface HalLink {
  href: string;
  /** True when href is a URI template, as on a page-number link. */
  templated?: boolean;
}

export interface HalLinks {
  self?: HalLink;
  first?: HalLink;
  prev?: HalLink;
  previous?: HalLink;
  next?: HalLink;
  last?: HalLink;
  page?: HalLink;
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

export interface GetConversationOptions {
  /** Include threads in the conversation response. */
  embed?: "threads";
}

export interface GetConversationThreadsOptions extends PaginationOptions {
  /** On a first-page 404, resolve the conversation and retry only if its ID changed. */
  resolveMerged?: boolean;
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

/** Help Scout looks up the customer by ID first, then by email if no ID is given. */
export type ConversationCustomer = (
  | { id: number; email?: string }
  | { email: string; id?: number }
) & {
  firstName?: string;
  lastName?: string;
  phone?: string;
  photoUrl?: string;
  jobTitle?: string;
  photoType?:
    | "unknown"
    | "gravatar"
    | "twitter"
    | "facebook"
    | "googleprofile"
    | "googleplus"
    | "linkedin"
    | "instagram";
  background?: string;
  location?: string;
  /** @deprecated Use organizationId instead. */
  organization?: string;
  organizationId?: number;
  gender?: "male" | "female" | "unknown";
  age?: string;
  conversationCount?: number;
};

export interface ConversationCustomField {
  id: number;
  value: string;
}

// Pick named fields to leave the standalone helpers' open index signatures out.
type ThreadContent = Pick<
  ReplyPayload,
  "text" | "attachments" | "imported" | "createdAt"
>;
type ThreadOptions = Pick<ReplyPayload, "cc" | "bcc" | "draft"> &
  Pick<AddNoteOptions, "user" | "status"> & {
    customer: ConversationCustomer;
    assignTo?: number | null;
  };

// Forbid incompatible options even when the thread comes from a variable or spread.
type ThreadVariant<Kind extends string, Allowed extends keyof ThreadOptions> =
  ThreadContent & { type: Kind } & Pick<ThreadOptions, Allowed> & {
    [Key in Exclude<keyof ThreadOptions, Allowed>]?: never;
  };

export type CreateConversationThread =
  | ThreadVariant<"customer", "customer" | "cc" | "bcc">
  | ThreadVariant<"reply", keyof ThreadOptions>
  | ThreadVariant<"note", "user" | "status">
  | ThreadVariant<"chat", "customer">
  | ThreadVariant<"phone", "customer" | "draft">;

export type CreateThreadType = CreateConversationThread["type"];

/** Request body for POST /v2/conversations. */
export interface CreateConversationPayload {
  subject: string;
  customer: ConversationCustomer;
  mailboxId: number;
  type: "email" | "chat" | "phone";
  status: CreateConversationStatus;
  /**
   * Help Scout accepts 1 to 100 threads and requires at least one non-note thread, in any position.
   * Arrays can be built at runtime. createConversation() rejects an empty array before authentication.
   */
  threads: CreateConversationThread[];
  /** Omit to use inbox settings, or pass null to leave the conversation unassigned. */
  assignTo?: number | null;
  user?: number;
  autoReply?: boolean;
  imported?: boolean;
  createdAt?: string;
  /** ISO 8601 timestamp for imported conversations. */
  closedAt?: string;
  tags?: string[];
  fields?: ConversationCustomField[];
}

/** A single patch operation for PATCH /v2/conversations/{id}. */
export type UpdateConversationPayload =
  | { op: "replace"; path: "/subject"; value: string }
  | { op: "replace"; path: "/primaryCustomer.id"; value: number }
  | { op: "replace"; path: "/draft"; value: boolean }
  | { op: "move"; path: "/mailboxId"; value: number }
  | { op: "replace"; path: "/status"; value: ConversationStatusValue }
  | { op: "replace"; path: "/assignTo"; value: number }
  | { op: "remove"; path: "/assignTo"; value?: never };

/** A person or team embedded in a conversation or thread. Some summaries omit type. */
export interface ConversationPerson {
  id: number;
  type?: "customer" | "user" | "team" | "system_user";
  first?: string;
  last?: string;
  email?: string;
  photoUrl?: string;
}

/** Source types documented for Get Conversation and List Threads in v3. */
export type ConversationSourceType =
  | "api"
  | "beacon"
  | "channel"
  | "chat"
  | "consumer"
  | "coreapi"
  | "csv"
  | "cvs"
  | "desk"
  | "docs"
  | "email"
  | "emailfwd"
  | "heymarket"
  | "internal"
  | "jira"
  | "manual"
  | "mobile"
  | "notification"
  | "orchestration"
  | "support"
  | "unknown"
  | "uservoice"
  | "web"
  | "workflows"
  | "zendesk";

export interface ConversationSource {
  /** Open to values Help Scout adds after this list was written. */
  type: ConversationSourceType | (string & {});
  via: "user" | "customer";
}

/** Attachment metadata returned by Help Scout. Use ThreadAttachment for uploads. */
export interface ThreadAttachmentMetadata {
  id: number;
  filename: string;
  mimeType: string;
  state: "valid" | "virus";
  width?: number;
  height?: number;
  size?: number;
  _links?: HalLinks & { data?: HalLink; download?: HalLink };
}

/** Entity IDs reported by thread actions. Other keys depend on the action. */
export interface ThreadActionEntities {
  workflow?: number;
  user?: number;
  inbox?: number;
  /** ID of the conversation merged into the current one. */
  originalConversation?: number;
  [key: string]: unknown;
}

/** Help Scout also sets the "merged" action on threads moved by a merge. */
export interface ConversationThreadAction {
  type: string;
  text?: string;
  associatedEntities?: ThreadActionEntities;
}

export type ThreadState = "bounced" | "draft" | "hidden" | "published" | "review";

interface ConversationThreadBase {
  id: number;
  state?: ThreadState;
  body?: string;
  action?: ConversationThreadAction;
  source?: ConversationSource;
  customer?: ConversationPerson;
  createdBy?: ConversationPerson;
  assignedTo?: ConversationPerson | null;
  savedReplyId?: number;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  createdAt: string;
  openedAt?: string;
  linkedConversationId?: string;
  rating?: {
    customerId: number;
    rating: "great" | "not_good" | "okay";
    comments?: string;
  };
  scheduled?: {
    scheduledBy: number;
    sendAsId?: number;
    createdAt: string;
    scheduledFor: string;
    unscheduleOnCustomerReply: boolean;
  };
  _embedded?: { attachments?: ThreadAttachmentMetadata[] };
  _links?: HalLinks;
}

/** A v3 thread. Conversation events can omit status, state and body. */
export type ConversationThread = ConversationThreadBase & (
  | { type: "lineitem"; status?: ConversationStatusValue }
  | {
      type:
        | "beaconchat"
        | "chat"
        | "customer"
        | "forwardchild"
        | "forwardparent"
        | "message"
        | "note"
        | "phone";
      status: ConversationStatusValue;
    }
);

/** A merge event with a known source ID, as identified by isConversationMergeEvent(). */
export type ConversationMergeEvent = ConversationThread & {
  type: "lineitem";
  action: {
    type: "merged";
    associatedEntities: { originalConversation: number };
  };
};

interface TagStyle {
  background: { fill: string };
  text: { fill: string };
}

export interface ConversationTag {
  id: number;
  tag: string;
  /** @deprecated Use styles.default.background.fill when available. */
  color: string;
  styles?: { default: TagStyle; dark?: TagStyle };
}

/** A conversation returned by the v3 get, list and search endpoints. */
export interface Conversation {
  id: number;
  number: number;
  /** Published thread count, excluding notes. */
  threads: number;
  type:
    | CreateConversationPayload["type"]
    | "sms"
    | "messenger"
    | "instagram"
    | "whatsapp"
    | "slack"
    | "ai-answers";
  mailboxId: number;
  folderId?: number;
  status: ConversationStatusValue;
  state: "deleted" | "draft" | "published";
  subject: string;
  preview?: string;
  primaryCustomer?: ConversationPerson;
  assignee?: ConversationPerson | null;
  createdBy?: ConversationPerson;
  createdAt: string;
  closedBy?: number;
  closedByUser?: ConversationPerson;
  closedAt?: string;
  userUpdatedAt?: string;
  customerWaitingSince?: { time: string; friendly: string };
  source?: ConversationSource;
  tags?: ConversationTag[];
  cc?: string[];
  bcc?: string[];
  customFields?: Array<ConversationCustomField & {
    name: string;
    text: string;
    systemType?: "topic" | "sentiment";
  }>;
  snooze?: {
    snoozedBy: number;
    snoozedUntil: string;
    unsnoozeOnCustomerReply: boolean;
  };
  nextEvent?: {
    time: string;
    eventType: "snooze" | "scheduled";
    userId: number;
    cancelOnCustomerReply: boolean;
  };
  _embedded?: { threads?: ConversationThread[] };
  _links?: HalLinks;
}

/** A conversation retrieved with embed=threads. */
export interface ConversationWithThreads extends Conversation {
  _embedded: { threads: ConversationThread[] };
}

interface CustomerContact {
  id: number;
  value: string;
  type: string;
  _links?: HalLinks;
}

/** Single address returned by GET /v2/customers/{id}/address or embedded in a customer. */
export interface CustomerAddress {
  lines?: string[];
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
  _links?: HalLinks;
}

/** Directory entry returned by v3 List/Search Customers and v2 Get Customer. */
export interface Customer
  extends Omit<ConversationCustomer, "id" | "email" | "gender" | "phone"> {
  id: number;
  createdAt: string;
  updatedAt: string;
  draft?: boolean;
  /** Responses can use title case even though the request values are lowercase. */
  gender?: string;
  _links?: HalLinks;
  _embedded?: {
    emails?: CustomerContact[];
    phones?: CustomerContact[];
    chats?: CustomerContact[];
    social_profiles?: CustomerContact[];
    websites?: Array<Omit<CustomerContact, "type">>;
    address?: CustomerAddress;
    properties?: Array<{
      slug: string;
      name: string;
      type: "date" | "dropdown" | "number" | "text" | "url";
      value?: string;
      text?: string;
      source?: { name?: string; [key: string]: unknown };
    }>;
  };
}

/** A Help Scout user returned by /v2/users. */
export interface User {
  id: number;
  type: "user" | "team";
  firstName: string;
  lastName: string;
  email: string;
  role: "owner" | "admin" | "user" | "light user";
  timezone: string;
  createdAt: string;
  updatedAt: string;
  lastVisit?: string | null;
  photoUrl?: string;
  initials?: string;
  mention?: string;
  jobTitle?: string;
  phone?: string;
  alternateEmails?: string[];
  _links?: HalLinks;
}

/** A system user returned by the v3 list and detail endpoints. */
export interface SystemUser {
  id: number;
  type: "system_user";
  firstName: string;
  lastName: string;
  initials: string;
  timezone: string;
  role: string;
  createdAt: string;
  updatedAt: string;
  email?: string;
  mention?: string;
  photoUrl?: string;
  _links?: HalLinks;
}

/** An inbox returned by /v2/mailboxes. */
export interface Mailbox {
  id: number;
  name: string;
  slug: string;
  email: string;
  createdAt: string;
  updatedAt: string;
  _links?: HalLinks;
}

/** Stable identifiers for input checks performed locally by the SDK. */
export type HelpScoutValidationErrorCode =
  | "QUERY_TOO_LONG"
  | "EMPTY_QUERY"
  | "UNSUPPORTED_SEARCH_RESOURCE"
  | "UNSUPPORTED_PARAMETER"
  | "INVALID_CONVERSATION_NUMBER"
  | "INVALID_CONVERSATION_THREADS"
  | "INVALID_RESOURCE_ID"
  | "MISSING_CREDENTIALS"
  | "FOREIGN_ORIGIN";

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
