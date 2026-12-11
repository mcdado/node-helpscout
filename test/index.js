/* eslint-env mocha */

require("dotenv").config();
const assert = require("assert");

const HelpScoutClient = require("../dist/index").default;
const { HelpScoutApiError } = require("../dist/index");

const clientId = process.env.HELPSCOUT_CLIENT_ID;
const clientSecret = process.env.HELPSCOUT_CLIENT_SECRET;

if (!clientId || !clientSecret) {
  throw new Error(
    'Please add HELPSCOUT_CLIENT_ID and HELPSCOUT_CLIENT_SECRET in a file called ".env" in the root of the project'
  );
}

let customerId;
let existingCustomerFirstName;
let conversationId;
let existingConversationId;
let existingConversationNumber;
let mailboxId;

const customer = {
  firstName: "Testing",
  lastName: "Help Scout API",
  emails: [
    {
      type: "work",
      value: "testing" + Date.now() + "@gmail.com",
    },
  ],
};

const conversation = {
  subject: "Subject",
  customer: {
    id: 123456789,
  },
  mailboxId: 166129,
  type: "email",
  status: "closed",
  createdAt: new Date().toISOString().split(".")[0] + "Z",
  threads: [
    {
      type: "customer",
      customer: {
        id: 123456789,
      },
      text: "Hello, Help Scout. How are you?",
    },
  ],
};

let instance;

before(async function () {
  instance = new HelpScoutClient({
    clientId: clientId,
    clientSecret: clientSecret,
  });
  await instance.authenticate();
});

describe("Authentication", function () {
  it("Client Id and Secret should be specified", function () {
    assert.notEqual(clientId, "client-id");
    assert.notEqual(clientSecret, "client-secret");
  });

  it("Should return access token with expiration > now()", async function () {
    await instance.authenticate();
    assert(instance.apiTokens.expiresAt > Date.now());
  });
});

describe("List", function () {
  it("Can List Mailboxes (v2)", async function () {
    const mailboxes = await instance.list("mailboxes");
    mailboxId = mailboxes[0].id;

    assert(
      mailboxes && Array.isArray(mailboxes) && mailboxes.length > 0,
      "No mailboxes found"
    );
  });

  it("Can List Conversations (v3)", async function () {
    const conversations = await instance.list("conversations", {
      status: "all",
    });
    conversationId = conversations[0].id;
    existingConversationId = conversations[0].id;
    existingConversationNumber = conversations[0].number;

    assert(
      conversations && Array.isArray(conversations) && conversations.length > 0,
      "No conversations found"
    );
  });

  it("Can List Conversations Page with Cursor Metadata (v3)", async function () {
    const page = await instance.listPage("conversations", {
      status: "all",
      sortField: "createdAt",
      sortOrder: "desc",
    });

    assert(Array.isArray(page.items) && page.items.length > 0);
    assert.strictEqual(typeof page.hasMore, "boolean");
    assert(page.links && typeof page.links === "object");
  });

  it("Can List Customers (v3)", async function () {
    const customers = await instance.list("customers");
    customerId = customers[0].id;
    existingCustomerFirstName = customers[0].firstName;

    assert(
      customers && Array.isArray(customers) && customers.length > 0,
      "No customers found"
    );
  });

  it("Can List Customers Page with Cursor Metadata (v3)", async function () {
    const page = await instance.listPage("customers");

    assert(Array.isArray(page.items) && page.items.length > 0);
    assert.strictEqual(typeof page.hasMore, "boolean");
    assert(page.links && typeof page.links === "object");
  });
});

