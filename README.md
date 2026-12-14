# Help Scout Mailbox API Client - Node.js

[![publish node package to npm](https://github.com/mcdado/node-helpscout/actions/workflows/publish_on_release.yml/badge.svg)](https://github.com/mcdado/node-helpscout/actions/workflows/publish_on_release.yml)

## About this Module

This module was built to make using [Help Scout's Mailbox (Inbox) API](https://developer.helpscout.com/mailbox-api/)
endpoints as easy as possible, automatically routing supported resources to **v3 endpoints** while keeping all other
endpoints on **v2**.

It contains wrappers around each type of endpoint (Create, List, Search, Get, Update, Delete, etc.) to manage
authentication, cursor-based and page-based pagination, rate-limit retries, and error handling.

This module supports the Client Credentials Flow authentication method which is suited for apps you can create and
manage, ideally suited for internal projects.

_Disclaimer: This module is not in any way affiliated to or supported by Help Scout Inc._
_It's an open-source act of love to get to the fun part of writing code faster._

## Installation

```sh
$ npm install node-helpscout
```

## Upgrading from 2.x to 3.0

Version 3.0.0 uses [Help Scout API v3](#api-v3-endpoint-routing) to list and search conversations
and customers, fetch conversations and their threads, and read system users. Authentication and writes
still use v2. New [typed helpers](#business-helpers) let you create and update conversations, resolve
merged IDs and work with attachments.

| In 2.x | How to upgrade |
| --- | --- |
| [List filters](#notable-v2--v3-parameter-changes) | For conversations, rename `mailbox` to `inboxId` and `assigned_to` to `assignedId`. Replace `folder` with a view, status or inbox filter. Remove `mailbox` from customer lists. |
| `query` on conversation or customer lists | Pass the expression to [`search()`](#search-searchpage-and-searchall), for example `client.search("conversations", "status:active")`. |
| `page` on conversation or customer lists | Use `listPage()` and `fetchNextPage()` to follow cursors, or `listAll()` to collect all pages. |
| Empty or incomplete [parent arguments](#parent-resources) | Omit both for top-level requests. For nested requests, pass the name and a valid [resource ID](#resource-ids). |
| IDs from [`create()`](#create) or `addNoteToConversation()` | Expect a string or `undefined`. [`createConversation()`](#createconversation) also checks `Location` and returns a number or `undefined`. |
| `AxiosError` checks for HTTP responses | Catch [`HelpScoutApiError`](#error-handling) and read `.status`. Check `HelpScoutValidationError.code` for invalid input. Transport failures still propagate separately. |
| Custom API URLs or retry logic | Set [`baseUrl` and `baseUrlV3`](#client-options) on the client to allow those origins. The defaults are a 30-second timeout and up to three retries for eligible failures. |

## Initialization

**Create an OAuth2 Application**
First things first, [create an OAuth2 Application](https://developer.helpscout.com/mailbox-api/overview/authentication/#oauth2-application)
under your profile in Help Scout. We won't be using the OAuth flow so the redirect URL is not needed to use this module.

**Import the Module and Create a Client**
All API Methods are made available via a Help Scout _Client_. Once you create your OAuth2 application, we'll use the
App Id and Secret provided to authenticate your API Calls.

```js
const {
  default: HelpScoutClient,
  HelpScoutApiError,
  HelpScoutValidationError,
  MAX_SEARCH_QUERY_LENGTH,
} = require("node-helpscout");

const client = new HelpScoutClient({
  clientId: process.env.HELPSCOUT_CLIENT_ID,
  clientSecret: process.env.HELPSCOUT_CLIENT_SECRET,
});
```

When compiling TypeScript to CommonJS, import the client directly.

```ts
import HelpScoutClient, {
  HelpScoutApiError,
  HelpScoutValidationError,
  MAX_SEARCH_QUERY_LENGTH,
  type HelpScoutValidationErrorCode,
  type PaginatedResponse,
  type ListConversationsParams,
} from "node-helpscout";

const client = new HelpScoutClient({
  clientId: process.env.HELPSCOUT_CLIENT_ID!,
  clientSecret: process.env.HELPSCOUT_CLIENT_SECRET!,
});
```

In native Node.js ES modules, the default import is the CommonJS exports object.

```js
import helpScout from "node-helpscout";
const { default: HelpScoutClient, HelpScoutApiError, HelpScoutValidationError } = helpScout;
```

### Client Options

An optional second argument lets you customize base URLs, rate-limit / backoff delay, request timeout, and retry count:

```ts
const client = new HelpScoutClient(
  { clientId, clientSecret },
  {
    baseUrl: "https://api.helpscout.net/v2/", // defaults to v2
    baseUrlV3: "https://api.helpscout.net/v3/", // derived automatically if baseUrl ends with /v2/
    rateLimit: 200, // base ms delay for exponential backoff & fallback when Retry-After is absent
    timeout: 30000, // request timeout in ms (applied to API and OAuth2 token requests)
    maxRetries: 3, // max retries for 429 (all methods) and 5xx / transient network errors on idempotent methods (GET/HEAD/OPTIONS/PUT/DELETE)
    includeErrorDetails: false, // opt in (true) to preserve rejectedValue, raw response data & raw AxiosError cause for debugging
  }
);
```

The client sends the Bearer token only to the HTTP or HTTPS origins (scheme, host and port) of
`baseUrl` and `baseUrlV3`. It rejects invalid URLs and requests to other origins with
`HelpScoutValidationError` code `FOREIGN_ORIGIN` before contacting the target. This applies to
`sendApiRequest()`, pagination links the client follows and direct `client.httpClient` calls.

The client disables automatic redirects in Node. It follows up to five `301 Moved Permanently`
responses for `GET` and `HEAD` requests when each destination is on a configured origin. This
supports merged conversations. It never follows redirects for the OAuth token request or for
writes. By default, an unfollowed redirect raises `HelpScoutApiError` with the original HTTP
status, including when a `301` points to another origin.

To use a proxy or a local test server, pass its URL to the constructor.

```js
const client = new HelpScoutClient(
  { clientId, clientSecret },
  { baseUrl: "http://127.0.0.1:4010/v2/" } // baseUrlV3 becomes http://127.0.0.1:4010/v3/
);
```

## Error Handling

### Local validation (`HelpScoutValidationError`)

The SDK checks request arguments before authentication and checks credentials before requesting a token.
Local failures extend `Error` and have no HTTP status. Use `instanceof HelpScoutValidationError` and
`err.code` (typed as `HelpScoutValidationErrorCode`) so your application can handle them without parsing messages.
The SDK omits input values from these errors even with `includeErrorDetails: true`.

| Code | `field` | When it occurs |
| --- | --- | --- |
| `QUERY_TOO_LONG` | `query` | A v3 search query exceeds `limit` (500). `actual` is the submitted string length. |
| `EMPTY_QUERY` | `query` | A search helper received a blank, missing, or non-string query. |
| `UNSUPPORTED_SEARCH_RESOURCE` | `resource` | A search helper received a resource other than `conversations` or `customers`. |
| `UNSUPPORTED_PARAMETER` | First removed parameter, `baseUrl`, `resource`, `parentResource` or `subResource` | A v3 list call used removed v2 parameters, `sendApiRequest()` received the removed `requestOptions.baseUrl`, a resource name was blank or read as URL syntax, or a parent or sub-resource name was invalid or missing for a supplied ID. The message lists removed parameters in SDK validation order. |
| `INVALID_CONVERSATION_NUMBER` | `number` | `getConversationByNumber()` requires a positive integer. |
| `INVALID_CONVERSATION_THREADS` | `threads` | `createConversation()` requires a non-empty array of threads. |
| `INVALID_RESOURCE_ID` | `resourceId`, `subResourceId`, `parentResourceId`, `conversationId`, `threadId` or `attachmentId` | A required ID is missing or fails the [resource ID checks](#resource-ids). `getConversation()`, `resolveConversationId()`, `getConversationThreads()`, `updateConversation()` and `uploadThreadAttachment()` require positive integer IDs as numbers or decimal strings. |
| `MISSING_CREDENTIALS` | `clientId` or `clientSecret` | A required OAuth credential is missing. |
| `FOREIGN_ORIGIN` | `url` | A request URL or pagination link is invalid or resolves outside the configured origins. The client omits the URL from the error and sends no request to that target. |

Use the exported limit to check the complete query before sending it. The SDK measures JavaScript
string length before URL encoding. A query exactly at the limit is valid.

```js
/** Check a query assembled from one or more search terms. */
function fitsSearchLimit(query) {
  return query.length <= MAX_SEARCH_QUERY_LENGTH;
}
```

In Express, register error middleware after your routes. This example maps invalid request arguments
to HTTP 400 and upstream HTTP errors to 502. It passes missing server credentials, network failures,
and unexpected errors to the application's next error handler.

```js
/** Handle errors passed to next(err) by the application's Help Scout routes. */
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  if (err instanceof HelpScoutValidationError) {
    if (err.code === "MISSING_CREDENTIALS") return next(err);
    const { code, field, limit, actual } = err;
    return res.status(400).json({ code, field, limit, actual });
  }
  if (err instanceof HelpScoutApiError) {
    console.error("Help Scout HTTP error", err.status, err.logRef);
    return res.status(502).json({ error: "Help Scout request failed" });
  }
  return next(err);
});
```

### Help Scout HTTP responses (`HelpScoutApiError`)

In v3.0.0+, Help Scout HTTP errors are wrapped in an exported `HelpScoutApiError` instead of leaking raw `AxiosError` objects:

- **`status`**: HTTP status code from Help Scout (e.g., `400`, `401`, `404`, `429`, `500`).
- **`message`**: Human-readable error message from Help Scout's response body.
- **`logRef`**: Help Scout error UUID reference (when present) for support troubleshooting.
- **`_embedded.errors`**: Array of `{ path, message }` validation details with `rejectedValue` **stripped by default** so customer PII never leaks into logs or error trackers.
- **`response` / `cause`**: Accessible on the error instance as non-enumerable properties (excluded from `JSON.stringify(err)`). By default (`includeErrorDetails: false`), `response.data._embedded.errors` also strips `rejectedValue` and `cause` is a scrubbed `Error` without request headers, credentials, or raw payloads so `console.error` / Rollbar / Sentry traversing `error.cause` cannot leak PII or Bearer tokens.
- **Opt-in debugging (`includeErrorDetails: true`)**: Pass `{ includeErrorDetails: true }` in `ClientOptions` when you want `rejectedValue` and `source` preserved on `_embedded.errors`, raw `response.data`, and the full original `AxiosError` attached on `err.cause`.

```ts
try {
  await client.get("conversations", 999999999);
} catch (err) {
  if (err instanceof HelpScoutApiError) {
    console.error(err.status, err.message, err.logRef, err._embedded.errors);
  }
  throw err;
}
```

## API v3 Endpoint Routing

Help Scout's Mailbox API selectively exposes performance-optimized **v3** endpoints alongside **v2** endpoints
(see the [Help Scout Mailbox API Changelog](https://developer.helpscout.com/mailbox-api/changelog/)).
`HelpScoutClient` automatically routes the following endpoints to `/v3/`:

| Endpoint | Method Call | Pagination |
| --- | --- | --- |
| [`GET /v3/customers`](https://developer.helpscout.com/mailbox-api/endpoints/customers/list-v3/) | `list("customers", params)` / `listPage(...)` / `listAll(...)` | Cursor (`cursor`, `_links.next`) |
| [`GET /v3/customers/search`](https://developer.helpscout.com/mailbox-api/endpoints/customers/search-v3/) | `search("customers", query, params)` / `searchPage(...)` / `searchAll(...)` | Cursor (`cursor`, `_links.next`) |
| [`GET /v3/conversations`](https://developer.helpscout.com/mailbox-api/endpoints/conversations/list-v3/) | `list("conversations", params)` / `listPage(...)` / `listAll(...)` | Cursor (`cursor`, `_links.next`) |
| [`GET /v3/conversations/search`](https://developer.helpscout.com/mailbox-api/endpoints/conversations/search-v3/) | `search("conversations", query, params)` / `searchPage(...)` / `searchAll(...)` | Cursor (`cursor`, `_links.next`) |
| `GET /v3/conversations/{id}` | `getConversation(id, options)`, `resolveConversationId(id)` or `get("conversations", id, embed)` | Single resource |
| `GET /v3/conversations/{id}/threads` | `getConversationThreads(id, options)`, `list("threads", params, "conversations", id)` or `get("conversations", id, undefined, "threads")` | Page (`page`, `_links.next`) |
| [`GET /v3/system-users`](https://developer.helpscout.com/mailbox-api/endpoints/system-users/list-system-users/) | `list("system-users", params)` / `listPage(...)` / `listAll(...)` | Page (`page`, `_links.next`) |
| [`GET /v3/system-users/{id}`](https://developer.helpscout.com/mailbox-api/endpoints/system-users/get-system-user/) | `get("system-users", id)` | Single resource |

All other endpoints — including OAuth2 (`/v2/oauth2/token`), mailboxes, views, folders, `GET /v2/customers/{id}`,
organization sub-resources (`/v2/organizations/{id}/customers` and `/conversations`), users, tags, webhooks,
and all `POST` / `PUT` / `PATCH` / `DELETE` mutations — continue using `/v2/`.

### Notable v2 → v3 Parameter Changes

- **List Conversations (v3):** Uses typed parameters only (`inboxId` instead of `mailbox`, `assignedId` instead of
  `assigned_to`, plus `contactId`, `status`, `tag`, `email`, `number`, `viewId`, `embed`, `sortField`, `sortOrder`,
  `createdSince`, `modifiedSince`, `customFieldsByIds` — which requires a single `inboxId` — and `cursor`).
  The legacy `query` and `folder` parameters (along with v2 names `mailbox`, `assigned_to`, and `page`) are rejected
  both at compile time (TypeScript `never`) and at runtime with a descriptive error — use `search("conversations", ...)`
  for query expressions.
- **List Customers (v3):** Uses exact, case-insensitive typed filters (`firstName`, `lastName`, `email`, `createdSince`,
  `modifiedSince`, `cursor`), always sorts newest-first by `createdAt`, and no longer supports mailbox filtering.
  Removed v2 params (`query`, `mailbox`, `assigned_to`, `folder`, `page`) are rejected both in TypeScript and at runtime.
  Use `search("customers", ...)` for complex queries (such as `OR` logic, phone numbers, or background notes).
- **Search Query Limit & Rate Limits:** Both `Search Conversations (v3)` and `Search Customers (v3)` enforce Help Scout's
  **500-character** query limit client-side and count as **2 requests** toward your API rate limit.
- **System Users & Merged Conversations:** `Get Conversation (v3)` and `List Threads (v3)` preserve `system_user` types on
  `createdBy` / `assignee` / `assignedTo`, and `get("conversations", id)` follows `301 Moved Permanently`
  redirects to configured origins for merged conversations.

## Testing

Use Node.js 22.12+ on the 22.x line or Node.js 24 to run Vitest 5. The release workflow checks
both versions before publishing once from Node.js 24.

The offline suite checks the public TypeScript declarations and runs the unit tests without Help Scout credentials.
It builds the package first, so both checks use the current sources.

```sh
$ npm run test:unit
```

To check the declarations alone, run `npm run test:types`. It also builds first.

The integration suite uses the live Help Scout API and creates, updates and deletes records.
Use a test account for `npm run test:integration` and `npm test`.

**Step 1:** Create a file called `.env` in the root directory of this project and add `HELPSCOUT_CLIENT_ID` and
`HELPSCOUT_CLIENT_SECRET` to provide your Client Id and Secret obtained above.

**Step 2:** Run the tests

```sh
# uses the existing build, so run `npm run build` after changing the sources:
$ npm run test:integration
# or build, then run the declaration checks with both the unit and integration suites:
$ npm test
```

## Features

This library returns **promises** to allow use of async/await. TypeScript **type definitions** are provided for all methods and v3 query parameters.

### Response types

Use the public response types with the generic methods. They describe the JSON returned by Help Scout and are
available through both named type imports and the client namespace.

```ts
import type { Conversation, Customer, Mailbox, SystemUser, User } from "node-helpscout";

const conversation = await client.get<Conversation>("conversations", 42, "threads");
const byNumber = await client.getConversationByNumber(1234);
const customers = await client.list<Customer>("customers", { lastName: "Example" });
const firstEmail = customers[0]?._embedded?.emails?.[0]?.value;
const users = await client.listAll<User>("users");
const systemUsers = await client.list<SystemUser>("system-users", { page: 1 });
const inboxes = await client.listAll<Mailbox>("mailboxes");
const author: HelpScoutClient.ConversationPerson | undefined = conversation.createdBy;
```

In [v3 conversations](https://developer.helpscout.com/mailbox-api/endpoints/conversations/get-v3/) and threads,
the people shown as authors and assignees are summaries. Their types can include `system_user` and `team`.
Both resources use `ConversationSource` for `source`. `ConversationSourceType` lists the documented
source types, and `source.type` also accepts any other string, so a value Help Scout adds later still
compiles. The [v3 thread states](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/list-v3/)
include `review`. The `underreview` spelling in the [v2 thread description](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/list/#thread-state)
is absent from the v3 enumeration. For [tag colors](https://developer.helpscout.com/mailbox-api/endpoints/tags/list/),
prefer `tag.styles?.default.background.fill` over the deprecated `tag.color`.

Use [`Customer`](https://developer.helpscout.com/mailbox-api/endpoints/customers/get/) for directory reads and
`ConversationCustomer` for the customer supplied when creating a conversation. A directory entry has no
`email` or `phone` field: read `_embedded.emails` and `_embedded.phones`.
The [User](https://developer.helpscout.com/mailbox-api/endpoints/users/get/) and
[Mailbox](https://developer.helpscout.com/mailbox-api/endpoints/inboxes/get/) types describe the v2 resources.
Use `SystemUser` for [List System Users](https://developer.helpscout.com/mailbox-api/endpoints/system-users/list-system-users/)
and [Get System User](https://developer.helpscout.com/mailbox-api/endpoints/system-users/get-system-user/).
These v3 records have `type: "system_user"` and can omit `email`, `mention` and `photoUrl`.

# HTTP Methods

## Parent resources

`create()`, `updatePut()`, `updatePatch()`, `delete()`, `list()`, `listPage()` and `listAll()` take
`parentResource` and `parentResourceId` together. Omit both for a top-level resource. For a nested
resource, pass a parent name and a non-blank string or finite number as its ID.

```js
await client.list("customers");                              // /v3/customers
await client.list("customers", undefined, "organizations", 7); // /v2/organizations/7/customers
await client.delete("emails", 7, "customers", 12);             // /v2/customers/12/emails/7
```

If you previously passed `"", ""`, omit both arguments. To pass pagination options to
`listAll()`, use `undefined` for both parent arguments.

```js
await client.listAll("customers", undefined, undefined, undefined, { maxPages: 2 });
```

Passing `"", ""`, `null, null` or an ID without a parent name raises `UNSUPPORTED_PARAMETER` on
`parentResource`. A parent name without a valid ID raises `INVALID_RESOURCE_ID` on `parentResourceId`.
The [routes without a final item ID](#resource-ids) still accept `""` for `resourceId`.

With strict null checks, TypeScript checks that the arguments are paired. It can also reject
empty string literals when it infers the parent arguments. Strings from variables and calls
with explicit type arguments still need runtime checks. The SDK validates the pair before
authentication, including names made up entirely of slashes or whitespace.

To forward both arguments from a TypeScript wrapper, use a rest tuple. Two independent
optional parameters could leave the pair incomplete.

```ts
const remove = (resource: string, id: number, ...parent: [] | [name: string, id: string | number]) =>
  client.delete(resource, id, ...parent);
```

## Resource IDs

The generic methods accept finite numbers and non-blank strings as IDs. Each ID must fit
in a single URL path segment. A value like `..` could otherwise direct a request to the
parent resource. The SDK trims surrounding whitespace and rejects `/`, `\`, `?`, `#` and
dot segments (`.`, `..` and their `%2e` variants) before authentication. Resource, parent and sub-resource
names follow the same rules, with inner slashes allowed for nested paths such as `customers/12/emails`.
A blank or unsafe `resource` raises `UNSUPPORTED_PARAMETER` on `resource` in `create()`, `updatePut()`,
`updatePatch()`, `delete()`, `get()` and the list methods. Pass query parameters as `queryParams`, not
inside the resource name.

These checks cover `resourceId`, `parentResourceId`, a supplied `subResourceId` in `get()` and
the IDs passed to `getAttachmentData()`, `addNoteToConversation()` and `addReplyToConversation()`.
In `get()`, an empty `subResourceId` still means the entire sub-resource.

Use `""` for `resourceId` on the following routes, which have no final item ID.

| Method | Route |
| --- | --- |
| [PUT](https://developer.helpscout.com/mailbox-api/endpoints/customers/address/update/), [DELETE](https://developer.helpscout.com/mailbox-api/endpoints/customers/address/delete/) | `customers/{id}/address` |
| [PATCH](https://developer.helpscout.com/mailbox-api/endpoints/properties/update/) | `customers/{id}/properties` |
| PUT | `conversations/{id}/` followed by [tags](https://developer.helpscout.com/mailbox-api/endpoints/conversations/tags/update/) or [fields](https://developer.helpscout.com/mailbox-api/endpoints/conversations/custom_fields/update/) |
| [PUT](https://developer.helpscout.com/mailbox-api/endpoints/conversations/snooze/update/), [DELETE](https://developer.helpscout.com/mailbox-api/endpoints/conversations/snooze/delete/) | `conversations/{id}/snooze` |
| [PUT](https://developer.helpscout.com/mailbox-api/endpoints/inboxes/routing/routing-configuration-update/) | `mailboxes/{id}/routing` |
| [PUT](https://developer.helpscout.com/mailbox-api/endpoints/users/status/set/) | `users/{id}/status` |
| [PUT](https://developer.helpscout.com/mailbox-api/endpoints/teams/update-team-members/) | `teams/{id}/members` |
| [PUT](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/schedule/update/), [PATCH](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/schedule/publish/), [DELETE](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/schedule/delete/) | `conversations/{id}/threads/{threadId}/schedule` |

```js
await client.updatePut("address", "", { city: "Rome" }, "customers", 12);
```

For compatibility, JavaScript callers can also use `undefined` on the PUT routes above.
Other writes that take a `resourceId` reject missing or empty IDs. Use `sendApiRequest()`
with an explicit path for custom endpoints that have no item ID.

## create();

Create a new resource. For conversations, [`createConversation()`](#createconversation) also provides a typed request body.

```js
await client.create(resource, data, parentResource, parentResourceId);
```

**resource:** Type of Resource to create (`"conversations"`, `"customers"`, ..)

**data:** Object containing the resource data

For nested resources, supply [both parent arguments](#parent-resources).

**Example: Create a new Customer**

```js
const customer = {
  firstName: "John",
  lastName: "Doe",
  emails: [{ type: "work", value: "johndoe@gmail.com" }],
};

const customerId = await client.create("customers", customer);
```

**Example 2: Create a new note in a conversation**

```js
const conversationId = 123456789;
await client.create(
  "notes",
  { text: "An example note." },
  "conversations",
  conversationId
);
```

`create()`, `addNoteToConversation()` and `addReplyToConversation()` return `Promise<string | undefined>`.
The value is the raw `Resource-ID` header, even when it contains only digits. The SDK returns
`undefined` for repeated headers and any value containing a comma, since HTTP clients can join
multiple header values with commas. A successful
[`201 Created`](https://developer.helpscout.com/mailbox-api/overview/status_codes/) with only `Location`
returns `undefined`. For a [note](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/note/)
or a [reply](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/reply/), the ID identifies
the new **thread**. Only `createConversation()` reads `Location` and returns a numeric **conversation** ID when available.

## list(), listPage(), and listAll();

### `list()` — Single page of resources

Returns the items array from a single page (empty array if no results).

```js
const items = await client.list(
  resource,
  queryParams,
  parentResource,
  parentResourceId
);
```

**resource:** Type of Resource to list (`"conversations"`, `"customers"`, `"mailboxes"`, `"threads"`, ..)

**queryParams:** Optional object (recommended), `URLSearchParams`, or query string (without leading `?`). Array values in object params (such as `inboxId: [1, 2]` or `tag: ["vip", "billing"]`) are automatically joined with commas.

For nested collections, supply [both parent arguments](#parent-resources).

The top-level `system-users` collection accepts a numeric `page` in `ListSystemUsersParams`.
The SDK reads `_embedded.system_users` on this v3 endpoint. Custom nested collections named
`system-users` keep their own filters and the `system-users` key.

For known v3 paths, TypeScript checks object filters even with an explicit item type such as
`list<Conversation>()`. The ID filters (`inboxId`, `contactId`, `assignedId` and `number`) accept numbers or
strings, so a value read from configuration or a URL needs no conversion. TypeScript does not check the
contents of an ID string. Use a single inbox ID with `customFieldsByIds`, for example
`{ inboxId: 7, customFieldsByIds: ["12:blue", "34:9"] }`.

`status` accepts only the documented values. Type a variable as `HelpScoutClient.ConversationStatus` or
`ConversationStatus[]`, or use `satisfies HelpScoutClient.ListConversationsParams` on a separately constructed
filter object to preserve literal types. Prefer an array for multiple statuses so TypeScript checks every entry.
For a longer comma-separated status string it checks only the first and last values. TypeScript cannot check
the contents of raw query strings or `URLSearchParams`. The runtime checks for removed parameters and query
length still apply.

Custom paths can infer the resource name. When specifying an item type for a path outside the built-in
list signatures, supply both type arguments, for example `client.list<MyRow, "custom">("custom", { flag: true })`.
TypeScript trims surrounding whitespace and slashes from inferred or explicitly typed resource paths
when choosing filters. With just the item type, prefer the canonical path, for example
`client.list<SystemUser>("system-users", { page: 1 })`.
For nested paths, the parent determines whether `threads` uses conversation pagination or `address`
is a single customer address. For a custom parent, let TypeScript infer both names or specify the
parent type too, as in `client.list<MyRow, "threads", "extension">("threads", { cursor }, "extension", 7)`.
For a dynamic path typed as `string`, `client.list<MyRow, string>(path, params)` accepts generic parameters.
A generic wrapper needs the same form, because a resource that is still a type parameter cannot select
a parameter type: `const listRows = <R extends string>(resource: R) => client.list<MyRow, string>(resource)`.

**Examples:**

```js
// Get all Mailboxes (v2)
const mailboxes = await client.list("mailboxes");

// List active Conversations in specific inboxes, sorted by modifiedAt (v3)
const conversations = await client.list("conversations", {
  inboxId: [123, 456],
  status: "active",
  sortField: "modifiedAt",
  sortOrder: "desc",
});

// List Customers filtered by email (v3)
const customers = await client.list("customers", {
  email: "john@appleseed.com",
});

// List Threads for a Conversation (v3)
const threads = await client.list(
  "threads",
  undefined,
  "conversations",
  conversationId
);
```

### `listPage()` and `fetchNextPage()` — Single page with uniform manual stepping

`listPage()` and `searchPage()` return `{ items, nextCursor, nextUrl, hasMore, links, page? }`. Use `fetchNextPage(prevPage)` to step through subsequent pages uniformly across both cursor-based endpoints (`conversations`, `customers`, `search`) and page-based endpoints (`threads`, `system-users`, `users`, `mailboxes`). It returns `null` when there are no more pages.

All three list methods read the HAL collections for [user statuses](https://developer.helpscout.com/mailbox-api/endpoints/users/status/list/),
[team members](https://developer.helpscout.com/mailbox-api/endpoints/teams/list-team-members/) and
[organization property definitions](https://developer.helpscout.com/mailbox-api/endpoints/organizations/properties/list/).
[Saved replies](https://developer.helpscout.com/mailbox-api/endpoints/inboxes/saved_Replies/saved-replies-list/)
arrive as a plain array. The SDK treats it as one page with `hasMore: false`.

On [page-based endpoints](https://developer.helpscout.com/mailbox-api/overview/pagination/),
`links.page?.templated` can mark a URI template such as `.../threads{?page}`. Pagination follows
the concrete `links.next.href`. The [attachment link change](https://developer.helpscout.com/mailbox-api/changelog/#2026-06-10-removed-deprecated-web-attachment-link)
removed the old `web` link from thread attachments. Use their `data` or `download` links.

The client rejects malformed pagination links with `FOREIGN_ORIGIN`. If `nextUrl` points outside both configured origins, `fetchNextPage()`, `listAll()` and `searchAll()` raise the same error before requesting that page.

```js
let page = await client.listPage("threads", undefined, "conversations", conversationId);
while (page) {
  console.log(`Fetched ${page.items.length} threads`);
  page = await client.fetchNextPage(page);
}
```

You can also pass `page.nextCursor` directly on cursor-based endpoints:

```js
let cursor;
do {
  const page = await client.listPage("customers", {
    createdSince: "2026-01-01T00:00:00Z",
    cursor,
  });

  console.log(`Fetched ${page.items.length} customers`);
  cursor = page.nextCursor;
} while (cursor);
```

### `listAll()` — Auto-paginate all pages

Automatically follows `_links.next` across all pages (works for both v3 cursor pagination and v2/threads page pagination) and returns the combined array. Optionally pass `{ maxPages, delayMs }` as the 5th argument:

```js
const allOpenConversations = await client.listAll(
  "conversations",
  { status: "open", sortField: "createdAt", sortOrder: "desc" },
  undefined,
  undefined,
  { maxPages: 10, delayMs: 200 }
);
```

## search(), searchPage(), and searchAll();

Dedicated wrappers for Help Scout's v3 search endpoints (`GET /v3/conversations/search` and `GET /v3/customers/search`).
Pass the query as the second argument. Conversation search accepts `cursor`, `embed: "threads"`, `sortField`
and `sortOrder` as options. Customer search accepts only `cursor`. Put filter conditions in the query.
When using a direct search path with a list method, include `query` in the parameters, for example
`client.list("customers/search", { query: "firstName:Alex" })`.

```js
// Single page of matching conversations
const conversations = await client.search(
  "conversations",
  '(NOT status:closed) AND tag:"vip"',
  {
    sortField: "waitingSince",
    sortOrder: "asc",
    embed: "threads",
  }
);

// Single page of matching customers with cursor metadata
const customerPage = await client.searchPage(
  "customers",
  '(firstName:"John") OR (phone:5551234)'
);

// Auto-paginate all matching conversations (up to maxPages)
const allMatches = await client.searchAll(
  "conversations",
  'status:active AND tag:"billing"',
  { sortField: "modifiedAt", sortOrder: "desc" },
  { maxPages: 5 }
);
```

## get();

Get a specific resource based on an id.

```js
const resource = await client.get(
  resource,
  resourceId,
  embed,
  subResource,
  subResourceId
);
```

**resource:** Type of Resource to get (`"conversations"`, `"customers"`, `"mailboxes"`, ..)

**resourceId:** Id of the resource you'd like to retrieve.

**embed:** Optional array of related resource labels (or single string) to embed in the response (e.g., `["threads"]` on conversations, `["emails", "social_profiles"]` on customers).

**subResource:** Optional sub-resource name (e.g., `"threads"`, `"folders"`, `"views"`). When `subResourceId` is omitted and `_embedded[subResource]` is present, the embedded array is returned directly.

**subResourceId:** Optional ID of a specific sub-resource item (e.g., a custom view ID under a mailbox).
Providing an ID without a valid `subResource` raises `UNSUPPORTED_PARAMETER` before authentication.
Omit the ID or pass `""` to read the entire sub-resource.

Use `get("customers", customerId, undefined, "address")` for the
[customer address](https://developer.helpscout.com/mailbox-api/endpoints/customers/address/get/).
Help Scout returns a single object. TypeScript infers `Promise<CustomerAddress>` for this call.
Use the list methods for collections such as `emails` and `phones`.

**Examples:**

```js
// Get Conversation with embedded threads (v3). See getConversation() for typed results.
const conversation = await client.get("conversations", 123456789, ["threads"]);

// Get one page of threads. Use getConversationThreads(id) for all pages.
const threads = await client.get(
  "conversations",
  123456789,
  undefined,
  "threads"
);

// Get Customer with Emails and Social Profiles (v2)
const customer = await client.get("customers", 123456789, [
  "emails",
  "social_profiles",
]);

// Get Folders or Custom Views in a Mailbox (v2)
const folders = await client.get("mailboxes", 166129, undefined, "folders");
const views = await client.get("mailboxes", 166129, undefined, "views");
```

## updatePut();

For certain Help Scout Endpoints, you'll want to use the "PUT" method when updating a Resource.
The PUT method replaces all of the Resource's properties with the data you specify.

```js
await client.updatePut(
  resource,
  resourceId,
  data,
  parentResource,
  parentResourceId
);
```

**Example: Update Email Address for a Customer**

```js
await client.updatePut(
  "emails",
  123456789,
  {
    type: "work",
    value: "test4@gmail.com",
  },
  "customers",
  987654321
);
```

## updatePatch();

For certain Help Scout Endpoints, you'll want to use the "PATCH" method when updating a Resource. The PATCH method updates specific Resource properties while leaving other properties untouched. See [Help Scout's documentation of patching](https://developer.helpscout.com/mailbox-api/endpoints/conversations/update/).

```js
await client.updatePatch(
  resource,
  resourceId,
  data,
  parentResource,
  parentResourceId
);
```

**Example: Update Conversation Subject Line**

```js
await client.updatePatch("conversations", 712477488, {
  op: "replace",
  path: "/subject",
  value: "Super cool new subject",
});
```

## delete();

Delete a resource (optionally under a parent resource).

```js
await client.delete("conversations", 712477488);
await client.delete("emails", 123456789, "customers", 987654321);
```

# Business Helpers

## createConversation();

Creates a [conversation](https://developer.helpscout.com/mailbox-api/endpoints/conversations/create/) with 1 to 100
threads (`POST /v2/conversations`).
Your application supplies the inbox, conversation type, status and thread content.

**Include at least one thread of type `customer`, `reply`, `chat` or `phone`.** A note can come first. Help Scout
rejects a conversation containing only notes with HTTP 400 on `threads` and enforces the 100-thread limit.
You can build the array with `map()` or `push()` without a cast. If `threads` is missing, empty or not an array,
`createConversation()` rejects with `INVALID_CONVERSATION_THREADS` before authentication.

```ts
import type { CreateConversationPayload, ConversationCustomer } from "node-helpscout";

const customer: ConversationCustomer = { email: "customer@example.com" };
const payload: CreateConversationPayload = {
  subject: "Delivery question",
  mailboxId: 42,
  type: "email",
  status: "active",
  customer,
  threads: [
    { type: "customer", customer, text: "When will my order arrive?" },
    {
      type: "note",
      text: "Check the delivery date.",
      attachments: [
        { fileName: "order.txt", mimeType: "text/plain", data: "MTIz" },
      ],
    },
  ],
};

const conversationId = await client.createConversation(payload);
if (conversationId === undefined) {
  console.warn("Conversation created, but its ID could not be determined.");
}
```

The return type is `Promise<number | undefined>`. Help Scout can include `Resource-ID`, `Location` or
both in a [`201 Created` response](https://developer.helpscout.com/mailbox-api/overview/status_codes/).
The helper prefers a valid `Resource-ID`. If it is missing or invalid and the status is `201`, the helper
reads the ID from `Location` in the same response. For example,
`https://api.helpscout.net/v2/conversations/123` yields the number `123`. The absolute or relative URL
must point to `conversations/{id}` under the configured `baseUrl`, including its origin and path prefix.
The ID must be a positive safe integer.

The helper sends the request with `sendApiRequest()`. It does not call `create()`, so overriding or
stubbing `create()` does not change it. It never follows `Location` or repeats a successful POST. If neither header provides a reliable
conversation ID, it returns `undefined`. Check for the created conversation before submitting again to
avoid duplicates. If you need the full response, including `data.threadIds`, make the original request
with `client.sendApiRequest("POST", "conversations", payload)` instead.

TypeScript checks the payload shape at compile time. After checking the thread array, the helper forwards
the payload unchanged. The generic `create()` skips this check.

- Use a numeric `mailboxId`, a conversation `type` of `email`, `chat` or `phone`, and a `CreateConversationStatus` of
  `active`, `pending` or `closed`. The broader `ConversationStatus` values apply to list filters.
- Identify each `ConversationCustomer` by numeric `id` or `email`. Help Scout uses `id` if both are supplied.
- Provide one or more `CreateConversationThread` entries. Every thread requires `text` and accepts optional
  `attachments` of type `ThreadAttachment[]` with `fileName`, `mimeType` and base64-encoded `data`.
- Use thread `createdAt` and conversation `closedAt` for imports only. Setting `imported: true` on a conversation
  suppresses outgoing email and notifications.
- Pass [custom fields](https://developer.helpscout.com/mailbox-api/endpoints/conversations/custom_fields/update/)
  in `fields` as `ConversationCustomField[]`, with numeric `id` and string `value`. For dropdowns, use the option ID as a string.

| `CreateThreadType` | `customer` field | Additional options |
| --- | --- | --- |
| [`customer`](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/customer/) | Required | `cc`, `bcc` |
| [`reply`](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/reply/) | Required | `cc`, `bcc`, `draft`, `user`, `assignTo`, `status` (`ThreadStatus`) |
| [`note`](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/note/) | Omit | `user`, `status` (`ThreadStatus`) |
| [`chat`](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/chat/) | Required | — |
| [`phone`](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/phone/) | Required | `draft` |

When [listing the created threads](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/list-v3/),
look for `message` to find a `reply`. For a `reply` or `phone` draft, check the thread's `state` because the
conversation itself can be `published`.

When the thread type is chosen at runtime, narrow it before adding type-specific fields. TypeScript also checks
these fields on variables and object spreads. For example, even an empty `cc` array is invalid on a note.

```ts
function makeThread(
  type: HelpScoutClient.CreateThreadType,
  text: string,
  customer: HelpScoutClient.ConversationCustomer,
  cc: string[]
): HelpScoutClient.CreateConversationThread {
  switch (type) {
    case "customer":
    case "reply":
      return { type, text, customer, cc };
    case "note":
      return { type, text };
    case "chat":
    case "phone":
      return { type, text, customer };
  }
}
```

All these types are available as named type imports and through the client namespace, for example
`HelpScoutClient.CreateConversationPayload`.

## getConversation();

Fetch a [conversation by ID](https://developer.helpscout.com/mailbox-api/endpoints/conversations/get-v3/)
with `GET /v3/conversations/{id}`. The client follows merge redirects and returns the current conversation.

```ts
const conversation = await client.getConversation(storedId, { embed: "threads" });
console.log(conversation.id, conversation.number);
for (const thread of conversation._embedded.threads) {
  console.log(thread.id, thread.type);
}
```

Calling `getConversation(storedId)` returns a `Conversation`. Passing `{ embed: "threads" }` returns a
`ConversationWithThreads` with a required `_embedded.threads` array. The promise rejects if the response
lacks a usable conversation ID or the requested array. An empty array is valid.

`Conversation.status` uses `ConversationStatusValue` (`active`, `pending`, `closed` or `spam`).
You can pass it directly to a `/status` update. The broader `ConversationStatus` type also includes
the [list filters](https://developer.helpscout.com/mailbox-api/endpoints/conversations/list-v3/)
`open` (active and pending) and `all`. The [Get Conversation table](https://developer.helpscout.com/mailbox-api/endpoints/conversations/get-v3/)
also lists these two groups. The SDK keeps them separate from the four concrete values shared by
conversation reads, thread reads and status updates.

Both `getConversation()` and `get("conversations", id, "threads")` preserve `embed=threads` when a
merge redirects one v3 conversation detail URL to another. An explicit `embed` in the redirect URL
takes precedence. The same applies to `sendApiRequest()` when `embed=threads` is in the URL or passed as
`{ embed: "threads" }` in the request params. Other query parameters from the original request are dropped.

## resolveConversationId();

When conversations merge, the old ID can return a 404 on a write or a thread listing. This helper calls
`GET /v3/conversations/{id}`, follows [merge redirects](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/list-v3/)
and returns the current numeric ID. Use it explicitly when working with a stored ID that may have changed.
Writes use the ID you supply and do not follow redirects.

```ts
const currentId = await client.resolveConversationId(storedId);
await client.addNoteToConversation(currentId, "Delivery date confirmed.");
```

If the GET fails or the response lacks a usable ID, the promise rejects. If you already fetched the
conversation with `getConversation(storedId)`, use its `id` directly to avoid another request. Store the
ID alongside the conversation number because `getConversationByNumber()` can return `null` for the old number.

## getConversationThreads();

Returns a `Promise<ConversationThread[]>` by following all pages of
[List Threads (v3)](https://developer.helpscout.com/mailbox-api/endpoints/conversations/threads/list-v3/).
The result preserves API order (newest first by default), including notes and events. Pass `maxPages` or
`delayMs` as in `listAll()` to limit the number of pages or pause between requests.

By default, listing threads under a merged ID rejects with the API's `404`. Set `resolveMerged: true`
to look up the current ID after a first-page `404`. The client retries the listing once if the ID changed.
Successful listings incur no extra requests. Errors on later pages propagate without restarting the listing.

```ts
const threads = await client.getConversationThreads(storedId, { resolveMerged: true });
for (const thread of threads) {
  for (const file of thread._embedded?.attachments ?? []) {
    console.log(thread.id, file.filename, file.mimeType);
  }
}
```

Each `ThreadAttachmentMetadata` contains a `filename` and an ID. If you also need to download attachments,
resolve the ID first and use it for both `getConversationThreads(currentId)` and
`getAttachmentData(currentId, file.id)`. Uploads use `ThreadAttachment` with `fileName` and base64 `data`.

### Identifying merge events

Help Scout can mark both the merge event and a moved message with `action.type === "merged"`.
Use the `isConversationMergeEvent` type guard to select only `lineitem` events with a numeric source ID.

```ts
import { isConversationMergeEvent } from "node-helpscout";

const currentId = await client.resolveConversationId(storedId);
const threads = await client.getConversationThreads(currentId);
for (const event of threads.filter(isConversationMergeEvent)) {
  const originalId = event.action.associatedEntities.originalConversation;
  console.log(originalId, "merged into", currentId);
}
```

In a `ConversationMergeEvent`, `originalConversation` is the old conversation ID. Use `currentId` for writes.
On other threads the field is optional. The `ThreadActionEntities` type also exposes `workflow`, `user`
and `inbox` as optional numeric IDs. Additional entity keys have type `unknown`.
Check `thread.type` before relying on `status`, which can be absent on `lineitem` events.

## updateConversation();

Applies one [Update Conversation](https://developer.helpscout.com/mailbox-api/endpoints/conversations/update/)
operation with `PATCH /v2/conversations/{id}` and returns `Promise<void>`. TypeScript checks the combination
of `op`, `path` and `value` in `UpdateConversationPayload`. The generic `updatePatch()` remains available.

```ts
await client.updateConversation(conversationId, {
  op: "replace",
  path: "/status",
  value: "closed",
});
```

| Path | Operation | Value accepted by the helper |
| --- | --- | --- |
| `/subject` | `replace` | String |
| `/primaryCustomer.id` | `replace` | Numeric customer ID |
| `/draft` | `replace` | Boolean. Publishing a draft can send an email. |
| `/mailboxId` | `move` | Numeric destination inbox ID |
| `/status` | `replace` | `active`, `pending`, `closed` or `spam` |
| `/assignTo` | `replace` | Numeric user or team ID |
| `/assignTo` | `remove` | Omit `value` to unassign |

**Publishing a draft** — Replacing `/draft` with `false` targets the conversation. In live tests, this
published a phone conversation in the `draft` state and its phone thread. An imported conversation was
already `published` and the same request returned `204` while its phone thread stayed in `draft`.
Check the thread's `state` with `getConversationThreads()` if you need to confirm publication.

## addNoteToConversation();

Adds an internal note to a conversation (`POST /v2/conversations/{id}/notes`). Optionally forwards extra note fields such as `user`, `attachments`, `imported`, `createdAt`, and `status`:

```js
await client.addNoteToConversation(convoId, "Test Note");

await client.addNoteToConversation(convoId, "Imported note with attachment", {
  user: 12345,
  status: "active",
  imported: true,
  createdAt: "2026-01-01T12:00:00Z",
  attachments: [
    { fileName: "log.txt", mimeType: "text/plain", data: "aGVsbG8=" },
  ],
});
```

## addReplyToConversation();

Adds a reply thread to a conversation (`POST /v2/conversations/{id}/reply`).

**Conversation status** — Adding a reply can reopen a closed conversation. In live tests with phone conversations,
this also occurred with `imported: true`. Explicitly set `status: "closed"` to keep the conversation closed.

```js
await client.addReplyToConversation(convoId, {
  text: "Thanks for reaching out!",
  customer: { id: customerId },
  user: 12345,
  draft: false,
  status: "pending",
  cc: ["cc@example.com"],
});
```

## uploadThreadAttachment();

[Upload a file](https://developer.helpscout.com/mailbox-api/endpoints/conversations/attachments/create/)
to an existing thread with `POST /v2/conversations/{conversationId}/threads/{threadId}/attachments`.
Pass one `ThreadAttachment` with the file content encoded as base64.

```ts
await client.uploadThreadAttachment(conversationId, threadId, {
  fileName: "order.txt",
  mimeType: "text/plain",
  data: Buffer.from("Order received.").toString("base64"),
});
```

The method returns `Promise<void>`. To find the attachment ID after a successful upload, call
`getConversationThreads(conversationId)` and inspect the thread's `_embedded.attachments`.
Help Scout scans uploaded files and may block access to unsafe content.

## getAttachmentData();

Fetches the base64-encoded file content of an attachment (`GET /v2/conversations/{id}/attachments/{attachmentId}/data`):

```js
const base64Data = await client.getAttachmentData(convoId, attachmentId);
```

## getConversationByNumber();

Looks up a conversation by its human-readable conversation number (`GET /v3/conversations?number=...&status=all`)
with an exact numeric match check. The default return type is `Promise<Conversation | null>`.
Use `getConversationByNumber<T>()` for a custom result type.

```js
const conversation = await client.getConversationByNumber(42105);
// Optionally pass additional v3 list filters, e.g. embed:
const withThreads = await client.getConversationByNumber(42105, {
  embed: "threads",
});
```

# Public Base Methods

## authenticate();

Note: This is called automatically before requests using single-flight deduplication and a 60-second proactive expiry buffer, but it is exposed if you ever need the access tokens for testing or debugging.

```js
await client.authenticate();
```

The `apiTokens` property object has the following properties:

```ts
client.apiTokens: {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}
```

`"expiresAt"` is the epoch expiration time (with a 60-second safety buffer subtracted) calculated for comparing against `Date.now()`.

## sendApiRequest();

If you want to leverage the authentication, retries, and `HelpScoutApiError` handling that comes with the client for a custom endpoint:

```js
await client.sendApiRequest(method, url, data, params, requestOptions);
```

**method:** HTTP Method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`)

**url:** A path relative to `options.baseUrl` (v2 by default) or `options.baseUrlV3` (when `requestOptions.version === "v3"`), or an absolute HTTP(S) URL on either configured origin. Both `"/mailboxes"` and `"mailboxes"` resolve to `{baseUrl}mailboxes`. The client rejects URLs that resolve to other origins, including protocol-relative (`//host/path`) and backslash forms (`/\host/path`), with `FOREIGN_ORIGIN` before authentication. It also rejects leading whitespace, ASCII control characters and schemes without an authority (such as `https:example.com`).

**data:** Optional request body for `POST`/`PATCH`/`PUT` requests

**params:** Optional query parameters object or `URLSearchParams`

**requestOptions:** Optional `{ version?: "v2" | "v3", timeout?: number }`

> Set `baseUrl` and `baseUrlV3` in the constructor. Passing `requestOptions.baseUrl` raises
> `UNSUPPORTED_PARAMETER`. Use `version` to select the base path for a relative URL.

```js
// Custom relative v3 call without manually prepending client.options.baseUrlV3
const res = await client.sendApiRequest(
  "GET",
  "conversations/123456",
  undefined,
  { embed: "threads" },
  { version: "v3" }
);
```

## Help Wanted

This was put together as a project to help developers get developing quickly on the Help Scout platform.
If you have an idea about how to extend this, want to contribute, or notice any issues, please file an Issue on Github.

## License

This module is provided as an open-source project under the MIT License, it is not in any way supported or affiliated with Help Scout Inc.
