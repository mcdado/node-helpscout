import HelpScoutClient, { isConversationMergeEvent } from "node-helpscout";
import type {
  Conversation,
  ConversationMergeEvent,
  ConversationPerson,
  ConversationStatus,
  ConversationStatusValue,
  ConversationThread,
  ConversationThreadAction,
  ConversationWithThreads,
  GetConversationOptions,
  GetConversationThreadsOptions,
  Mailbox,
  ThreadActionEntities,
  ThreadAttachment,
  ThreadAttachmentMetadata,
  UpdateConversationPayload,
  User,
} from "node-helpscout";

declare const client: HelpScoutClient;

function checkStatus(conversation: Conversation, thread: ConversationThread) {
  const status: ConversationStatusValue = conversation.status;
  const fromThread: HelpScoutClient.ConversationStatusValue | undefined = thread.status;
  const filters: ConversationStatus[] = ["all", "open", status, "spam"];
  client.list("conversations", { status: filters });
  client.updateConversation(conversation.id, {
    op: "replace",
    path: "/status",
    value: conversation.status,
  });
  // @ts-expect-error List filters cannot occur on a conversation.
  const all: Conversation["status"] = "all";
  // @ts-expect-error Open groups active and pending conversations.
  const open: Conversation["status"] = "open";
  // @ts-expect-error A thread status on a read cannot be a list filter.
  const group: ConversationThread["status"] = "open";
  // @ts-expect-error Status updates require a concrete value.
  client.updateConversation(42, { op: "replace", path: "/status", value: "open" });
}

async function readMergedConversation(id: string) {
  const plain: Conversation = await client.getConversation(id);
  // @ts-expect-error Plain reads do not guarantee embedded threads.
  const missing: ConversationWithThreads = await client.getConversation(id);
  const options = { embed: "threads" } as const satisfies GetConversationOptions;
  const params: HelpScoutClient.GetConversationOptions = options;
  const embedded: ConversationWithThreads = await client.getConversation(plain.id, options);
  const inline = await client.getConversation(plain.id, { embed: "threads" });
  const inlineThreads: ConversationThread[] = inline._embedded.threads;
  const first: ConversationMergeEvent | undefined =
    [null, undefined, ...inlineThreads].find(isConversationMergeEvent);
  const full: HelpScoutClient.ConversationWithThreads = embedded;
  const events: ConversationMergeEvent[] = full._embedded.threads.filter(isConversationMergeEvent);
  const paging: GetConversationThreadsOptions = { resolveMerged: true, maxPages: 2, delayMs: 1 };
  const config: HelpScoutClient.GetConversationThreadsOptions = paging;
  const threads: ConversationThread[] = await client.getConversationThreads(id, config);
  // @ts-expect-error Only threads can be embedded on a conversation.
  client.getConversation(id, { embed: "users" });
  // @ts-expect-error This option applies only to thread listings.
  client.getConversation(id, { resolveMerged: true });
  // @ts-expect-error Merged thread resolution is a boolean opt-in.
  client.getConversationThreads(id, { resolveMerged: "true" });
  // @ts-expect-error Generic pagination options do not include merge resolution.
  client.listAll("customers", undefined, undefined, undefined, { resolveMerged: true });
}

async function readConversation(oldId: string) {
  const id: number = await client.resolveConversationId(oldId);
  const conversation: HelpScoutClient.Conversation =
    await client.get<Conversation>("conversations", id, "threads");
  const match: Conversation | null =
    await client.getConversationByNumber<Conversation>(conversation.number);
  const mailboxes: HelpScoutClient.Mailbox[] = await client.listAll<Mailbox>("mailboxes");
  const users: HelpScoutClient.User[] = await client.list<User>("users");
  const threads = await client.getConversationThreads(id, { maxPages: 2, delayMs: 5 });
  const page: HelpScoutClient.ConversationThread[] = threads;
  const merges: ConversationMergeEvent[] = threads.filter(isConversationMergeEvent);
  for (const event of merges) {
    const line: "lineitem" = event.type;
    const action: "merged" = event.action.type;
    const originalId: number = event.action.associatedEntities.originalConversation;
    const text: string | undefined = event.action.text;
  }
  for (const thread of threads) {
    const original: number | undefined = thread.action?.associatedEntities?.originalConversation;
    if (thread.type === "lineitem") {
      // @ts-expect-error Events can omit status.
      const required: string = thread.status;
    } else {
      const status: string = thread.status;
    }
    const author: ConversationPerson | undefined = thread.createdBy;
    const text: string | undefined = thread.body;
    // @ts-expect-error A thread can be an event with no message body.
    const required: string = thread.body;
    // @ts-expect-error Replies are returned as messages.
    if (thread.type === "reply") continue;
    for (const file of thread._embedded?.attachments ?? []) {
      const meta: HelpScoutClient.ThreadAttachmentMetadata = file;
      const filename: string = file.filename;
      // @ts-expect-error The API returns filename on reads.
      file.fileName;
      // @ts-expect-error Attachment data must be fetched separately.
      file.data;
    }
  }
}

