import HelpScoutClient from "node-helpscout";
import type { Customer } from "node-helpscout";

declare const client: HelpScoutClient;
declare const parent: string;
declare const id: string | number;
declare const maybeParent: string | undefined;
declare const maybeId: number | undefined;

// Only omitted or undefined parent arguments select a top-level resource.
client.create("customers", {});
client.delete("customers", 7, undefined, undefined);
client.updatePut("customers", 7, {});
client.updatePatch("customers", 7, {}, undefined, undefined);
client.list<Customer>("customers", { email: "alex@example.com" });
client.listPage("customers", undefined, undefined, undefined);
client.listAll<Customer>("customers", undefined, undefined, undefined, { maxPages: 1 });

// @ts-expect-error Empty strings cannot select a top-level create.
client.create("customers", {}, "", "");
// @ts-expect-error Empty strings cannot select a top-level PUT.
client.updatePut("customers", 7, {}, "", "");
// @ts-expect-error Empty strings cannot select a top-level PATCH.
client.updatePatch("customers", 7, {}, "", "");
// @ts-expect-error Empty strings cannot select a top-level deletion.
client.delete("customers", 7, "", "");
// @ts-expect-error Both parent arguments must be omitted or valid.
client.list("customers", undefined, "", "");
// @ts-expect-error An explicit item type does not allow an empty parent pair.
client.list<Customer>("customers", { email: "alex@example.com" }, "", "");
// @ts-expect-error Empty strings cannot select a top-level page.
client.listPage("customers", null, "", "");
// @ts-expect-error Empty strings cannot select a top-level list.
client.listAll("customers", undefined, "", "");
// @ts-expect-error Pagination options require undefined for an absent parent.
client.listAll<Customer>("customers", undefined, "", "", { maxPages: 1 });

// Keep dynamic resource names and opaque IDs usable for extensions.
client.create("items", {}, parent, id);
client.updatePut("address", "", { city: "Rome" }, "customers", "007");
client.delete("address", "", "customers", "007");
client.updatePatch("items", 7, {}, parent, "opaque-id");
client.delete("emails", 7, "/customers/", 12);
client.list("items", { custom: true }, parent, id);
client.listPage("threads", { page: 1 }, "conversations", id);
client.listAll<Customer>("customers", undefined, "organizations", id, { maxPages: 1 });

// A wrapper forwards the pair as one rest tuple, for writes and for lists.
type Parent = [] | [name: string, id: string | number];
const remove = (resource: string, resourceId: number, ...pair: Parent) =>
  client.delete(resource, resourceId, ...pair);
const add = (resource: string, data: unknown, ...pair: Parent) =>
  client.create(resource, data, ...pair);
const list = (resource: string, ...pair: Parent) =>
  client.list(resource, undefined, ...pair);
list("customers");
list("customers", "organizations", 12);
remove("emails", 7, "customers", 12);
remove("customers", 7);
const added: Promise<string | undefined> = add("notes", { text: "Note" }, "conversations", id);

// A sub-resource is optional, and can be requested with or without an ID.
client.get("customers", 12);
client.get("customers", 12, undefined, "", "");
client.get("customers", 12, undefined, "emails");
client.get("customers", 12, undefined, "emails", "");
client.get("customers", 12, undefined, "emails", maybeId);
client.get("customers", 12, undefined, maybeParent);
client.get("customers", 12, undefined, parent, id);
client.get<{ id: string }>("mailboxes", 2, undefined, "views", "view-id");
// @ts-expect-error An ID on its own cannot select a sub-resource.
client.get("customers", 12, undefined, undefined, 7);
// @ts-expect-error An explicit result type must still require the sub-resource name.
client.get<Customer>("customers", 12, undefined, undefined, id);
// @ts-expect-error A literal empty name cannot accompany an ID.
client.get("mailboxes", 2, undefined, "", "view-id");
// @ts-expect-error Narrow the sub-resource name before passing an ID.
client.get("customers", 12, undefined, maybeParent, id);
// @ts-expect-error A null sub-resource name is invalid.
client.get("customers", 12, undefined, null, 7);

// @ts-expect-error The tuple keeps the pair complete.
remove("emails", 7, "customers");
const forward = (resource: string, resourceId: number, name?: string, parentId?: number) =>
  // @ts-expect-error Two optional parameters cannot be passed on as a pair.
  client.updatePatch(resource, resourceId, {}, name, parentId);

// @ts-expect-error An ID alone must never select a top-level write.
client.delete("customers", 7, undefined, 12);
// @ts-expect-error An empty parent name cannot accompany an ID.
client.delete("customers", 7, "", 12);
// @ts-expect-error A parent needs an ID.
client.delete("emails", 7, "customers");
// @ts-expect-error An ID alone cannot be used for creation.
client.create("customers", {}, undefined, 5);
// @ts-expect-error An explicitly undefined ID is missing.
client.create("notes", {}, "conversations", undefined);
// @ts-expect-error Narrow the parent name before a nested write.
client.updatePut("emails", 7, {}, maybeParent, 12);
// @ts-expect-error An empty ID cannot accompany a parent name.
client.updatePut("emails", 7, {}, "customers", "");
// @ts-expect-error Narrow the ID before a nested write.
client.updatePatch("emails", 7, {}, "customers", maybeId);
// @ts-expect-error A parent name cannot be null.
client.updatePatch("emails", 7, {}, null, 12);
// @ts-expect-error Two nulls cannot select a top-level write.
client.delete("customers", 7, null, null);
// @ts-expect-error Only the query can be null when skipping to pagination options.
client.listAll("customers", null, null, null, { maxPages: 1 });
// @ts-expect-error A resource ID is required for a customer email.
client.delete("emails", undefined, "customers", 12);
// @ts-expect-error An empty parent name is invalid even with an undefined ID.
client.create("customers", {}, "", undefined);

// @ts-expect-error List calls cannot discard a parent name.
client.list("customers", undefined, "organizations");
// @ts-expect-error An ID alone must never select the top-level list.
client.listPage("customers", undefined, undefined, 7);
// @ts-expect-error Pagination options cannot make an incomplete pair valid.
client.listAll<Customer>("customers", undefined, undefined, 7, { maxPages: 1 });
// @ts-expect-error The nested route requires a non-empty name.
client.list("customers", undefined, "", 7);
// @ts-expect-error The nested route requires a non-empty ID.
client.listPage("threads", undefined, "conversations", "");
// @ts-expect-error Omitting pagination options still requires a valid parent.
client.listAll("customers", undefined, "", 7);
// @ts-expect-error The nested route still needs its ID without pagination options.
client.listAll("customers", undefined, "organizations", "");
// @ts-expect-error Explicitly undefined parents still use v3 filters.
client.listAll("customers", { page: 1 }, undefined, undefined);
// @ts-expect-error Pagination options cannot enable v2 parameters.
client.listAll("customers", { page: 1 }, undefined, undefined, { maxPages: 1 });
