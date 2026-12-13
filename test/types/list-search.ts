import HelpScoutClient from "node-helpscout";
import type {
  Conversation,
  ConversationThread,
  Customer,
  CustomerAddress,
  CustomFieldFilter,
  ListConversationsParams,
  ListCustomersParams,
  ListParamsForResource,
  ListSystemUsersParams,
  PaginatedResponse,
  SearchConversationsParams,
  SearchCustomersParams,
  SearchResource,
  SystemUser,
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

// IDs read from configuration or a URL are plain strings.
declare const id: string;
declare const ids: number[];
client.list("conversations", { inboxId: id, contactId: ids.join(","), assignedId: id, number: id });
client.list<Conversation>("conversations", { inboxId: id, customFieldsByIds: field });
client.listAll("conversations", { inboxId: ids, contactId: [id, 2] });
// @ts-expect-error A status variable must use the documented values.
client.list("conversations", { status: id });
declare const statuses: HelpScoutClient.ConversationStatus[];
client.list("conversations", { status: statuses });

// A filter variable typed with the public type can be reused for a lookup.
const shared: ListConversationsParams = { inboxId: 7, embed: "threads" };
client.getConversationByNumber(12, shared);
client.getConversationByNumber(id, { ...shared, sortOrder: "asc" });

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
// @ts-expect-error A custom field filter requires a numeric field ID.
client.listPage("conversations", { inboxId: 7, customFieldsByIds: "color:blue" });
// @ts-expect-error Custom field IDs are inbox-scoped.
client.listAll<Conversation>("conversations", { customFieldsByIds: field });
// @ts-expect-error The custom field must belong to one inbox.
client.list("conversations", { inboxId: [7, 8], customFieldsByIds: fields });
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

// Runtime strips any combination of slashes and whitespace at the edges.
client.list(" customers ", { firstName: "Alex" });
client.list<Customer>(" /customers/ ", { firstName: "Alex" });
client.listPage(" /conversations/ ", { status: "active" });
client.listAll(" threads ", { page: 1 }, "\t/conversations/\n", 7);
client.listPage<ConversationThread>(" threads ", { page: 1 }, " /conversations/ ", 7);
client.list<ConversationThread, "\t threads ">("\t threads ", { page: 1 }, "conversations", 7);
client.list(" extension ", { custom: true });
// @ts-expect-error Padding cannot enable conversation filters on customers.
client.list(" customers ", { status: "pending" });
// @ts-expect-error Mixed separators still resolve to List Conversations.
client.listPage(" /conversations/ ", { firstName: "Alex" });
// @ts-expect-error A padded search path still needs its query.
client.listAll("\n/customers/search/\t");
// @ts-expect-error A direct thread path uses page numbers, even with padding.
client.list(" /conversations/42/threads/ ", { cursor: "next" });
// @ts-expect-error Trimming the parent and child separately selects v3 threads.
client.listPage(" threads ", { cursor: "next" }, "\t/conversations/\n", 42);
// @ts-expect-error An explicit padded child name still selects v3 threads.
client.list<ConversationThread, " threads ">(" threads ", { cursor: "next" }, "conversations", 42);
// @ts-expect-error An address remains a single object after trimming the path.
client.list(" customers/10/address ");
// @ts-expect-error A padded parent cannot turn a single address into a collection.
client.listAll("address", undefined, " customers ", 10);
// @ts-expect-error An explicit padded child cannot bypass the address restriction.
client.listPage<CustomerAddress, " /address/ ">(" /address/ ", undefined, "customers", id);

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
client.list<ConversationThread, "threads">("threads", { page: 2 }, "conversations", 42);
// @ts-expect-error Supplying the child type alone must not enable cursor pagination.
client.list<ConversationThread, "threads">("threads", { cursor: "next" }, "conversations", 42);
// @ts-expect-error Inferred parent and child names still select page-based threads.
client.list("threads", { cursor: "next" }, "conversations", 42);
// @ts-expect-error Normalized names must have the same behavior as direct paths.
client.listPage("//threads/", { cursor: "next" }, "/conversations/", 42);
// @ts-expect-error Thread pagination uses page numbers.
client.listAll<ConversationThread>("threads", { cursor: "next" }, "conversations", 42);
// @ts-expect-error The direct thread path is also page-based.
client.list("conversations/42/threads", { cursor: "next" });

// Only the top-level system-users path selects the v3 page filter.
const systemParams: ListSystemUsersParams = { page: 2 };
const systemPage: HelpScoutClient.ListSystemUsersParams = systemParams;
const systemUsers: Promise<SystemUser[]> = client.list<SystemUser>("system-users", systemPage);
const systemUser: Promise<HelpScoutClient.SystemUser> = client.get<SystemUser>("system-users", 7);
client.list<SystemUser>(" system-users ", systemPage);
client.listPage<SystemUser, "\t/system-users/\n">("\t/system-users/\n", systemPage);
client.listPage(" /\u00a0/system-users// \n", { page: 1 });
client.list<{ id: number }>("system-users", { page: 2 });
client.listAll<{ id: number }>("/system-users/", undefined, undefined, undefined, { maxPages: 1 });
client.listPage("system-users");
client.list("system-users", new URLSearchParams({ page: "1" }));
// @ts-expect-error Page numbers in object filters must be numeric.
client.list("system-users", { page: "abc" });
// @ts-expect-error An explicit item type must not weaken the page check.
client.list<SystemUser>("system-users", { page: "2" });
// @ts-expect-error Padded paths in the explicit item overload still check page types.
client.listPage<SystemUser>(" /system-users/ ", { page: "2" });
// @ts-expect-error System users have no cursor.
client.listPage("/system-users/", { cursor: "next" });
// @ts-expect-error System users cannot be filtered by inbox.
client.listAll<SystemUser>("system-users", { inboxId: 7 }, undefined, undefined, { maxPages: 2 });
const mixedPage = { page: 1, status: "active" };
// @ts-expect-error A valid page cannot hide a conversation-only filter.
client.listPage("system-users", mixedPage);
// @ts-expect-error Unicode whitespace and slashes do not bypass the numeric page check.
const badPage: ListParamsForResource<" /\u00a0/system-users// \n"> = { page: false };

// Other resources, nested v2 routes, raw queries and custom paths stay open.
client.list<User>("users", { mailbox: 42, page: 2 });
client.list("system-users", { cursor: "next" }, "extension", 7);
client.listPage("extension/7/system-users", { custom: true });
client.listAll<Customer>("customers", { page: 1 }, "organizations", 7);
client.list("conversations", { page: 2 }, "organizations", 7);
client.listPage<{ id: number }>("saved-replies", { includeChatReplies: true }, "mailboxes", 7);
// Only the specific parent/child combinations above use the built-in rules.
client.list("threads", { cursor: "next" }, "extension", 1);
client.listPage("address", undefined, "extension", 1);
client.listAll("threads", { custom: true }, "extension", id, { maxPages: 2 });
client.list("address", { cursor: "next" }, "extension", 1);
client.list("extension/1/threads", { cursor: "next" });
client.list("extension/1/address");
client.list<{ id: number }, "threads">("threads", { page: 2 }, "extension", 1);
client.list<{ id: number }, "threads", "extension">("threads", { cursor: "next" }, "extension", 1);
client.listPage<{ id: number }, "address", "extension">("address", undefined, "extension", 1);
client.listAll<{ id: number }, "items">("items", { custom: true }, "extension", 1);
client.list("customers", null);
client.listPage("customers", new URLSearchParams({ firstName: "Alex" }));
client.list("conversations", "?inboxId=1");
client.listAll("extension", { custom: true });
client.list<{ id: number }, "extension">("extension", { custom: true });
client.listPage(path, { custom: true });
client.listAll<{ id: number }, string>(path, { custom: true });

// Customer sub-resources take a numeric or a string ID with an item type.
declare const customerId: number;
client.list<{ id: number }>(`customers/${customerId}/emails`);
client.list<{ id: number }>(`customers/${id}/emails`, { page: 2 });
client.listAll<{ id: number }>(`/customers/${id}/social-profiles/`);
client.listPage<{ id: number }>("phones", undefined, "customers", id);
client.listPage<{ id: number }>(`mailboxes/${id}/folders`);
client.listAll<{ id: number }>(
  `customers/${id}/emails`, undefined, undefined, undefined, { maxPages: 1 }
);

// A customer has a single address. Read it with get() for either ID type.
const address: Promise<CustomerAddress> = client.get("customers", id, undefined, "address");
const byId: Promise<HelpScoutClient.CustomerAddress> =
  client.get("customers", customerId, undefined, "address");
// @ts-expect-error The empty item ID still selects the single address.
const withPlaceholder: Promise<CustomerAddress[]> = client.get("customers", id, undefined, "address", "");
// @ts-expect-error The address response is an object, not a collection.
const addresses: Promise<CustomerAddress[]> = client.get("customers", id, undefined, "address");
// @ts-expect-error A string ID does not make the address a list.
client.list<CustomerAddress>(`customers/${id}/address`);
// @ts-expect-error The numeric path must also exclude the address.
client.listPage<CustomerAddress>(`customers/${customerId}/address`);
// @ts-expect-error The same restriction applies when the path is inferred.
client.listAll("/customers/42/address/");
// @ts-expect-error Using the parent arguments still targets a single address.
client.list("address", undefined, "customers", id);
// @ts-expect-error Slashes do not turn a single customer address into a list.
client.listPage("/address/", undefined, "//customers/", id);
// @ts-expect-error Even a raw query cannot turn a single address into a list.
client.listAll("address", "x=1", "customers", 7, { maxPages: 2 });
// @ts-expect-error An explicit item type cannot turn an address into a collection.
client.listAll<CustomerAddress>("address", undefined, "customers", customerId);
// @ts-expect-error Specifying the child name must preserve the customer address restriction.
client.listPage<CustomerAddress, "address">("address", undefined, "customers", id);

// @ts-expect-error A string ID does not open the customer search path.
client.list<Customer>("customers/search/", { cursor: "next" });
// @ts-expect-error A dynamic path with only an item type needs the second type argument.
client.list<{ id: number }>(path);

// A generic wrapper passes both type arguments: a resource that is still a
// type parameter cannot select a parameter type.
const listRows = <R extends string>(name: R, params?: HelpScoutClient.QueryParams) =>
  client.list<{ id: number }, string>(name, params);
const rows: Promise<{ id: number }[]> = listRows("extension", { custom: true });
const listOpen = (params: ListConversationsParams) =>
  client.listAll<Conversation>("conversations", params, undefined, undefined, { maxPages: 1 });
