/* eslint-env mocha */

const assert = require("assert");
const axios = require("axios");

const HelpScoutClient = require("../dist/index").default;

function createMockResponse(config, data, status = 200, headers = {}) {
  return {
    data,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers,
    config,
    request: {},
  };
}

function createAxiosHttpError(config, status, data = {}, headers = {}) {
  const response = createMockResponse(config, data, status, headers);
  return new axios.AxiosError(
    `Request failed with status code ${status}`,
    axios.AxiosError.ERR_BAD_RESPONSE,
    config,
    {},
    response
  );
}

function getFullRequestUrl(config) {
  const full = axios.getUri(config);
  return full;
}

describe("Unit Tests — HelpScoutClient v3 Migration", function () {
  let originalGlobalAdapter;

  beforeEach(function () {
    originalGlobalAdapter = axios.defaults.adapter;
  });

  afterEach(function () {
    axios.defaults.adapter = originalGlobalAdapter;
  });

  function setupMockClient(handler, options = {}) {
    let tokenCount = 0;
    const authRequests = [];
    const apiRequests = [];

    axios.defaults.adapter = async (config) => {
      authRequests.push({
        method: (config.method || "GET").toUpperCase(),
        url: config.url,
        params: config.params,
        data: config.data,
        headers: config.headers,
      });
      tokenCount += 1;
      return createMockResponse(config, {
        access_token: `mock-token-${tokenCount}`,
        refresh_token: `mock-refresh-${tokenCount}`,
        token_type: "bearer",
        expires_in: 7200,
      });
    };

    const client = new HelpScoutClient(
      { clientId: "test-client-id", clientSecret: "test-client-secret" },
      options
    );

    client.httpClient.defaults.adapter = async (config) => {
      const record = {
        method: (config.method || "GET").toUpperCase(),
        url: config.url,
        fullUrl: getFullRequestUrl(config),
        params: config.params,
        data: config.data ? JSON.parse(config.data) : undefined,
        headers: config.headers,
      };
      apiRequests.push(record);
      return await handler(record, config);
    };

    return { client, authRequests, apiRequests };
  }

  describe("Configuration & Base URLs", function () {
    it("defaults to v2 and v3 Help Scout base URLs", function () {
      const client = new HelpScoutClient({
        clientId: "id",
        clientSecret: "secret",
      });
      assert.strictEqual(client.options.baseUrl, "https://api.helpscout.net/v2/");
      assert.strictEqual(
        client.options.baseUrlV3,
        "https://api.helpscout.net/v3/"
      );
      assert.strictEqual(client.options.rateLimit, 200);
    });

    it("normalizes custom baseUrl and derives baseUrlV3", function () {
      const client = new HelpScoutClient(
        { clientId: "id", clientSecret: "secret" },
        { baseUrl: "https://sandbox.example.com/v2" }
      );
      assert.strictEqual(
        client.options.baseUrl,
        "https://sandbox.example.com/v2/"
      );
      assert.strictEqual(
        client.options.baseUrlV3,
        "https://sandbox.example.com/v3/"
      );
    });

    it("supports explicit baseUrlV3 override", function () {
      const client = new HelpScoutClient(
        { clientId: "id", clientSecret: "secret" },
        {
          baseUrl: "https://proxy.example.com/hs-v2",
          baseUrlV3: "https://proxy.example.com/hs-v3",
        }
      );
      assert.strictEqual(
        client.options.baseUrl,
        "https://proxy.example.com/hs-v2/"
      );
      assert.strictEqual(
        client.options.baseUrlV3,
        "https://proxy.example.com/hs-v3/"
      );
    });

    it("uses configured baseUrl for OAuth2 token endpoint", async function () {
      const { client, authRequests } = setupMockClient(
        async (_req, config) => createMockResponse(config, {}),
        { baseUrl: "https://sandbox.example.com/v2" }
      );
      await client.authenticate();
      assert.strictEqual(authRequests.length, 1);
      assert.strictEqual(authRequests[0].method, "POST");
      assert.strictEqual(
        authRequests[0].url,
        "https://sandbox.example.com/v2/oauth2/token"
      );
    });

    it("sends credentials in the form body, not in the URL", async function () {
      const { client, authRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {})
      );
      client.apiCredentials = { clientId: "id", clientSecret: "ab&cd+ef=#" };
      await client.authenticate();
      assert.strictEqual(authRequests[0].params, undefined);
      assert.ok(!authRequests[0].url.includes("?"));
      assert.ok(
        String(authRequests[0].headers["Content-Type"]).startsWith(
          "application/x-www-form-urlencoded"
        )
      );
      const body = new URLSearchParams(String(authRequests[0].data));
      assert.strictEqual(body.get("grant_type"), "client_credentials");
      assert.strictEqual(body.get("client_id"), "id");
      assert.strictEqual(body.get("client_secret"), "ab&cd+ef=#");
    });

    it("rejects when the token endpoint returns an unusable response", async function () {
      const client = new HelpScoutClient({ clientId: "id", clientSecret: "s" });
      const bodies = [
        "<html>Bad Gateway</html>",
        "",
        {},
        { access_token: "t" },
        { access_token: "t", expires_in: null },
        { access_token: "t", expires_in: "" },
        { access_token: "t", expires_in: 0 },
        { access_token: "t", expires_in: -10 },
        { access_token: "t", expires_in: true },
        { access_token: "t", expires_in: false },
      ];
      for (const body of bodies) {
        axios.defaults.adapter = async (config) =>
          createMockResponse(config, body);
        await assert.rejects(
          () => client.authenticate(),
          /invalid response from the OAuth2 token endpoint/
        );
        assert.strictEqual(client.apiTokens, undefined);
      }
    });

    it("throws when credentials are empty", async function () {
      const client = new HelpScoutClient({ clientId: "", clientSecret: "" });
      await assert.rejects(
        () => client.authenticate(),
        /Client ID and Client Secret are required/
      );
    });
  });

  describe("v3 vs v2 Endpoint Routing", function () {
    it("routes List Customers to /v3/customers (including legacy empty parent args)", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { customers: [{ id: 1, firstName: "Jane" }] },
          _links: { self: { href: "https://api.helpscout.net/v3/customers" } },
        })
      );

      const customers = await client.list(
        "customers",
        { email: "jane@example.com", firstName: "Jane", cursor: undefined },
        "",
        ""
      );

      assert.strictEqual(customers.length, 1);
      assert.strictEqual(customers[0].id, 1);
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/customers"
      );
      assert.deepStrictEqual(apiRequests[0].params, {
        email: "jane@example.com",
        firstName: "Jane",
      });
    });

    it("keeps Organization Customers on /v2/organizations/{id}/customers", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { customers: [{ id: 2 }] },
          _links: {},
        })
      );

      const customers = await client.list(
        "customers",
        undefined,
        "organizations",
        42
      );

      assert.strictEqual(customers.length, 1);
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v2/organizations/42/customers"
      );
    });

    it("routes List Conversations to /v3/conversations with comma-joined typed filters", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { conversations: [{ id: 10, status: "active" }] },
          _links: {},
        })
      );

      const conversations = await client.list("conversations", {
        inboxId: [100, 200],
        status: ["open", "closed"],
        tag: ["vip", "billing"],
        viewId: "view-uuid-1",
        sortField: "modifiedAt",
        sortOrder: "desc",
        createdSince: "2026-01-01T00:00:00Z",
        modifiedSince: "2026-02-01T00:00:00Z",
        customFieldsByIds: ["123:blue", "456:urgent"],
      });

      assert.strictEqual(conversations.length, 1);
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/conversations"
      );
      assert.deepStrictEqual(apiRequests[0].params, {
        inboxId: "100,200",
        status: "open,closed",
        tag: "vip,billing",
        viewId: "view-uuid-1",
        sortField: "modifiedAt",
        sortOrder: "desc",
        createdSince: "2026-01-01T00:00:00Z",
        modifiedSince: "2026-02-01T00:00:00Z",
        customFieldsByIds: "123:blue,456:urgent",
      });
    });

    it("rejects removed v2 params on auto-routed v3 list() calls without hitting the network", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) =>
          createMockResponse(config, { _embedded: { conversations: [] } })
      );

      await assert.rejects(
        () => client.list("conversations", { query: "status:active" }),
        /Removed v2 query parameter\(s\).*GET \/v3\/conversations.*"query".*search\("conversations"/
      );
      await assert.rejects(
        () => client.listPage("conversations", { mailbox: 123 }),
        /"mailbox".*"inboxId"/
      );
      await assert.rejects(
        () => client.listAll("conversations", { assigned_to: 45 }),
        /"assigned_to".*"assignedId"/
      );
      await assert.rejects(
        () => client.list("conversations", { folder: 99 }),
        /"folder".*"viewId"/
      );
      await assert.rejects(
        () => client.list("conversations", { page: 2 }),
        /"page".*cursor/
      );
      await assert.rejects(
        () => client.list("customers", { query: "email:a@b.com", mailbox: 1, page: 3 }),
        /GET \/v3\/customers.*"query".*"mailbox".*"page"/
      );
      // Also rejects legacy query strings, URLSearchParams, and empty parent args
      await assert.rejects(
        () => client.list("conversations", "mailbox=123&page=2"),
        /"mailbox".*"page"/
      );
      await assert.rejects(
        () =>
          client.list(
            "customers",
            new URLSearchParams({ query: "firstName:John" }),
            "",
            ""
          ),
        /"query".*search\("customers"/
      );

      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);

      // Explicit undefined/null values for removed params are stripped and allowed
      await client.list("conversations", {
        inboxId: 123,
        mailbox: undefined,
        query: null,
      });
      assert.strictEqual(apiRequests.length, 1);
      assert.deepStrictEqual(apiRequests[0].params, { inboxId: 123 });
    });

    it("keeps Organization Conversations on /v2/organizations/{id}/conversations", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { conversations: [{ id: 11 }] },
          _links: {},
        })
      );

      const conversations = await client.list(
        "conversations",
        undefined,
        "organizations",
        99
      );

      assert.strictEqual(conversations.length, 1);
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v2/organizations/99/conversations"
      );
    });

    it("routes List Threads to /v3/conversations/{id}/threads via list() and get()", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: {
            threads: [
              { id: 501, createdBy: { id: 1, type: "system_user" } },
            ],
          },
          _links: {},
          page: { size: 50, totalElements: 1, totalPages: 1, number: 1 },
        })
      );

      const threadsViaList = await client.list(
        "threads",
        { page: 1 },
        "conversations",
        777
      );
      assert.strictEqual(threadsViaList[0].createdBy.type, "system_user");
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/conversations/777/threads"
      );

      const threadsViaPath = await client.list("conversations/777/threads");
      assert.strictEqual(threadsViaPath.length, 1);
      assert.strictEqual(
        apiRequests[1].url,
        "https://api.helpscout.net/v3/conversations/777/threads"
      );

      const threadsViaGet = await client.get(
        "conversations",
        777,
        undefined,
        "threads"
      );
      assert.strictEqual(threadsViaGet.length, 1);
      assert.strictEqual(
        apiRequests[2].url,
        "https://api.helpscout.net/v3/conversations/777/threads"
      );
    });

    it("routes Get Conversation to /v3/conversations/{id} with optional embed", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          id: 55,
          subject: "Hello",
          createdBy: { id: 3, type: "system_user" },
        })
      );

      const convo = await client.get("conversations", 55, ["threads"]);
      assert.strictEqual(convo.id, 55);
      assert.strictEqual(convo.createdBy.type, "system_user");
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/conversations/55?embed=threads"
      );
    });

    it("keeps non-v3 resources and sub-resources on /v2/", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url.includes("/mailboxes/5/folders")) {
          return createMockResponse(config, {
            _embedded: { folders: [{ id: 1 }] },
          });
        }
        if (req.url.includes("/mailboxes/5/views/v1")) {
          return createMockResponse(config, { id: "v1", name: "VIP" });
        }
        if (req.url.includes("/mailboxes/5/views")) {
          return createMockResponse(config, {
            _embedded: { views: [{ id: "v1" }] },
          });
        }
        if (req.url.endsWith("/mailboxes")) {
          return createMockResponse(config, {
            _embedded: { mailboxes: [{ id: 5 }] },
          });
        }
        return createMockResponse(config, { id: 123 });
      });

      await client.list("mailboxes");
      await client.list("views", undefined, "mailboxes", 5);
      const folders = await client.get("mailboxes", 5, "", "folders");
      const view = await client.get("mailboxes", 5, undefined, "views", "v1");
      await client.get("customers", 123, ["emails", "social_profiles"]);
      await client.get("conversations", 55, undefined, "threads", 999);

      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v2/mailboxes"
      );
      assert.strictEqual(
        apiRequests[1].url,
        "https://api.helpscout.net/v2/mailboxes/5/views"
      );
      assert.strictEqual(
        apiRequests[2].url,
        "https://api.helpscout.net/v2/mailboxes/5/folders"
      );
      assert.deepStrictEqual(folders, [{ id: 1 }]);
      assert.strictEqual(
        apiRequests[3].url,
        "https://api.helpscout.net/v2/mailboxes/5/views/v1"
      );
      assert.strictEqual(view.id, "v1");
      assert.strictEqual(
        apiRequests[4].url,
        "https://api.helpscout.net/v2/customers/123?embed=emails&embed=social_profiles"
      );
      assert.strictEqual(
        apiRequests[5].url,
        "https://api.helpscout.net/v2/conversations/55/threads/999"
      );
    });

    it("keeps write endpoints (POST/PUT/PATCH/DELETE) on /v2/", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {}, 201, { "resource-id": "999" })
      );

      const id = await client.create("customers", { firstName: "Test" });
      assert.strictEqual(id, "999");
      await client.addNoteToConversation(55, "A note");
      await client.updatePut("customers", 999, { firstName: "Updated" });
      await client.updatePut("address", "", { city: "Rome" }, "customers", 999);
      await client.updatePatch("conversations", 55, {
        op: "replace",
        path: "/subject",
        value: "New",
      });
      await client.delete("conversations", 55);
      await client.delete("emails", 12, "customers", 999);

      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v2/customers"
      );
      assert.strictEqual(
        apiRequests[1].url,
        "https://api.helpscout.net/v2/conversations/55/notes"
      );
      assert.strictEqual(
        apiRequests[2].url,
        "https://api.helpscout.net/v2/customers/999"
      );
      assert.strictEqual(
        apiRequests[3].url,
        "https://api.helpscout.net/v2/customers/999/address"
      );
      assert.strictEqual(
        apiRequests[4].url,
        "https://api.helpscout.net/v2/conversations/55"
      );
      assert.strictEqual(
        apiRequests[5].url,
        "https://api.helpscout.net/v2/conversations/55"
      );
      assert.strictEqual(
        apiRequests[6].url,
        "https://api.helpscout.net/v2/customers/999/emails/12"
      );
    });

    it("supports list() with explicit search paths and unwraps _embedded properly", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url.includes("conversations/search")) {
          return createMockResponse(config, {
            _embedded: { conversations: [{ id: 101 }] },
            _links: {},
          });
        }
        return createMockResponse(config, {
          _embedded: { customers: [{ id: 202 }] },
          _links: {},
        });
      });

      const convos = await client.list("conversations/search", {
        query: "status:active",
      });
      const custs = await client.list("customers/search", {
        query: 'email:"a@b.com"',
      });

      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/conversations/search"
      );
      assert.deepStrictEqual(convos, [{ id: 101 }]);
      assert.strictEqual(
        apiRequests[1].url,
        "https://api.helpscout.net/v3/customers/search"
      );
      assert.deepStrictEqual(custs, [{ id: 202 }]);
    });

    it("supports legacy query string and URLSearchParams in list()", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { _embedded: { conversations: [] }, _links: {} })
      );

      await client.list("conversations", "?status=active&inboxId=123");
      await client.list("customers", "email=a@b.com");
      await client.list(
        "conversations",
        new URLSearchParams({ tag: "vip", status: "open" })
      );

      assert.strictEqual(
        apiRequests[0].fullUrl,
        "https://api.helpscout.net/v3/conversations?status=active&inboxId=123"
      );
      assert.strictEqual(
        apiRequests[1].fullUrl,
        "https://api.helpscout.net/v3/customers?email=a%40b.com"
      );
      assert.strictEqual(
        apiRequests[2].fullUrl,
        "https://api.helpscout.net/v3/conversations?tag=vip&status=open"
      );
    });

    it("returns an empty array when _embedded is missing", async function () {
      const { client } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { _links: {} })
      );

      const res = await client.list("customers");
      assert.deepStrictEqual(res, []);
    });
  });

  describe("Search Endpoints (v3)", function () {
    it("searches conversations via /v3/conversations/search", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { conversations: [{ id: 301, subject: "VIP issue" }] },
          _links: {
            self: {
              href: "https://api.helpscout.net/v3/conversations/search?query=tag%3Avip",
            },
            next: {
              href: "https://api.helpscout.net/v3/conversations/search?query=tag%3Avip&cursor=abc%3D%3D",
            },
          },
        })
      );

      const page = await client.searchPage(
        "conversations",
        "(NOT status:closed) AND tag:vip",
        {
          sortField: "waitingSince",
          sortOrder: "asc",
          embed: "threads",
        }
      );

      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/conversations/search"
      );
      assert.deepStrictEqual(apiRequests[0].params, {
        query: "(NOT status:closed) AND tag:vip",
        sortField: "waitingSince",
        sortOrder: "asc",
        embed: "threads",
      });
      assert.deepStrictEqual(page.items, [{ id: 301, subject: "VIP issue" }]);
      assert.strictEqual(page.nextCursor, "abc==");
      assert.strictEqual(page.hasMore, true);
    });

    it("searches customers via /v3/customers/search", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { customers: [{ id: 401, firstName: "John" }] },
          _links: {},
        })
      );

      const customers = await client.search(
        "customers",
        '(firstName:"John") OR (phone:5551234)'
      );

      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/customers/search"
      );
      assert.deepStrictEqual(apiRequests[0].params, {
        query: '(firstName:"John") OR (phone:5551234)',
      });
      assert.deepStrictEqual(customers, [{ id: 401, firstName: "John" }]);
    });

    it("validates search resource, non-empty query, and 500-character limit", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) =>
          createMockResponse(config, {
            _embedded: { conversations: [], customers: [] },
            _links: {},
          })
      );

      await assert.rejects(
        () => client.search("mailboxes", "name:Support"),
        /Search is only supported for "conversations" and "customers"/
      );
      await assert.rejects(
        () => client.search("conversations", "   "),
        /non-empty query string is required/
      );

      const overLimitQuery = "a".repeat(501);
      await assert.rejects(
        () => client.search("conversations", overLimitQuery),
        /500-character limit/
      );
      await assert.rejects(
        () => client.searchPage("customers", overLimitQuery),
        /500-character limit/
      );
      await assert.rejects(
        () => client.searchAll("conversations", overLimitQuery),
        /500-character limit/
      );
      await assert.rejects(
        () => client.list("conversations/search", { query: overLimitQuery }),
        /500-character limit/
      );
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);

      // Exactly 500 characters is allowed
      const exactLimitQuery = "a".repeat(500);
      await client.search("conversations", exactLimitQuery);
      assert.strictEqual(apiRequests.length, 1);
      assert.strictEqual(apiRequests[0].params.query, exactLimitQuery);
    });
  });

  describe("Cursor & Page Pagination (listPage, listAll, searchPage, searchAll)", function () {
    it("extracts URL-decoded nextCursor and supports manual cursor pagination without double-encoding", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (!req.params?.cursor) {
          return createMockResponse(config, {
            _embedded: { customers: [{ id: 1 }, { id: 2 }] },
            _links: {
              self: { href: "https://api.helpscout.net/v3/customers" },
              first: { href: "https://api.helpscout.net/v3/customers" },
              next: {
                href: "https://api.helpscout.net/v3/customers?cursor=eyJpZCI6Mn0%3D%3D",
              },
            },
          });
        }
        return createMockResponse(config, {
          _embedded: { customers: [{ id: 3 }] },
          _links: {
            self: {
              href: "https://api.helpscout.net/v3/customers?cursor=eyJpZCI6Mn0%3D%3D",
            },
            first: { href: "https://api.helpscout.net/v3/customers" },
          },
        });
      });

      const page1 = await client.listPage("customers");
      assert.strictEqual(page1.hasMore, true);
      assert.strictEqual(page1.nextCursor, "eyJpZCI6Mn0==");
      assert.strictEqual(page1.page, undefined);
      assert.deepStrictEqual(page1.items, [{ id: 1 }, { id: 2 }]);

      const page2 = await client.listPage("customers", {
        cursor: page1.nextCursor,
      });
      assert.strictEqual(page2.hasMore, false);
      assert.strictEqual(page2.nextCursor, undefined);
      assert.strictEqual(page2.nextUrl, undefined);
      assert.deepStrictEqual(page2.items, [{ id: 3 }]);
      assert.strictEqual(apiRequests[1].params.cursor, "eyJpZCI6Mn0==");
      assert.strictEqual(
        apiRequests[1].fullUrl,
        "https://api.helpscout.net/v3/customers?cursor=eyJpZCI6Mn0%3D%3D"
      );
    });

    it("auto-paginates cursor-based listAll() by following _links.next without duplicating params", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url.includes("cursor=c2")) {
          return createMockResponse(config, {
            _embedded: { conversations: [{ id: 3 }] },
            _links: {
              self: {
                href: "https://api.helpscout.net/v3/conversations?status=active&cursor=c2",
              },
            },
          });
        }
        if (req.url.includes("cursor=c1")) {
          return createMockResponse(config, {
            _embedded: { conversations: [{ id: 2 }] },
            _links: {
              self: {
                href: "https://api.helpscout.net/v3/conversations?status=active&cursor=c1",
              },
              next: {
                href: "https://api.helpscout.net/v3/conversations?status=active&cursor=c2",
              },
            },
          });
        }
        return createMockResponse(config, {
          _embedded: { conversations: [{ id: 1 }] },
          _links: {
            self: {
              href: "https://api.helpscout.net/v3/conversations?status=active",
            },
            next: {
              href: "https://api.helpscout.net/v3/conversations?status=active&cursor=c1",
            },
          },
        });
      });

      const items = await client.listAll("conversations", { status: "active" });

      assert.deepStrictEqual(items, [{ id: 1 }, { id: 2 }, { id: 3 }]);
      assert.strictEqual(apiRequests.length, 3);
      assert.strictEqual(apiRequests[1].params, undefined);
      assert.strictEqual(
        apiRequests[1].url,
        "https://api.helpscout.net/v3/conversations?status=active&cursor=c1"
      );
      assert.strictEqual(apiRequests[2].params, undefined);
      assert.strictEqual(
        apiRequests[2].url,
        "https://api.helpscout.net/v3/conversations?status=active&cursor=c2"
      );
    });

    it("auto-paginates searchAll() across cursor pages", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url.includes("cursor=p2")) {
          return createMockResponse(config, {
            _embedded: { customers: [{ id: 20 }] },
            _links: {},
          });
        }
        return createMockResponse(config, {
          _embedded: { customers: [{ id: 10 }] },
          _links: {
            next: {
              href: "https://api.helpscout.net/v3/customers/search?query=firstName%3AJohn&cursor=p2",
            },
          },
        });
      });

      const results = await client.searchAll("customers", "firstName:John");
      assert.deepStrictEqual(results, [{ id: 10 }, { id: 20 }]);
      assert.strictEqual(apiRequests.length, 2);
    });

    it("auto-paginates page-based endpoints (List Threads v3) and exposes page metadata in listPage()", async function () {
      const { client } = setupMockClient(async (req, config) => {
        if (req.url.includes("page=2")) {
          return createMockResponse(config, {
            _embedded: { threads: [{ id: 2 }] },
            _links: {
              self: {
                href: "https://api.helpscout.net/v3/conversations/10/threads?page=2",
              },
            },
            page: { size: 1, totalElements: 2, totalPages: 2, number: 2 },
          });
        }
        return createMockResponse(config, {
          _embedded: { threads: [{ id: 1 }] },
          _links: {
            self: {
              href: "https://api.helpscout.net/v3/conversations/10/threads?page=1",
            },
            next: {
              href: "https://api.helpscout.net/v3/conversations/10/threads?page=2",
            },
          },
          page: { size: 1, totalElements: 2, totalPages: 2, number: 1 },
        });
      });

      const firstPage = await client.listPage(
        "threads",
        undefined,
        "conversations",
        10
      );
      assert.strictEqual(firstPage.hasMore, true);
      assert.strictEqual(firstPage.nextCursor, undefined);
      assert.deepStrictEqual(firstPage.page, {
        size: 1,
        totalElements: 2,
        totalPages: 2,
        number: 1,
      });

      const allThreads = await client.listAll(
        "threads",
        undefined,
        "conversations",
        10
      );
      assert.deepStrictEqual(allThreads, [{ id: 1 }, { id: 2 }]);
    });

    it("respects maxPages option in listAll() and searchAll()", async function () {
      let pageNum = 0;
      const { client, apiRequests } = setupMockClient(async (_req, config) => {
        pageNum += 1;
        return createMockResponse(config, {
          _embedded: { customers: [{ id: pageNum }] },
          _links: {
            next: {
              href: `https://api.helpscout.net/v3/customers?cursor=c${pageNum + 1}`,
            },
          },
        });
      });

      const zero = await client.listAll("customers", undefined, undefined, undefined, {
        maxPages: 0,
      });
      assert.deepStrictEqual(zero, []);
      assert.strictEqual(apiRequests.length, 0);

      const twoPages = await client.listAll(
        "customers",
        undefined,
        undefined,
        undefined,
        { maxPages: 2 }
      );
      assert.deepStrictEqual(twoPages, [{ id: 1 }, { id: 2 }]);
      assert.strictEqual(apiRequests.length, 2);
    });

    it("guards against duplicate _links.next URLs to prevent infinite loops", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { customers: [{ id: 1 }] },
          _links: {
            self: { href: "https://api.helpscout.net/v3/customers?cursor=same" },
            next: { href: "https://api.helpscout.net/v3/customers?cursor=same" },
          },
        })
      );

      const items = await client.listAll("customers");
      assert.deepStrictEqual(items, [{ id: 1 }]);
      assert.strictEqual(apiRequests.length, 1);
    });
  });

  describe("Authentication & Retry Handling", function () {
    it("automatically authenticates before list() without prior authenticate() call", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) =>
          createMockResponse(config, {
            _embedded: { customers: [] },
            _links: {},
          })
      );

      await client.list("customers");
      assert.strictEqual(authRequests.length, 1);
      assert.strictEqual(
        apiRequests[0].headers.Authorization,
        "Bearer mock-token-1"
      );
    });

    it("re-authenticates once on 401 and retries with the fresh Bearer token", async function () {
      let attempt = 0;
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) => {
          attempt += 1;
          if (attempt === 1) {
            throw createAxiosHttpError(config, 401, { message: "Expired" });
          }
          return createMockResponse(config, {
            _embedded: { conversations: [{ id: 7 }] },
            _links: {},
          });
        }
      );

      const items = await client.list("conversations");
      assert.deepStrictEqual(items, [{ id: 7 }]);
      assert.strictEqual(authRequests.length, 2);
      assert.strictEqual(apiRequests.length, 2);
      assert.strictEqual(
        apiRequests[0].headers.Authorization,
        "Bearer mock-token-1"
      );
      assert.strictEqual(
        apiRequests[1].headers.Authorization,
        "Bearer mock-token-2"
      );
    });

    it("rejects if a retried 401 still fails instead of looping infinitely", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) => {
          throw createAxiosHttpError(config, 401, { message: "Invalid" });
        }
      );

      await assert.rejects(
        () => client.list("conversations"),
        (err) => err.response && err.response.status === 401
      );
      assert.strictEqual(authRequests.length, 2);
      assert.strictEqual(apiRequests.length, 2);
    });

    it("retries on 429 rate limit responses", async function () {
      let attempt = 0;
      const { client, apiRequests } = setupMockClient(
        async (_req, config) => {
          attempt += 1;
          if (attempt === 1) {
            throw createAxiosHttpError(
              config,
              429,
              { message: "Too Many Requests" },
              { "x-ratelimit-retry-after": "0.01" }
            );
          }
          return createMockResponse(config, {
            _embedded: { customers: [{ id: 88 }] },
            _links: {},
          });
        },
        { rateLimit: 5 }
      );

      const items = await client.list("customers");
      assert.deepStrictEqual(items, [{ id: 88 }]);
      assert.strictEqual(apiRequests.length, 2);
    });
  });
});
