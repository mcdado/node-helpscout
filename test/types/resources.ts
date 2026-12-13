import HelpScoutClient from "node-helpscout";
import type {
  Conversation,
  ConversationSource,
  ConversationSourceType,
  ConversationTag,
  ConversationThread,
  Customer,
  HalLink,
  HalLinks,
  SystemUser,
  ThreadState,
} from "node-helpscout";

declare const client: HelpScoutClient;

// The v3 examples omit email, mention and photoUrl.
const actor: SystemUser = {
  id: 7,
  type: "system_user",
  firstName: "AI Agent",
  lastName: "",
  initials: "AA",
  timezone: "UTC",
  role: "user",
  createdAt: "2026-04-22T15:17:33Z",
  updatedAt: "2026-04-22T15:17:33Z",
};
const systemActor: HelpScoutClient.SystemUser = actor;
const actorKind: "system_user" = systemActor.type;
const actorEmail: string | undefined = systemActor.email;
// @ts-expect-error A system user can have no email address.
const requiredEmail: string = systemActor.email;
// @ts-expect-error A regular user has a different discriminator.
const regular: SystemUser = { ...actor, type: "user" };

const created = client.create("customers", { firstName: "Alex" });
const note = client.addNoteToConversation(42, "Checked", { status: "open" });
const reply = client.addReplyToConversation(42, {
  text: "Thanks",
  customer: { id: 8 },
  status: "inbox_predefined",
});
const headers: Promise<string | undefined>[] = [created, note, reply];
// @ts-expect-error A successful creation may return Location alone.
const required: Promise<string> = created;
// @ts-expect-error A note returns the raw thread ID header, not a number.
const numeric: Promise<number | undefined> = note;
// @ts-expect-error A reply can also lack a Resource-ID header.
const guaranteed: Promise<string> = reply;
// @ts-expect-error There is no resourceId wrapper.
const wrapped: Promise<{ resourceId: number }> = reply;

const page: HalLink = { href: "/v3/conversations/42/threads{?page}", templated: true };
const links: HalLinks = { page, custom: { href: "/custom" } };
const template: boolean | undefined = links.page?.templated;
declare const file: HelpScoutClient.ThreadAttachmentMetadata;
const download: string | undefined = file._links?.download?.href;
const data: HalLink | undefined = file._links?.data;
// @ts-expect-error HAL templated is a boolean.
const invalid: HelpScoutClient.HalLink = { href: "/threads", templated: "true" };
// @ts-expect-error Current attachment links do not declare a deprecation URL.
file._links?.["web"]?.deprecation;

const state: ThreadState = "review";
const states: HelpScoutClient.ThreadState[] = ["draft", "published", "bounced", "hidden", state];
// @ts-expect-error The v3 thread state enumeration only lists review.
const legacy: ConversationThread["state"] = "underreview";
const sourceType: ConversationSourceType = "zendesk";
const source: HelpScoutClient.ConversationSource = { type: sourceType, via: "user" };
const sources: HelpScoutClient.ConversationSourceType[] = ["csv", "cvs", "emailfwd", "unknown"];
// A source type added after this list was written still compiles.
const other: ConversationSource = { type: "other", via: "user" };
declare const sourced: Conversation;
const isNew: boolean = sourced.source?.type === "other";
// @ts-expect-error The exported list holds only the documented source types.
const undocumented: ConversationSourceType = "other";
// @ts-expect-error Source actors differ from the full set of assignee types.
const team: ConversationThread["source"] = { type: "web", via: "team" };
const thread: ConversationThread = {
  id: 7,
  type: "message",
  createdAt: "2026-01-01T00:00:00Z",
  status: "pending",
  state,
  source,
  action: { type: "new-action", associatedEntities: { other: true } },
};

declare const conversation: Conversation;
const origin: ConversationSource | undefined = conversation.source;
const tags: HelpScoutClient.ConversationTag[] = conversation.tags ?? [];
for (const tag of tags) {
  const typed: ConversationTag = tag;
  const fill: string = typed.styles?.default.background.fill ?? tag.color;
}

declare const customer: HelpScoutClient.Customer;
const entry: Customer = customer;
const email: string | undefined = entry._embedded?.emails?.[0]?.value;
const value: string | undefined = entry._embedded?.properties?.[0]?.value;
// @ts-expect-error Directory email addresses are embedded as a collection.
entry.email;
const phone: string | undefined = entry._embedded?.phones?.[0]?.value;
// @ts-expect-error Phone numbers are embedded too. The field belongs to the create payload.
entry.phone;
