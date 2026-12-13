import HelpScoutClient from "node-helpscout";
import type {
  ConversationCustomer,
  ConversationCustomField,
  CreateConversationPayload,
  CreateConversationStatus,
  CreateConversationThread,
  CreateThreadType,
  ThreadAttachment,
} from "node-helpscout";

declare const client: HelpScoutClient;

const customer: ConversationCustomer = {
  email: "customer@example.com",
  firstName: "Alex",
  organizationId: 7,
};
const existing: HelpScoutClient.ConversationCustomer = { id: 21 };
const field: ConversationCustomField = { id: 11, value: "standard" };
const fields: HelpScoutClient.ConversationCustomField[] = [field];
const attachment: ThreadAttachment = {
  fileName: "order.txt",
  mimeType: "text/plain",
  data: "MTIz",
};
const status: CreateConversationStatus = "pending";
const statuses: HelpScoutClient.CreateConversationStatus[] = [
  "active",
  status,
  "closed",
];
const threadType: CreateThreadType = "customer";
const first: CreateConversationThread = {
  type: threadType,
  customer,
  text: "When will my order arrive?",
  cc: ["team@example.com"],
  attachments: [attachment],
};
const reply: HelpScoutClient.CreateConversationThread = {
  type: "reply",
  customer: existing,
  text: "It arrives tomorrow.",
  user: 5,
  assignTo: 9,
  draft: true,
  status: "inbox_predefined",
  bcc: ["archive@example.com"],
};
const payload: CreateConversationPayload = {
  subject: "Delivery",
  customer,
  mailboxId: 42,
  type: "email",
  status,
  fields,
  assignTo: null,
  tags: ["delivery"],
  autoReply: false,
  threads: [
    first,
    { type: "note", text: "Checked", user: 5, status: "open" },
    reply,
  ],
};
const chat: HelpScoutClient.CreateConversationPayload = {
  ...payload,
  type: "chat",
  status: "closed",
  user: 12,
  imported: true,
  createdAt: "2026-01-01T10:00:00Z",
  closedAt: "2026-01-01T11:00:00Z",
  threads: [
    {
      type: "chat",
      customer: existing,
      text: "Hello",
      imported: true,
      createdAt: "2026-01-01T10:00:00Z",
    },
  ],
};
const phoneType: HelpScoutClient.CreateThreadType = "phone";
client.createConversation({
  ...payload,
  type: "phone",
  threads: [{ type: phoneType, customer, text: "Call back", draft: true }],
});

// Exercise wrappers that select the thread type at runtime.
declare const kind: CreateThreadType;
const content = { text: "Hello", attachments: [attachment] };
const recipients = { cc: ["team@example.com"], bcc: ["archive@example.com"] };
const dynamicThread = { type: kind, ...content, customer, ...recipients };
// @ts-expect-error Not every thread type can carry a customer and email recipients.
client.createConversation({ ...payload, threads: [dynamicThread] });

function makeThread(type: CreateThreadType): CreateConversationThread {
  switch (type) {
    case "customer":
    case "reply":
      return { type, ...content, customer, ...recipients };
    case "note":
      return { type, ...content, user: 5, status: "pending" };
    case "chat":
    case "phone":
      return { type, ...content, customer };
  }
}
client.createConversation({ ...payload, threads: [makeThread(kind)] });

// Intermediate objects and spreads bypass ordinary excess property checks.
const noteWithCustomer = { type: "note" as const, ...content, customer };
// @ts-expect-error A note cannot carry a customer, even through a variable.
client.createConversation({ ...payload, threads: [noteWithCustomer] });
// @ts-expect-error A note cannot carry email recipients.
const noteWithCc: CreateConversationThread = { type: "note", ...content, ...recipients };
// @ts-expect-error A chat cannot carry email recipients.
const chatWithCc: CreateConversationThread = { type: "chat", ...content, customer, ...recipients };
// @ts-expect-error A phone thread cannot carry email recipients.
const phoneWithCc: CreateConversationThread = { type: "phone", ...content, customer, ...recipients };
// @ts-expect-error Changing an outgoing reply into a customer thread leaves reply-only fields.
const inbound: CreateConversationThread = { ...reply, type: "customer" };

const result: Promise<number | undefined> = client.createConversation(chat);
// @ts-expect-error Neither Resource-ID nor Location is guaranteed to yield an ID.
const guaranteed: Promise<number> = client.createConversation(payload);
// @ts-expect-error The ID is a number, like the IDs on conversation reads.
const header: Promise<string | undefined> = client.createConversation(payload);

// Threads built at run time need no cast.
declare const kinds: CreateThreadType[];
const collected: CreateConversationThread[] = [];
collected.push(makeThread(kind));
client.createConversation({ ...payload, threads: collected });
client.createConversation({ ...payload, threads: kinds.map(makeThread) });
// An empty array compiles. The typed helper rejects it at runtime.
client.createConversation({ ...payload, threads: [] });
const threadsError: HelpScoutClient.HelpScoutValidationErrorCode = "INVALID_CONVERSATION_THREADS";

// The generic API and standalone thread helpers still accept extension fields.
client.create("conversations", { custom: true });
client.addNoteToConversation(42, "Note", { custom: true });
client.addReplyToConversation(42, { customer: {}, text: "Reply", custom: true });

// @ts-expect-error A customer needs an ID or email, even with profile details.
client.createConversation({ ...payload, customer: { firstName: "Alex" } });
// @ts-expect-error mailboxId must be numeric.
client.createConversation({ ...payload, mailboxId: "42" });
// @ts-expect-error A thread type cannot be used as a conversation type.
client.createConversation({ ...payload, type: "reply" });
// @ts-expect-error "all" is a list filter.
client.createConversation({ ...payload, status: "all" });
// @ts-expect-error "spam" is not a creation status.
client.createConversation({ ...payload, status: "spam" });
// @ts-expect-error "open" is not a creation status.
client.createConversation({ ...payload, status: "open" });
// @ts-expect-error Only thread status accepts "inbox_predefined".
client.createConversation({ ...payload, status: "inbox_predefined" });
// @ts-expect-error Custom field values are strings.
const invalidField: ConversationCustomField = { id: 11, value: 123 };
const invalidAttachment: CreateConversationThread = {
  type: "note",
  text: "See attached",
  // @ts-expect-error Thread attachments require fileName.
  attachments: [{ filename: "a", mimeType: "text/plain", data: "YQ==" }],
};
// @ts-expect-error An email conversation cannot contain a thread of type "email".
const email: CreateThreadType = "email";
// @ts-expect-error A reply needs its own customer.
const noRecipient: CreateConversationThread = { type: "reply", text: "Hello" };
// @ts-expect-error A customer thread also needs an ID or email.
const noSender: CreateConversationThread = { type: "customer", text: "Hello", customer: {} };
// @ts-expect-error A note needs text.
const noText: CreateConversationThread = { type: "note" };
// @ts-expect-error Notes have no customer field.
const customerNote: CreateConversationThread = { type: "note", text: "Hi", customer };
// @ts-expect-error Thread statuses exclude the "all" list filter.
const all: CreateConversationThread = { type: "note", text: "Hi", status: "all" };
// @ts-expect-error Chat threads do not accept email recipients.
const chatCc: CreateConversationThread = { type: "chat", customer, text: "Hi", cc: [] };
// @ts-expect-error Phone threads require a customer.
const noCaller: CreateConversationThread = { type: "phone", text: "Call" };
// @ts-expect-error Only reply and phone threads support drafts.
const draft: CreateConversationThread = { type: "customer", customer, text: "Hi", draft: true };
