import HelpScoutClient from "node-helpscout";
import type {
  Conversation,
  ConversationThread,
  Customer,
  CustomFieldFilter,
  ListConversationsParams,
  ListCustomersParams,
  ListParamsForResource,
  PaginatedResponse,
  SearchConversationsParams,
  SearchCustomersParams,
  SearchResource,
  User,
} from "node-helpscout";

declare const client: HelpScoutClient;
declare const resource: SearchResource;
declare const path: string;

const field: CustomFieldFilter = "42:blue";
const fields: HelpScoutClient.CustomFieldFilter[] = [field, "43:10"];
const filters = {
  inboxId: "7",
  customFieldsByIds: fields,
  contactId: ["1", 2],
  assignedId: 3,
  status: "open,closed",
  tag: ["vip", "priority"],
  viewId: "view-id",
  embed: "threads",
  sortField: "waitingSince",
  sortOrder: "asc",
  createdSince: "2026-01-01T00:00:00Z",
  modifiedSince: "2026-02-01T00:00:00Z",
} satisfies ListConversationsParams;
const conversations: Promise<Conversation[]> = client.list<Conversation>("conversations", filters);
client.listPage("conversations", { inboxId: [7], customFieldsByIds: "1:a,2:b" });
client.listAll("conversations", { inboxId: "7,8", number: "12", status: ["active", "spam"] });
client.list<Conversation, "conversations">("conversations", { status: "all" });
client.getConversationByNumber(12, { inboxId: 7, customFieldsByIds: field });
const byNumber: Promise<Conversation | null> = client.getConversationByNumber(12);
// @ts-expect-error No match is a possible result, including with the default type.
const found: Promise<Conversation> = client.getConversationByNumber(12);
const custom: Promise<{ extra: string } | null> =
  client.getConversationByNumber<{ extra: string }>(12);
const customerFilters: ListCustomersParams = {
  firstName: "Alex",
  lastName: "Example",
  email: "alex@example.com",
  createdSince: filters.createdSince,
  modifiedSince: filters.modifiedSince,
  cursor: "next",
};
const customers: Promise<PaginatedResponse<Customer>> =
  client.listPage<Customer>("customers", customerFilters);
client.listAll<Customer>("customers", { cursor: "next" }, undefined, undefined, { maxPages: 2 });
client.list(resource, { email: "alex@example.com" });

// @ts-expect-error List Conversations does not accept a free-form query.
client.list("conversations", { query: "status:closed" });
// @ts-expect-error Supplying an item type must not disable parameter checks.
client.list<Conversation>("conversations", { firstName: "Alex" });
// @ts-expect-error Removed sort fields are unavailable on v3.
client.listPage<Conversation>("conversations", { sortField: "score" });
// @ts-expect-error A misspelled filter is not a custom v3 parameter.
client.listAll("conversations", { inboxID: 1 });
// @ts-expect-error The API takes one embed value.
client.list("conversations", { embed: ["threads"] });
// @ts-expect-error Only documented list statuses can be used.
client.list("conversations", { status: "inbox_predefined" });
// @ts-expect-error The assignee is a single ID.
client.list("conversations", { assignedId: "1,2" });
// @ts-expect-error A custom field filter requires a numeric field ID.
client.listPage("conversations", { inboxId: 7, customFieldsByIds: "color:blue" });
// @ts-expect-error Custom field IDs are inbox-scoped.
client.listAll<Conversation>("conversations", { customFieldsByIds: field });
// @ts-expect-error The custom field must belong to one inbox.
client.list("conversations", { inboxId: [7, 8], customFieldsByIds: fields });
// @ts-expect-error A CSV list of inbox IDs is also invalid for this filter.
client.getConversationByNumber(12, { inboxId: "7,8", customFieldsByIds: field });
// @ts-expect-error The conversation number is positional.
client.getConversationByNumber(12, { number: 42 });
// @ts-expect-error List Customers has a fixed order.
client.list<Customer>("customers", { sortField: "createdAt" });
// @ts-expect-error List Customers has no embed.
client.listPage("customers", { embed: "threads" });
// @ts-expect-error The parentless overload must check filters with pagination options.
client.listAll<Customer>("customers", { page: 1 }, undefined, undefined, { maxPages: 1 });
// @ts-expect-error A shared cursor cannot hide a conversation-only filter.
client.list("customers", { ...customerFilters, inboxId: 7 });
// @ts-expect-error Leading and trailing slashes still route to the same v3 endpoint.
client.list("/customers/", { status: "pending" });

const query = "email:alex@example.com";
const options: SearchConversationsParams = {
  cursor: "next",
  sortField: "number",
  sortOrder: "desc",
  embed: "threads",
};
const cursor: SearchCustomersParams = { cursor: "next" };
client.search<Conversation>("conversations", query, options);
client.searchPage<Customer>("customers", query, cursor);
client.searchAll(resource, query, cursor, { maxPages: 2 });
client.searchAll("conversations", query, { sortField: "modifiedAt" });
// @ts-expect-error The query belongs in the second argument.
client.search("conversations", query, { query });
// @ts-expect-error Typed list filters must be expressed in the search query.
client.searchPage<Conversation>("conversations", query, { status: "closed" });
// @ts-expect-error Even a variable with a cursor can carry list-only fields.
client.searchAll("customers", query, customerFilters);
// @ts-expect-error The union overload must not allow conversation options on customers.
client.search<Customer>("customers", query, options);
// @ts-expect-error Search Customers does not accept embed.
client.searchPage("customers", query, { embed: "threads" });
// @ts-expect-error Search Customers has no sort options.
client.searchAll("customers", query, { sortOrder: "asc" }, { maxPages: 1 });
// @ts-expect-error Narrow the resource before passing conversation-only parameters.
client.search(resource, query, { sortField: "number" });

const direct: ListParamsForResource<"conversations/search"> = { query, embed: "threads" };
client.listPage<Conversation>("conversations/search", direct);
client.list("customers/search", { query, ...cursor });
client.listAll("customers/search", new URLSearchParams({ query }));
client.list("conversations/search", "?query=status:active");
// @ts-expect-error Direct search requests need a query.
client.list("conversations/search");
// @ts-expect-error A cursor alone cannot start a direct search.
client.listPage<Customer>("customers/search", { cursor: "next" });
// @ts-expect-error Direct search does not enable list filters.
client.listAll("conversations/search", { query, inboxId: 1 });
// @ts-expect-error The customer search path has no sort support.
client.list<Customer>("customers/search", { query, sortField: "number" });

client.list("threads", { page: 2 }, "conversations", 42);
client.listPage<ConversationThread>("conversations/42/threads", { page: 1 });
// @ts-expect-error Thread pagination uses page numbers.
client.listAll<ConversationThread>("threads", { cursor: "next" }, "conversations", 42);
// @ts-expect-error The direct thread path is also page-based.
client.list("conversations/42/threads", { cursor: "next" });

// Other resources, nested v2 routes, raw queries and custom paths stay open.
client.list<User>("users", { mailbox: 42, page: 2 });
client.listAll<Customer>("customers", { page: 1 }, "organizations", 7);
client.list("conversations", { page: 2 }, "organizations", 7);
client.listPage<{ id: number }>("saved-replies", { page: 1 }, "mailboxes", 7);
client.list("customers", null);
client.listPage("customers", new URLSearchParams({ firstName: "Alex" }));
client.list("conversations", "?inboxId=1");
client.listAll("extension", { custom: true });
client.list<{ id: number }, "extension">("extension", { custom: true });
client.listPage(path, { custom: true });
client.listAll<{ id: number }, string>(path, { custom: true });