describe("Search (v3)", function () {
  it("Can Search Conversations (v3)", async function () {
    const page = await instance.searchPage(
      "conversations",
      "status:active OR status:closed OR status:pending"
    );

    assert(Array.isArray(page.items));
    assert.strictEqual(typeof page.hasMore, "boolean");
    assert(page.links && typeof page.links === "object");
  });

  it("Can Search Customers (v3)", async function () {
    const query = existingCustomerFirstName
      ? `firstName:"${existingCustomerFirstName.replace(/"/g, '\\"')}"`
      : 'firstName:"Testing"';
    const page = await instance.searchPage("customers", query);

    assert(Array.isArray(page.items));
    assert.strictEqual(typeof page.hasMore, "boolean");
    assert(page.links && typeof page.links === "object");
  });
});

describe("Create", function () {
  it("Can Create a Customer", async function () {
    customerId = await instance.create("customers", customer);
    assert(customerId);
  });

  it("Can Create a Conversation", async function () {
    conversation.customer.id = customerId;
    conversation.mailboxId = mailboxId;
    conversation.threads[0].customer.id = customerId;
    conversationId = await instance.create("conversations", conversation);
    assert(conversationId);
  });

  it("Can Create a Note in a Conversation with Create", async function () {
    await instance.create(
      "notes",
      { text: "Buy more pens" },
      "conversations",
      conversationId
    );
    // ensure this runs successfully, nothing returned
  });

  it("Can Create a Note in a Conversation with Helper", async function () {
    await instance.addNoteToConversation(conversationId, "Test Note", {
      imported: true,
      status: "closed",
    });
    // ensure this runs successfully, nothing returned
  });
});

describe("Get", function () {
  it("Get Customer (v2)", async function () {
    const foundCustomer = await instance.get("customers", customerId);
    assert(foundCustomer);
  });

  it("Get Conversation (v3) and lookup via getConversationByNumber()", async function () {
    const foundConversation = await instance.get(
      "conversations",
      conversationId
    );
    assert(foundConversation);

    const byNumber = await instance.getConversationByNumber(
      existingConversationNumber
    );
    assert(byNumber);
    assert.strictEqual(byNumber.id, existingConversationId);
    assert.strictEqual(
      Number(byNumber.number),
      Number(existingConversationNumber)
    );
  });

  it("Supports sendApiRequest() with { version: 'v3' } and wraps 404 in HelpScoutApiError", async function () {
    const res = await instance.sendApiRequest(
      "GET",
      `conversations/${conversationId}`,
      undefined,
      undefined,
      { version: "v3" }
    );
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.id, Number(conversationId));

    await assert.rejects(
      () => instance.get("conversations", 999999999999),
      (err) => err instanceof HelpScoutApiError && err.status === 404
    );
  });

  it("List Conversation Threads (v3)", async function () {
    const threads = await instance.list(
      "threads",
      undefined,
      "conversations",
      conversationId
    );
    assert(Array.isArray(threads) && threads.length > 0, "No threads found");

    const threadsViaGet = await instance.get(
      "conversations",
      conversationId,
      undefined,
      "threads"
    );
    assert(
      Array.isArray(threadsViaGet) && threadsViaGet.length > 0,
      "No threads found via get()"
    );
  });

  it("Get Mailbox (v2)", async function () {
    const mailbox = await instance.get("mailboxes", mailboxId);
    assert(mailbox);
  });
});

describe("PUT and PATCH Update", function () {
  it("PUT Update Customer Name", async function () {
    await instance.updatePut("customers", customerId, {
      firstName: "New Name",
      lastName: "Testing Help Scout API",
    });

    const foundCustomer = await instance.get("customers", customerId);
    assert.equal(foundCustomer.firstName, "New Name");
  });

  it("PATCH Update Conversation Subject", async function () {
    await instance.updatePatch("conversations", conversationId, {
      op: "replace",
      path: "/subject",
      value: "super cool new subject",
    });

    const foundConversation = await instance.get(
      "conversations",
      conversationId
    );
    assert.equal(foundConversation.subject, "super cool new subject");
  });
});

describe("Delete", function () {
  it("Can Delete a Conversation", async function () {
    await instance.delete("conversations", conversationId);
  });
});