const merge: HelpScoutClient.ConversationMergeEvent = {
  id: 8,
  type: "lineitem",
  createdAt: "2026-01-01T10:00:00Z",
  action: { type: "merged", associatedEntities: { originalConversation: 42 } },
};
const moved: ConversationThread = { ...merge, type: "customer", status: "active" };
// @ts-expect-error A moved customer message is not a merge event.
const event: ConversationMergeEvent = moved;
// @ts-expect-error Message threads require a status.
const missingStatus: ConversationThread = { id: 9, type: "message", createdAt: merge.createdAt };
const other: HelpScoutClient.ConversationThreadAction = {
  type: "another-action",
  associatedEntities: { otherEntity: 12 },
};
const entities: ThreadActionEntities = { user: 2, workflow: 8, inbox: 12, extra: "future" };
const associated: HelpScoutClient.ThreadActionEntities = entities;
const workflow: number | undefined = associated.workflow;
const userId: number | undefined = associated.user;
const inbox: number | undefined = associated.inbox;
// @ts-expect-error Unknown entity keys require narrowing.
const extra: number = associated.extra;
// @ts-expect-error Workflow IDs are numbers.
entities.workflow = "8";
// @ts-expect-error Inbox IDs are numbers.
entities.inbox = "12";
// @ts-expect-error User IDs are numbers.
entities.user = { id: 2 };
const action: ConversationThreadAction = other;
// @ts-expect-error An original conversation ID must be numeric.
action.associatedEntities = { originalConversation: "42" };
// @ts-expect-error A merge event guarantees a source ID.
const incomplete: ConversationMergeEvent = { ...merge, action: { type: "merged" } };

const system: HelpScoutClient.ConversationPerson = { id: 7, type: "system_user" };
const file: ThreadAttachmentMetadata = {
  id: 9,
  filename: "note.txt",
  mimeType: "text/plain",
  state: "valid",
};
const note: ConversationThread = {
  id: 12,
  createdAt: "2026-01-01T10:00:00Z",
  createdBy: system,
  assignedTo: { id: 13, type: "team" },
  type: "note",
  status: "pending",
  _embedded: { attachments: [file] },
};

const upload: ThreadAttachment = {
  fileName: "note.txt",
  mimeType: "text/plain",
  data: "bm90ZQ==",
};
const attachment: HelpScoutClient.ThreadAttachment = upload;
const uploaded: Promise<void> = client.uploadThreadAttachment("42", note.id, attachment);
client.uploadThreadAttachment(42, "12", upload);
// @ts-expect-error Read metadata lacks fileName and base64 data.
client.uploadThreadAttachment(42, 12, file);
// @ts-expect-error Uploads require fileName, even when data is provided.
client.uploadThreadAttachment(42, 12, { ...file, data: "bm90ZQ==" });
// @ts-expect-error Base64 data is required.
client.uploadThreadAttachment(42, 12, { fileName: "note.txt", mimeType: "text/plain" });
// @ts-expect-error A thread ID is required, not the entire thread.
client.uploadThreadAttachment(42, note, upload);

const patches: UpdateConversationPayload[] = [
  { op: "replace", path: "/subject", value: "Updated" },
  { op: "replace", path: "/primaryCustomer.id", value: 7 },
  { op: "replace", path: "/draft", value: true },
  { op: "move", path: "/mailboxId", value: 9 },
  { op: "replace", path: "/status", value: "closed" },
  { op: "replace", path: "/assignTo", value: 22 },
  { op: "remove", path: "/assignTo" },
];
for (const patch of patches) {
  const operation: HelpScoutClient.UpdateConversationPayload = patch;
  const result: Promise<void> = client.updateConversation("42", operation);
}

// @ts-expect-error The helper accepts one patch at a time.
client.updateConversation(42, patches);
// @ts-expect-error Moving inboxes requires the move operation.
client.updateConversation(42, { op: "replace", path: "/mailboxId", value: 9 });
// @ts-expect-error A draft flag must be a boolean.
client.updateConversation(42, { op: "replace", path: "/draft", value: "true" });
// @ts-expect-error A customer ID is numeric.
client.updateConversation(42, { op: "replace", path: "/primaryCustomer.id", value: "9" });
// @ts-expect-error A status change requires a concrete status.
client.updateConversation(42, { op: "replace", path: "/status", value: "all" });
// @ts-expect-error Thread-specific statuses are invalid on a conversation patch.
client.updateConversation(42, { op: "replace", path: "/status", value: "inbox_predefined" });
// @ts-expect-error Replacing a subject requires a value.
client.updateConversation(42, { op: "replace", path: "/subject" });
const removeWithId = { op: "remove", path: "/assignTo", value: 2 } as const;
// @ts-expect-error An unassignment does not take a value, even through a variable.
client.updateConversation(42, removeWithId);
// @ts-expect-error Use the generic method for arbitrary endpoints.
client.updateConversation(42, { op: "add", path: "/tags", value: "vip" });
client.updatePatch("conversations", 42, { op: "add", path: "/tags", value: "vip" });
