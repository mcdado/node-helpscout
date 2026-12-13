/* eslint-env mocha */

const assert = require("assert");
const util = require("util");
const axios = require("axios");

const {
  default: HelpScoutClient,
  HelpScoutApiError,
  HelpScoutValidationError,
  isConversationMergeEvent,
  MAX_SEARCH_QUERY_LENGTH,
} = require("..");

/** Check the public error contract, including what is safe to log. */
function validationError(code, field, message, lengths = {}) {
  return (err) => {
    assert.ok(err instanceof Error);
    assert.ok(err instanceof HelpScoutValidationError);
    assert.ok(!(err instanceof HelpScoutApiError));
    assert.match(err.message, message);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(err)), {
      name: "HelpScoutValidationError",
      code,
      field,
      ...lengths,
    });
    for (const key of ["status", "statusCode", "response", "cause", "input"]) {
      assert.ok(!(key in err));
    }
    assert.doesNotMatch(
      util.inspect(err, { showHidden: true }),
      /private@example\.com|evil\.example\.com|test-client-id|test-client-secret/i
    );
    return true;
  };
}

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
        timeout: config.timeout,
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
        timeout: config.timeout,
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
      assert.strictEqual(client.options.timeout, 30000);
      assert.strictEqual(client.options.maxRetries, 3);
      assert.strictEqual(client.options.includeErrorDetails, false);
    });

    it("applies configured timeout and maxRetries to API and OAuth2 requests", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) =>
          createMockResponse(config, { _embedded: { mailboxes: [] } }),
        { timeout: 4500, maxRetries: 1 }
      );

      assert.strictEqual(client.options.timeout, 4500);
      assert.strictEqual(client.options.maxRetries, 1);

      await client.list("mailboxes");
      assert.strictEqual(authRequests[0].timeout, 4500);
      assert.strictEqual(apiRequests[0].timeout, 4500);
    });

    it("subtracts a 60s safety buffer from expiresAt and refreshes proactively", async function () {
      let tokenNum = 0;
      const client = new HelpScoutClient({ clientId: "id", clientSecret: "s" });
      axios.defaults.adapter = async (config) => {
        tokenNum += 1;
        return createMockResponse(config, {
          access_token: `tok-${tokenNum}`,
          refresh_token: `ref-${tokenNum}`,
          token_type: "bearer",
          expires_in: tokenNum === 1 ? 7200 : 30,
        });
      };

      const before = Date.now();
      await client.authenticate();
      const after = Date.now();

      // 7200s - 60s = 7140s = 7140000ms
      assert.ok(client.apiTokens.expiresAt >= before + 7140000);
      assert.ok(client.apiTokens.expiresAt <= after + 7140000);

      // Force token into the buffered window and verify proactive refresh
      client.apiTokens.expiresAt = Date.now() - 1;
      await client.authenticate();
      assert.strictEqual(tokenNum, 2);
      // 30s token is already inside the 60s safety buffer, so next call refreshes again
      assert.ok(client.apiTokens.expiresAt <= Date.now());
      await client.authenticate();
      assert.strictEqual(tokenNum, 3);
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
          {
            constructor: Error,
            message: /invalid response from the OAuth2 token endpoint/,
          }
        );
        assert.strictEqual(client.apiTokens, undefined);
      }
    });

    it("identifies missing credentials before sending a token request", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      const credentials = client.apiCredentials;
      for (const field of ["clientId", "clientSecret"]) {
        client.apiCredentials = { ...credentials, [field]: "" };
        await assert.rejects(
          () => client.authenticate(),
          validationError(
            "MISSING_CREDENTIALS",
            field,
            /Client ID and Client Secret are required/
          )
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });
  });

  describe("Parent resource arguments", function () {
    for (const [method, args] of [
      ["create", ["customers", {}]],
      ["updatePut", ["emails", 7, {}]],
      ["updatePatch", ["emails", 7, {}]],
      ["delete", ["customers", 7]],
      ["list", ["customers", undefined]],
      ["listPage", ["customers", undefined]],
      ["listAll", ["customers", undefined]],
    ]) {
      it(`rejects invalid parent pairs in ${method}() before authentication`, async function () {
        const { client, authRequests, apiRequests } = setupMockClient();
        client.authenticate = async () => assert.fail("Unexpected authentication");
        const invalidParent = validationError(
          "UNSUPPORTED_PARAMETER", "parentResource", /parentResource/
        );
        const invalidId = validationError(
          "INVALID_RESOURCE_ID", "parentResourceId", /valid parentResourceId/
        );
        const invalidNames = [undefined, "", null, false, 0, 23, {}, [], "  ", "///", "/ /", " / "];
        // A URL parser would read these as path syntax and change the target.
        invalidNames.push("..", ".", "%2E%2e", "customers/..", "../customers", "#", "a?b", "a\\b");
        for (const parent of invalidNames) {
          await assert.rejects(() => client[method](...args, parent, 12), invalidParent);
        }
        await assert.rejects(() => client[method](...args, null, null), invalidParent);
        await assert.rejects(() => client[method](...args, "", ""), invalidParent);
        await assert.rejects(() => client[method](...args, undefined, "id"), invalidParent);
        await assert.rejects(() => client[method](...args, undefined, ""), invalidParent);
        await assert.rejects(() => client[method](...args, ""), invalidParent);
        await assert.rejects(() => client[method](...args, "organizations"), invalidId);
        for (const id of [undefined, null, "", "  ", false, {}, [12], NaN, Infinity]) {
          await assert.rejects(() => client[method](...args, "organizations", id), invalidId);
        }
        for (const id of ["..", " . ", "%2e%2E", ".%2e", "12/..", "12/34", "#", "12?x", "12\\.."]) {
          await assert.rejects(() => client[method](...args, "organizations", id), invalidId);
        }
        assert.strictEqual(authRequests.length, 0);
        assert.strictEqual(apiRequests.length, 0);
      });
    }

    it("keeps omitted and undefined parent arguments on top-level routes", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { _embedded: { customers: [] } })
      );
      await client.create("customers", {}, undefined, undefined);
      await client.delete("customers", 7);
      await client.list("customers");
      await client.listPage("customers", undefined, undefined, undefined);
      await client.listAll("customers", undefined, undefined, undefined, { maxPages: 1 });
      await client.listAll("customers", null, undefined, undefined, { maxPages: 1 });
      assert.deepStrictEqual(apiRequests.map((req) => new URL(req.url).pathname), [
        "/v2/customers",
        "/v2/customers/7",
        "/v3/customers",
        "/v3/customers",
        "/v3/customers",
        "/v3/customers",
      ]);
    });

    it("rejects empty parents even when listAll would skip the request", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      await assert.rejects(
        () => client.listAll("customers", null, "", "", { maxPages: 0 }),
        validationError("UNSUPPORTED_PARAMETER", "parentResource", /parentResource/)
      );
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("rejects null mixed with undefined or an empty string", async function () {
      const { client, apiRequests } = setupMockClient();
      const invalidParent = validationError(
        "UNSUPPORTED_PARAMETER", "parentResource", /parentResource/
      );
      for (const pair of [[null], [null, undefined], [null, ""], [undefined, null], ["", null]]) {
        await assert.rejects(() => client.delete("customers", 7, ...pair), invalidParent);
        await assert.rejects(() => client.list("customers", undefined, ...pair), invalidParent);
      }
      assert.strictEqual(apiRequests.length, 0);
    });

    it("trims padded parent names and IDs and keeps dotted or nested names", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { _embedded: { items: [] } }, 201)
      );
      await client.delete("emails", 7, " /customers/ ", " 12 ");
      await client.create("items", {}, "extension/v1.2", "id.with..dots");
      await client.addNoteToConversation(" 55 ", "Note");
      await client.addReplyToConversation("\t55\n", { customer: { id: 42 }, text: "Reply" });
      await client.list("items", undefined, "extension", "%2e%2e-suffix");
      assert.deepStrictEqual(apiRequests.map((req) => new URL(req.url).pathname), [
        "/v2/customers/12/emails/7",
        "/v2/extension/v1.2/id.with..dots/items",
        "/v2/conversations/55/notes",
        "/v2/conversations/55/reply",
        "/v2/extension/%2e%2e-suffix/items",
      ]);
    });

    it("keeps nested routes, string IDs and normalized parent names", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { _embedded: { threads: [], customers: [] } })
      );
      await client.delete("emails", 7, "/customers/", 12);
      await client.updatePatch("items", 7, {}, "extension", "opaque-id");
      await client.listPage("threads", { page: 1 }, "/conversations/", "0055");
      await client.listAll("customers", undefined, "organizations", 7, { maxPages: 1 });
      assert.deepStrictEqual(apiRequests.map((req) => new URL(req.url).pathname), [
        "/v2/customers/12/emails/7",
        "/v2/extension/opaque-id/items/7",
        "/v3/conversations/0055/threads",
        "/v2/organizations/7/customers",
      ]);
    });
  });

  describe("Resource ID path segments", function () {
    const invalidIds = [
      undefined, null, "", "  ", false, {}, [12], NaN, Infinity,
      ".", "..", " .. ", "%2e", ".%2E", "%2e.", "%2E%2e",
      "12/..", "12/34", "12\\34", "12?x", "12#fragment",
    ];

    for (const [method, args] of [
      ["get", (id) => ["customers", id]],
      ["updatePut", (id) => ["emails", id, {}, "customers", 12]],
      ["updatePatch", (id) => ["emails", id, {}, "customers", 12]],
      ["delete", (id) => ["emails", id, "customers", 12]],
    ]) {
      it(`rejects invalid resourceId in ${method}() before authentication`, async function () {
        const { client, authRequests, apiRequests } = setupMockClient();
        client.authenticate = async () => assert.fail("Unexpected authentication");
        for (const id of invalidIds) {
          await assert.rejects(
            () => client[method](...args(id)),
            validationError("INVALID_RESOURCE_ID", "resourceId", /valid resourceId/)
          );
        }
        assert.strictEqual(authRequests.length, 0);
        assert.strictEqual(apiRequests.length, 0);
      });
    }

    it("validates a supplied subResourceId before authentication", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      for (const id of invalidIds) {
        if (id === undefined || id === "") continue;
        await assert.rejects(
          () => client.get("customers", 12, undefined, "emails", id),
          validationError("INVALID_RESOURCE_ID", "subResourceId", /valid subResourceId/)
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("rejects a subResourceId without a usable subResource before authentication", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      client.authenticate = async () => assert.fail("Unexpected authentication");
      for (const name of [undefined, "", "  ", "///", " / / ", null, false, 0, {}, "..", "views?x"]) {
        await assert.rejects(
          () => client.get("mailboxes", 12, undefined, name, 7),
          validationError("UNSUPPORTED_PARAMETER", "subResource", /subResource/)
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("preserves opaque IDs and the optional sub-resource ID", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {})
      );
      await client.get("mailboxes", " 007 ", undefined, "views", " v1.2 ");
      await client.get("conversations", " 42 ", undefined, "threads", "");
      await client.get("customers", 12, undefined, "", "");
      await client.get("customers", 12, undefined, "/emails/");
      await client.updatePut("emails", " 007 ", {}, "customers", 12);
      await client.updatePatch("custom", "id.with..dots", {});
      await client.delete("emails", " email-1 ", "customers", 12);
      assert.deepStrictEqual(apiRequests.map((req) => new URL(req.url).pathname), [
        "/v2/mailboxes/007/views/v1.2",
        "/v3/conversations/42/threads",
        "/v2/customers/12",
        "/v2/customers/12/emails",
        "/v2/customers/12/emails/007",
        "/v2/custom/id.with..dots",
        "/v2/customers/12/emails/email-1",
      ]);
    });

    it("omits a child ID only on routes that end in the resource name", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {}, 204)
      );
      await client.updatePut("/address/", "", { city: "Rome" }, "/customers/", 12);
      await client.delete("address", "", "customers", 12);
      await client.updatePut("tags", "", { tags: [] }, "conversations", 42);
      await client.updatePut("conversations/42/fields", "", { fields: [] });
      await client.updatePatch("properties", "", [], "customers", 12);
      await client.updatePut("routing", "", {}, "mailboxes", 3);
      await client.updatePatch("schedule", "", {}, "conversations/42/threads", 5);
      await client.delete("schedule", "", "conversations/42/threads", 5);
      await client.updatePut("address", undefined, {}, "customers", 12);
      assert.deepStrictEqual(apiRequests.map((req) => [req.method, new URL(req.url).pathname]), [
        ["PUT", "/v2/customers/12/address"],
        ["DELETE", "/v2/customers/12/address"],
        ["PUT", "/v2/conversations/42/tags"],
        ["PUT", "/v2/conversations/42/fields"],
        ["PATCH", "/v2/customers/12/properties"],
        ["PUT", "/v2/mailboxes/3/routing"],
        ["PATCH", "/v2/conversations/42/threads/5/schedule"],
        ["DELETE", "/v2/conversations/42/threads/5/schedule"],
        ["PUT", "/v2/customers/12/address"],
      ]);
    });

    for (const [resource, parent, id, body] of [
      ["status", "users", 4, { status: "away" }],
      ["members", "teams", 10, { addedUserIds: [1], deletedUserIds: [2] }],
      ["snooze", "conversations", 99, {
        snoozedUntil: "2030-01-01T10:00:00Z", unsnoozeOnCustomerReply: true,
      }],
      ["schedule", "conversations/99/threads", 500, {
        scheduledFor: "2030-01-01T10:00:00Z", unscheduleOnCustomerReply: true,
      }],
    ]) {
      it(`allows PUT on ${resource} without a trailing item ID`, async function () {
        const { client, apiRequests } = setupMockClient(async (_req, config) =>
          createMockResponse(config, {}, 204)
        );
        const path = `${parent}/${id}/${resource}`;
        await client.updatePut(resource, "", body, parent, id);
        await client.updatePut(path, "", body);
        await client.updatePut(resource, undefined, body, parent, id);
        assert.strictEqual(apiRequests.length, 3);
        for (const request of apiRequests) {
          assert.strictEqual(request.method, "PUT");
          assert.strictEqual(request.url, `https://api.helpscout.net/v2/${path}`);
          assert.deepStrictEqual(request.data, body);
        }
      });
    }

    it("deletes a snooze without a final slash or item ID", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {}, 204)
      );
      await client.delete("snooze", "", "conversations", 99);
      await client.delete("/conversations/99/snooze/", "");
      assert.strictEqual(apiRequests.length, 2);
      for (const request of apiRequests) {
        assert.strictEqual(request.method, "DELETE");
        assert.strictEqual(request.url, "https://api.helpscout.net/v2/conversations/99/snooze");
      }
    });

    it("limits the missing ID exceptions to the documented methods and paths", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      for (const call of [
        () => client.delete("members", "", "teams", 10),
        () => client.delete("status", "", "users", 4),
        () => client.updatePatch("snooze", "", {}, "conversations", 99),
        () => client.updatePut("schedule", "", {}, "conversations", 99),
        () => client.updatePut("status", "", {}, "extension", 4),
        () => client.delete("snooze", "..", "conversations", 99),
      ]) {
        await assert.rejects(
          call,
          validationError("INVALID_RESOURCE_ID", "resourceId", /valid resourceId/)
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("rejects resource names that read as URL syntax before authentication", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      client.authenticate = async () => assert.fail("Unexpected authentication");
      const invalidResource = validationError(
        "UNSUPPORTED_PARAMETER", "resource", /valid resource name/
      );
      const names = [
        "..", ".", "%2E%2e", "../conversations", "customers/..", "teams/../members",
        "customers#", "customers?page=2", "customers/12#ignored/address", "a\\b",
        "", "  ", "///", undefined, null, 7, {},
      ];
      for (const name of names) {
        for (const call of [
          () => client.create(name, {}),
          () => client.create(name, {}, "customers", 5),
          () => client.updatePut(name, 7, {}),
          () => client.updatePut(name, "", {}),
          () => client.updatePatch(name, 7, {}, "customers", 5),
          () => client.delete(name, 7),
          () => client.get(name, 7),
          () => client.list(name),
          () => client.listPage(name, undefined, "customers", 5),
          () => client.listAll(name, undefined, undefined, undefined, { maxPages: 1 }),
        ]) {
          await assert.rejects(call, invalidResource);
        }
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("keeps nested, dotted and padded resource names", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { _embedded: { emails: [], "v1.2": [] } }, 201)
      );
      await client.create(" /customers/ ", {});
      await client.delete("customers/12/emails", 7);
      await client.updatePatch("extension/v1.2", 7, {});
      await client.list("/customers/12/emails/");
      await client.get("extension/v1.2", "id..7");
      assert.deepStrictEqual(apiRequests.map((req) => new URL(req.url).pathname), [
        "/v2/customers",
        "/v2/customers/12/emails/7",
        "/v2/extension/v1.2/7",
        "/v2/customers/12/emails",
        "/v2/extension/v1.2/id..7",
      ]);
    });

    it("does not generalize the address exception to missing or unsafe IDs", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      for (const call of [
        () => client.updatePut("customers", "", {}),
        () => client.delete("address", ""),
        () => client.delete("address", "", "organizations", 12),
        () => client.updatePatch("address", "", {}, "customers", 12),
        () => client.updatePut("address", "..", {}, "customers", 12),
        () => client.delete("address", "%2e%2e", "customers", 12),
      ]) {
        await assert.rejects(
          call,
          validationError("INVALID_RESOURCE_ID", "resourceId", /valid resourceId/)
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });
  });

  describe("v3 vs v2 Endpoint Routing", function () {
    it("routes List Customers without a parent to /v3/customers", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { customers: [{ id: 1, firstName: "Jane" }] },
          _links: { self: { href: "https://api.helpscout.net/v3/customers" } },
        })
      );

      const customers = await client.list(
        "customers",
        { email: "jane@example.com", firstName: "Jane", cursor: undefined }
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
        inboxId: [100],
        contactId: [10, 20],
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
        inboxId: "100",
        contactId: "10,20",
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
        validationError("UNSUPPORTED_PARAMETER", "mailbox", /"mailbox".*"inboxId"/)
      );
      await assert.rejects(
        () => client.listAll("conversations", { assigned_to: 45 }),
        validationError(
          "UNSUPPORTED_PARAMETER",
          "assigned_to",
          /"assigned_to".*"assignedId"/
        )
      );
      await assert.rejects(
        () => client.list("conversations", { folder: 99 }),
        validationError("UNSUPPORTED_PARAMETER", "folder", /"folder".*"viewId"/)
      );
      await assert.rejects(
        () => client.list("conversations", { page: 2 }),
        validationError("UNSUPPORTED_PARAMETER", "page", /"page".*cursor/)
      );
      await assert.rejects(
        () =>
          client.list("customers", {
            page: 3,
            query: "email:private@example.com",
            mailbox: 1,
          }),
        validationError(
          "UNSUPPORTED_PARAMETER",
          "query",
          /GET \/v3\/customers.*"query".*"mailbox".*"page"/
        )
      );
      // Check both raw query strings and URLSearchParams on top-level lists.
      await assert.rejects(
        () => client.list("conversations", "mailbox=123&page=2"),
        /"mailbox".*"page"/
      );
      await assert.rejects(
        () =>
          client.list(
            "customers",
            new URLSearchParams({ query: "firstName:John" }),
            undefined,
            undefined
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

    it("returns the single v2 customer address from get() unchanged", async function () {
      const address = {
        city: "Example",
        lines: ["1 Example Street"],
        _links: { self: { href: "/v2/customers/42/address" } },
      };
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, address)
      );

      const result = await client.get("customers", "42", undefined, "address");
      assert.deepStrictEqual(result, address);
      assert.strictEqual(apiRequests[0].method, "GET");
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v2/customers/42/address"
      );
    });

    it("routes List and Get System Users to /v3/system-users with page pagination", async function () {
      const page = (number) => ({
        _embedded: { system_users: [{ id: 150000 + number, type: "system_user" }] },
        _links:
          number === 1
            ? { next: { href: "https://api.helpscout.net/v3/system-users?page=2" } }
            : {},
        page: { number, size: 1, totalElements: 2, totalPages: 2 },
      });
      const { client, apiRequests } = setupMockClient(async (req, config) =>
        createMockResponse(
          config,
          req.url.endsWith("/155250")
            ? { id: 155250, type: "system_user" }
            : page(req.url.includes("page=2") ? 2 : 1)
        )
      );

      const first = await client.listPage("/system-users/", { page: 1 });
      assert.deepStrictEqual(first.items, [{ id: 150001, type: "system_user" }]);
      assert.strictEqual(first.page.totalPages, 2);
      // A page that was serialized loses its private key and infers it from the URL.
      const second = await client.fetchNextPage(JSON.parse(JSON.stringify(first)));
      assert.deepStrictEqual(second.items, [{ id: 150002, type: "system_user" }]);
      const all = await client.listAll("system-users");
      assert.deepStrictEqual(all.map((user) => user.id), [150001, 150002]);
      const one = await client.get("system-users", 155250);
      assert.strictEqual(one.id, 155250);

      assert.deepStrictEqual(apiRequests.map((req) => req.url), [
        "https://api.helpscout.net/v3/system-users",
        "https://api.helpscout.net/v3/system-users?page=2",
        "https://api.helpscout.net/v3/system-users",
        "https://api.helpscout.net/v3/system-users?page=2",
        "https://api.helpscout.net/v3/system-users/155250",
      ]);
      assert.deepStrictEqual(apiRequests[0].params, { page: 1 });
    });

    it("keeps the original HAL key for nested collections named system-users", async function () {
      const baseUrl = "https://proxy.example.com/api/v2/";
      const url = baseUrl + "extension/7/system-users";
      const { client } = setupMockClient(async (req, config) => {
        const second = req.url === url + "?page=2";
        assert.ok(second || req.url === url);
        return createMockResponse(config, {
          _embedded: { "system-users": [{ id: second ? 2 : 1 }] },
          _links: second ? {} : { next: { href: url + "?page=2" } },
        });
      }, { baseUrl });

      const args = ["system-users", undefined, "extension", 7];
      assert.deepStrictEqual(await client.list(...args), [{ id: 1 }]);
      const first = await client.listPage("extension/7/system-users");
      assert.deepStrictEqual(first.items, [{ id: 1 }]);
      for (const page of [first, JSON.parse(JSON.stringify(first))]) {
        const next = await client.fetchNextPage(page);
        assert.deepStrictEqual(next.items, [{ id: 2 }]);
      }
      assert.deepStrictEqual(await client.listAll(...args), [{ id: 1 }, { id: 2 }]);
    });

    it("infers system_users only for the configured v3 endpoint on serialized pages", async function () {
      const baseUrl = "https://v2.example.com/api/";
      const baseUrlV3 = "https://v3.example.com/api/";
      const { client } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { system_users: [{ id: 3 }], "system-users": [{ id: 2 }] },
        }), { baseUrl, baseUrlV3 }
      );
      for (const [url, id] of [
        [baseUrlV3 + "system-users/", 3],
        [baseUrl + "system-users", 2],
        [baseUrlV3 + "extension/7/system-users", 2],
      ]) {
        const next = await client.fetchNextPage({ hasMore: true, nextUrl: url + "?page=2" });
        assert.deepStrictEqual(next.items, [{ id }]);
      }
    });

    it("trims slashes and whitespace on both ends when routing list requests", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { customers: [], conversations: [], threads: [], system_users: [{ id: 1 }] },
        })
      );
      await client.list(" customers ");
      await client.listPage(" /conversations/ ", { status: "active" });
      await client.listAll(" threads ", { page: 1 }, "\t/conversations/\n", 7);
      const users = await client.list(" /\u00a0/system-users// \n", { page: 1 });
      assert.deepStrictEqual(users, [{ id: 1 }]);
      assert.deepStrictEqual(apiRequests.map((req) => new URL(req.url).pathname), [
        "/v3/customers",
        "/v3/conversations",
        "/v3/conversations/7/threads",
        "/v3/system-users",
      ]);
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

  describe("v2 collection responses", function () {
    for (const [path, args, key] of [
      ["users/status", ["users/status"], "userStatuses"],
      ["teams/10/members", ["members", undefined, "teams", 10], "users"],
      ["organizations/properties", ["organizations/properties"], "organization-properties"],
    ]) {
      it(`reads ${path} from _embedded.${key} with all list methods`, async function () {
        const items = [{ id: 1 }, { id: 2 }];
        const { client, apiRequests } = setupMockClient(async (_req, config) =>
          createMockResponse(config, { _embedded: { [key]: items } })
        );
        assert.deepStrictEqual(await client.list(`/${path}/`), items);
        assert.deepStrictEqual((await client.listPage(...args)).items, items);
        assert.deepStrictEqual(await client.listAll(...args), items);
        for (const request of apiRequests) {
          assert.strictEqual(request.url, `https://api.helpscout.net/v2/${path}`);
        }
      });
    }

    it("keeps the team members key across automatic, manual and serialized pages", async function () {
      const baseUrl = "https://proxy.example.com/api/v2/";
      const { client } = setupMockClient(async (req, config) => {
        const second = req.url.endsWith("?page=2");
        return createMockResponse(config, {
          _embedded: { users: [{ id: second ? 2 : 1 }] },
          _links: second ? {} : { next: { href: `${baseUrl}teams/10/members?page=2` } },
          page: { number: second ? 2 : 1, totalPages: 2 },
        });
      }, { baseUrl });
      const first = await client.listPage("members", undefined, "teams", 10);
      assert.deepStrictEqual(first.items, [{ id: 1 }]);
      for (const page of [first, JSON.parse(JSON.stringify(first))]) {
        const next = await client.fetchNextPage(page);
        assert.deepStrictEqual(next.items, [{ id: 2 }]);
        assert.strictEqual(next.page.number, 2);
        assert.strictEqual(next.hasMore, false);
      }
      assert.deepStrictEqual(await client.listAll("teams/10/members"), [{ id: 1 }, { id: 2 }]);
    });

    it("reads saved replies from the top-level array as a single page", async function () {
      const items = [{ id: 1, name: "Example" }];
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, items)
      );
      const args = ["saved-replies", { includeChatReplies: true }, "mailboxes", 7];
      assert.deepStrictEqual(await client.list(...args), items);
      const page = await client.listPage(...args);
      assert.deepStrictEqual(page.items, items);
      assert.deepStrictEqual(page.links, {});
      assert.strictEqual(page.hasMore, false);
      assert.strictEqual(await client.fetchNextPage(page), null);
      assert.deepStrictEqual(await client.listAll("mailboxes/7/saved-replies"), items);
      assert.strictEqual(apiRequests.length, 3);
      assert.deepStrictEqual(apiRequests[0].params, { includeChatReplies: true });
    });

    it("keeps the usual embedded keys for unrelated paths with the same suffix", async function () {
      const { client } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { _embedded: {
          members: [{ id: 1 }], properties: [{ id: 2 }], status: [{ id: 3 }], users: [],
        } })
      );
      assert.deepStrictEqual(await client.list("members", null, "extension", 10), [{ id: 1 }]);
      assert.deepStrictEqual(await client.list("extension/properties"), [{ id: 2 }]);
      assert.deepStrictEqual(await client.list("extension/status"), [{ id: 3 }]);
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

    it("rejects unsupported resources and empty queries before authentication", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      client.authenticate = async () => assert.fail("Unexpected authentication");
      await assert.rejects(
        () => client.search("private@example.com", "name:Support"),
        validationError(
          "UNSUPPORTED_SEARCH_RESOURCE",
          "resource",
          /Search is only supported for "conversations" and "customers"/
        )
      );
      for (const query of ["", "   ", undefined, null, 123]) {
        await assert.rejects(
          () => client.search("conversations", query),
          validationError("EMPTY_QUERY", "query", /non-empty query string is required/)
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("accepts 500 characters and rejects 501 across search and list helpers", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) =>
          createMockResponse(config, {
            _embedded: { conversations: [], customers: [] },
            _links: {},
          }),
        { includeErrorDetails: true }
      );

      assert.strictEqual(MAX_SEARCH_QUERY_LENGTH, 500);
      const exact = "email:private@example.com".padEnd(500, "a");
      const requests = [
        (query) => client.search("conversations", query),
        (query) => client.searchPage("customers", query),
        (query) => client.searchAll("conversations", query),
        (query) => client.list("conversations/search", { query }),
        (query) =>
          client.listPage("customers/search", new URLSearchParams({ query })),
        (query) =>
          client.listAll("customers/search", `?query=${encodeURIComponent(query)}`),
      ];
      const authenticate = client.authenticate;
      client.authenticate = async () => assert.fail("Unexpected authentication");
      for (const request of requests) {
        await assert.rejects(
          () => request(exact + "x"),
          validationError("QUERY_TOO_LONG", "query", /500-character limit/, {
            limit: 500,
            actual: 501,
          })
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);

      client.authenticate = authenticate;
      for (const request of requests) {
        await request(exact);
      }
      assert.strictEqual(authRequests.length, 1);
      assert.strictEqual(apiRequests.length, requests.length);
      for (const { fullUrl } of apiRequests) {
        assert.strictEqual(new URL(fullUrl).searchParams.get("query"), exact);
      }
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
      const pageLink = {
        href: "https://api.helpscout.net/v3/conversations/10/threads{?page}",
        templated: true,
      };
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
            page: pageLink,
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
      assert.deepStrictEqual(firstPage.links.page, pageLink);
      assert.strictEqual(firstPage.nextUrl, firstPage.links.next.href);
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

    it("steps uniformly through cursor-based and page-based pages via fetchNextPage()", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url.includes("/threads")) {
          if (req.url.includes("page=2")) {
            return createMockResponse(config, {
              _embedded: { threads: [{ id: 202 }] },
              _links: {
                self: {
                  href: "https://api.helpscout.net/v3/conversations/10/threads?page=2",
                },
              },
              page: { size: 1, totalElements: 2, totalPages: 2, number: 2 },
            });
          }
          return createMockResponse(config, {
            _embedded: { threads: [{ id: 201 }] },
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
        }

        if (req.url.includes("/conversations/search")) {
          if (req.url.includes("cursor=s2")) {
            return createMockResponse(config, {
              _embedded: { conversations: [{ id: 902 }] },
              _links: {},
            });
          }
          return createMockResponse(config, {
            _embedded: { conversations: [{ id: 901 }] },
            _links: {
              next: {
                href: "https://api.helpscout.net/v3/conversations/search?query=tag%3Avip&cursor=s2",
              },
            },
          });
        }

        return createMockResponse(config, { _embedded: {}, _links: {} });
      });

      // Page-based endpoint (List Threads v3)
      const threadPage1 = await client.listPage(
        "threads",
        undefined,
        "conversations",
        10
      );
      assert.strictEqual(threadPage1.nextCursor, undefined);
      assert.strictEqual(threadPage1.hasMore, true);
      assert.deepStrictEqual(threadPage1.items, [{ id: 201 }]);

      const threadPage2 = await client.fetchNextPage(threadPage1);
      assert.ok(threadPage2);
      assert.deepStrictEqual(threadPage2.items, [{ id: 202 }]);
      assert.strictEqual(threadPage2.hasMore, false);

      const threadPage3 = await client.fetchNextPage(threadPage2);
      assert.strictEqual(threadPage3, null);

      // Cursor-based search endpoint, including plain deserialized page object
      const searchPage1 = await client.searchPage("conversations", "tag:vip");
      const plainCopy = JSON.parse(JSON.stringify(searchPage1));
      const searchPage2 = await client.fetchNextPage(plainCopy);
      assert.ok(searchPage2);
      assert.deepStrictEqual(searchPage2.items, [{ id: 902 }]);
      assert.strictEqual(searchPage2.hasMore, false);
      assert.strictEqual(await client.fetchNextPage(searchPage2), null);
      assert.strictEqual(apiRequests.length, 4);
    });
  });

  describe("Helpers & Custom Requests", function () {
    const attachment = {
      fileName: "order.txt",
      mimeType: "text/plain",
      data: "MTIz",
    };

    it("rejects invalid conversation and thread IDs before authentication", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      const patch = { op: "replace", path: "/status", value: "closed" };
      for (const id of [
        undefined,
        null,
        "",
        " ",
        "12/threads",
        "1?x=2",
        "1.5",
        "1e2",
        0,
        -4,
        2.5,
        NaN,
        Infinity,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        for (const call of [
          () => client.getConversation(id, { embed: "threads" }),
          () => client.resolveConversationId(id),
          () => client.getConversationThreads(id),
          () => client.updateConversation(id, patch),
          () => client.uploadThreadAttachment(id, 12, attachment),
        ]) {
          await assert.rejects(
            call,
            validationError(
              "INVALID_RESOURCE_ID",
              "conversationId",
              /positive integer/
            )
          );
        }
        await assert.rejects(
          () => client.uploadThreadAttachment(42, id, attachment),
          validationError("INVALID_RESOURCE_ID", "threadId", /positive integer/)
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("keeps embedded threads across v3 merge redirects for typed and generic reads", async function () {
      const base = "https://read.example.com/proxy/v3/conversations/";
      const conversation = {
        id: 333,
        _embedded: {
          threads: [
            {
              id: 7,
              type: "lineitem",
              action: {
                type: "manual-workflow",
                associatedEntities: { workflow: 8, user: 9, inbox: 10, extra: 11 },
              },
            },
          ],
        },
      };
      const { client, apiRequests } = setupMockClient(
        async (req, config) => {
          const path = new URL(req.url).pathname;
          if (path.endsWith("/333")) return createMockResponse(config, conversation);
          const location = path.endsWith("/111")
            ? "222?other=a%20b"
            : "/proxy/v3/conversations/333";
          throw createAxiosHttpError(config, 301, {}, { location });
        },
        { baseUrlV3: "https://read.example.com/proxy/v3" }
      );
      const typed = await client.getConversation(" 111 ", { embed: "threads" });
      assert.deepStrictEqual(typed, conversation);
      assert.deepStrictEqual(
        await client.get("conversations", 111, ["threads"]),
        conversation
      );
      const expected = [
        base + "111?embed=threads",
        base + "222?other=a%20b&embed=threads",
        base + "333?embed=threads",
      ];
      assert.deepStrictEqual(
        apiRequests.map((req) => req.fullUrl),
        [...expected, ...expected]
      );
    });

    it("preserves only the thread embed between conversation detail URLs", async function () {
      const api = "https://api.helpscout.net";
      const old = "/v3/conversations/111?embed=threads&other=private";
      const target = "/v3/conversations/222";
      for (const [source, location, expected = location] of [
        [old, target, target + "?embed=threads"],
        [old, target + "?embed=threads"],
        [old, target + "?embed=other"],
        [old, target + "/threads"],
        [old, "/v2/conversations/222"],
        [old, "/v3/customers/222"],
        ["/v3/conversations?embed=threads", target],
        ["/v3/customers/111?embed=threads", target],
        ["/v3/conversations/111?embed=other", target],
      ]) {
        const { client, apiRequests } = setupMockClient(async (req, config) => {
          if (req.url === api + source) {
            throw createAxiosHttpError(config, 301, {}, { location });
          }
          return createMockResponse(config, {});
        });
        await client.sendApiRequest("GET", api + source);
        assert.deepStrictEqual(
          apiRequests.map((req) => req.fullUrl),
          [api + source, api + expected]
        );
      }
    });

    it("preserves a thread embed passed as request params across a merge redirect", async function () {
      const api = "https://api.helpscout.net/v3/conversations/";
      for (const [params, expected] of [
        [{ embed: "threads", other: "private" }, api + "222?embed=threads"],
        [new URLSearchParams("embed=threads"), api + "222?embed=threads"],
        [{ embed: "other" }, api + "222"],
        // Axios sends an array as embed[]=threads, which Help Scout does not read as the option.
        [{ embed: ["threads"] }, api + "222"],
      ]) {
        const { client, apiRequests } = setupMockClient(async (req, config) => {
          if (req.url === api + "111") {
            throw createAxiosHttpError(config, 301, {}, { location: "222" });
          }
          return createMockResponse(config, {});
        });
        await client.sendApiRequest("GET", "conversations/111", undefined, params, {
          version: "v3",
        });
        assert.strictEqual(apiRequests.length, 2);
        assert.strictEqual(apiRequests[1].fullUrl, expected);
        assert.strictEqual(apiRequests[1].params, undefined);
      }
    });

    it("requires a valid ID and the requested thread array on typed reads", async function () {
      let data = { id: 42 };
      const { client } = setupMockClient(async (_req, config) =>
        createMockResponse(config, data)
      );
      assert.deepStrictEqual(await client.getConversation(42), data);
      const read = () => client.getConversation(42, { embed: "threads" });
      await assert.rejects(read, /without the requested threads/);
      data = { id: 42, _embedded: { threads: {} } };
      await assert.rejects(read, /without the requested threads/);
      data = { id: 42, _embedded: { threads: [] } };
      assert.deepStrictEqual(await read(), data);
      data = { id: "42" };
      await assert.rejects(() => client.getConversation(42), /invalid conversation ID/);
    });

    it("normalizes whitespace in the requested embed before validating the response", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { id: 42 })
      );
      await assert.rejects(
        () => client.getConversation(42, { embed: " threads " }),
        /without the requested threads/
      );
      assert.strictEqual(
        apiRequests[0].fullUrl,
        "https://api.helpscout.net/v3/conversations/42?embed=threads"
      );
    });

    it("resolves merged conversations via v3 and writes only to the returned ID", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url.endsWith("/111")) {
          throw createAxiosHttpError(
            config,
            301,
            {},
            { location: "/v3/conversations/222" }
          );
        }
        return req.method === "GET"
          ? createMockResponse(config, { id: 222, number: 42 })
          : createMockResponse(config, undefined, 204);
      });

      const id = await client.resolveConversationId(" 111 ");
      assert.strictEqual(id, 222);
      await client.updateConversation(id, { op: "remove", path: "/assignTo" });
      assert.deepStrictEqual(
        apiRequests.map(({ method, fullUrl }) => [method, fullUrl]),
        [
          ["GET", "https://api.helpscout.net/v3/conversations/111"],
          ["GET", "https://api.helpscout.net/v3/conversations/222"],
          ["PATCH", "https://api.helpscout.net/v2/conversations/222"],
        ]
      );
      assert.deepStrictEqual(apiRequests[2].data, {
        op: "remove",
        path: "/assignTo",
      });
    });

    it("identifies only the merge event when a moved message shares its action", async function () {
      const action = {
        type: "merged",
        associatedEntities: { originalConversation: 111 },
      };
      const event = { id: 3, type: "lineitem", action };
      const moved = { id: 2, type: "customer", status: "active", action };
      const original = { id: 1, type: "customer", status: "active" };
      const { client } = setupMockClient(async (req, config) => {
        if (req.url.endsWith("/111/threads")) {
          throw createAxiosHttpError(config, 404);
        }
        if (req.url.endsWith("/111")) {
          throw createAxiosHttpError(config, 301, {}, {
            location: "/v3/conversations/222",
          });
        }
        if (req.url.endsWith("/222")) {
          return createMockResponse(config, { id: 222 });
        }
        assert.ok(req.url.endsWith("/222/threads"));
        return createMockResponse(config, {
          _embedded: { threads: [event, moved, original] },
        });
      });

      await assert.rejects(() => client.getConversationThreads(111), {
        status: 404,
      });
      const current = await client.resolveConversationId(111);
      const threads = await client.getConversationThreads(current);
      assert.deepStrictEqual(threads, [event, moved, original]);
      assert.deepStrictEqual(threads.filter(isConversationMergeEvent), [event]);
    });

    it("requires a merged action and a usable numeric source ID on a merge event", function () {
      assert.strictEqual(isConversationMergeEvent(null), false);
      assert.strictEqual(isConversationMergeEvent(undefined), false);
      const line = { type: "lineitem" };
      const merged = { type: "merged" };
      for (const action of [
        undefined,
        merged,
        { type: "other", associatedEntities: { originalConversation: 111 } },
      ]) {
        assert.strictEqual(isConversationMergeEvent({ ...line, action }), false);
      }
      for (const originalConversation of [
        undefined, null, "111", 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1,
      ]) {
        const action = { ...merged, associatedEntities: { originalConversation } };
        assert.strictEqual(isConversationMergeEvent({ ...line, action }), false);
      }
    });

    it("resolves an unchanged ID and never falls back to the input on errors", async function () {
      let response = { id: 42 };
      const { client } = setupMockClient(async (_req, config) => {
        if (response === undefined) throw createAxiosHttpError(config, 404);
        return createMockResponse(config, response);
      });
      assert.strictEqual(await client.resolveConversationId(42), 42);
      for (const invalid of [null, {}, { id: "42" }, { id: 0 }, { id: 1.5 }]) {
        response = invalid;
        await assert.rejects(() => client.resolveConversationId(42), {
          constructor: Error,
          message: /invalid conversation ID/,
        });
      }
      response = undefined;
      await assert.rejects(
        () => client.resolveConversationId(42),
        (err) => err instanceof HelpScoutApiError && err.status === 404
      );
    });

    it("gets all v3 thread pages in API order and preserves events and attachment metadata", async function () {
      const first = [
        { id: 9, type: "lineitem", action: { type: "default" } },
        { id: 8, type: "note", createdBy: { id: 3, type: "system_user" } },
      ];
      const last = [
        {
          id: 7,
          type: "message",
          _embedded: { attachments: [{ id: 5, filename: "a.txt" }] },
        },
      ];
      const url = "https://example.com/v3/conversations/42/threads";
      const { client, apiRequests } = setupMockClient(
        async (req, config) =>
          createMockResponse(
            config,
            req.url === url
              ? {
                  _embedded: { threads: first },
                  _links: { next: { href: "?page=2" } },
                }
              : {
                  _embedded: { threads: last },
                }
          ),
        { baseUrlV3: "https://example.com/v3" }
      );

      assert.deepStrictEqual(await client.getConversationThreads("42"), [
        ...first,
        ...last,
      ]);
      assert.deepStrictEqual(
        await client.getConversationThreads(42, { maxPages: 1 }),
        first
      );
      assert.deepStrictEqual(
        await client.getConversationThreads(42, { maxPages: 0 }),
        []
      );
      assert.deepStrictEqual(
        apiRequests.map((req) => req.fullUrl),
        [url, url + "?page=2", url]
      );
      assert.ok(apiRequests.every((req) => req.method === "GET"));
    });

    it("opts into resolving a first-page thread 404 and paginates from the new ID", async function () {
      const base = "https://api.helpscout.net/v3/conversations/";
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        switch (req.fullUrl.slice(base.length)) {
          case "111/threads":
            throw createAxiosHttpError(config, 404);
          case "111":
            throw createAxiosHttpError(config, 301, {}, { location: "222" });
          case "222":
            return createMockResponse(config, { id: 222 });
          case "222/threads":
            return createMockResponse(config, {
              _embedded: { threads: [{ id: 9 }] },
              _links: { next: { href: "?page=2" } },
            });
          case "222/threads?page=2":
            return createMockResponse(config, { _embedded: { threads: [{ id: 8 }] } });
          default:
            assert.fail("Unexpected path or query parameters");
        }
      });
      const read = (maxPages) =>
        client.getConversationThreads(" 111 ", { resolveMerged: true, maxPages });
      assert.deepStrictEqual(await read(0), []);
      assert.deepStrictEqual(await read(1), [{ id: 9 }]);
      assert.deepStrictEqual(await read(2), [{ id: 9 }, { id: 8 }]);
      assert.deepStrictEqual(
        await client.getConversationThreads(222, { resolveMerged: true, maxPages: 1 }),
        [{ id: 9 }]
      );
      const fallback = ["111/threads", "111", "222", "222/threads"];
      assert.deepStrictEqual(
        apiRequests.map((req) => req.fullUrl),
        [...fallback, ...fallback, "222/threads?page=2", "222/threads"].map(
          (path) => base + path
        )
      );
    });

    it("stops on an unchanged ID, failed resolution or another thread listing failure", async function () {
      for (const [resolvedId, expectedStatus, count] of [
        [111, 404, 2],
        [undefined, 403, 2],
        [222, 404, 3],
      ]) {
        const { client, apiRequests } = setupMockClient(async (req, config) => {
          if (req.url.endsWith("/threads")) {
            throw createAxiosHttpError(config, 404);
          }
          if (resolvedId === undefined) throw createAxiosHttpError(config, 403);
          return createMockResponse(config, { id: resolvedId });
        });
        await assert.rejects(
          () => client.getConversationThreads(111, { resolveMerged: true }),
          (e) => e instanceof HelpScoutApiError && e.status === expectedStatus
        );
        assert.strictEqual(apiRequests.length, count);
      }
    });

    it("does not resolve thread listings by default, on other errors or on later pages", async function () {
      for (const [options, status, secondPage] of [
        [undefined, 404, false],
        [{ resolveMerged: false }, 404, false],
        [{ resolveMerged: true }, 403, false],
        [{ resolveMerged: true }, 404, true],
      ]) {
        const { client, apiRequests } = setupMockClient(async (req, config) => {
          if (secondPage && req.url.endsWith("/threads")) {
            return createMockResponse(config, {
              _embedded: { threads: [{ id: 9 }] },
              _links: { next: { href: "?page=2" } },
            });
          }
          throw createAxiosHttpError(config, status);
        });
        await assert.rejects(
          () => client.getConversationThreads(111, options),
          (e) => e instanceof HelpScoutApiError && e.status === status
        );
        assert.strictEqual(apiRequests.length, secondPage ? 2 : 1);
      }
    });

    it("sends a single v2 patch object and resolves without a response body", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, undefined, 204)
      );
      const patch = { op: "move", path: "/mailboxId", value: 17 };
      assert.strictEqual(
        await client.updateConversation("42", patch),
        undefined
      );
      assert.strictEqual(apiRequests.length, 1);
      assert.strictEqual(apiRequests[0].method, "PATCH");
      assert.strictEqual(
        apiRequests[0].fullUrl,
        "https://api.helpscout.net/v2/conversations/42"
      );
      assert.deepStrictEqual(apiRequests[0].data, patch);
    });

    it("never redirects or replays a patch on 301, 404 or 503", async function () {
      for (const status of [301, 404, 503]) {
        const { client, apiRequests } = setupMockClient(
          async (_req, config) => {
            throw createAxiosHttpError(
              config,
              status,
              {},
              { location: "/v2/conversations/77" }
            );
          }
        );
        await assert.rejects(
          () =>
            client.updateConversation(42, {
              op: "replace",
              path: "/status",
              value: "closed",
            }),
          (err) => err instanceof HelpScoutApiError && err.status === status
        );
        assert.strictEqual(apiRequests.length, 1);
      }
    });

    it("uploads one attachment unchanged to the configured v2 thread endpoint", async function () {
      const { client, apiRequests } = setupMockClient(
        async (_req, config) => createMockResponse(config, undefined, 201),
        { baseUrl: "https://example.com/v2/" }
      );
      const result = await client.uploadThreadAttachment(
        42,
        " 9007199254740993 ",
        attachment
      );
      assert.strictEqual(result, undefined);
      assert.strictEqual(apiRequests.length, 1);
      assert.strictEqual(apiRequests[0].method, "POST");
      assert.strictEqual(
        apiRequests[0].fullUrl,
        "https://example.com/v2/conversations/42/threads/9007199254740993/attachments"
      );
      assert.deepStrictEqual(apiRequests[0].data, attachment);
    });

    it("propagates upload failures without redirecting or replaying the POST", async function () {
      for (const status of [301, 404, 503]) {
        const { client, apiRequests } = setupMockClient(async (_req, config) => {
          throw createAxiosHttpError(config, status, {}, {
            location: "/v2/conversations/77/threads/12/attachments",
          });
        });
        await assert.rejects(
          () => client.uploadThreadAttachment("42", 12, attachment),
          (err) => err instanceof HelpScoutApiError && err.status === status
        );
        assert.strictEqual(apiRequests.length, 1);
      }
    });

    it("getAttachmentData() fetches base64 data from /v2/conversations/{id}/attachments/{attachmentId}/data", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url.endsWith("/attachments/222/data")) {
          return createMockResponse(config, { data: "ZmlsZQ==" });
        }
        if (req.url.endsWith("/attachments/223/data")) {
          return createMockResponse(config, { data: "" });
        }
        return createMockResponse(config, {});
      });

      const data = await client.getAttachmentData(111, 222);
      assert.strictEqual(data, "ZmlsZQ==");
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v2/conversations/111/attachments/222/data"
      );

      const emptyData = await client.getAttachmentData(111, 223);
      assert.strictEqual(emptyData, "");

      await assert.rejects(
        () => client.getAttachmentData(111, 224),
        { constructor: Error, message: /invalid attachment data response/ }
      );
    });

    it("rejects invalid helper arguments before authentication", async function () {
      const { client, authRequests, apiRequests } = setupMockClient();
      client.authenticate = async () => assert.fail("Unexpected authentication");
      await assert.rejects(
        () => client.getAttachmentData("", 222),
        validationError("INVALID_RESOURCE_ID", "conversationId", /valid conversationId/)
      );
      for (const id of ["", false, {}, Infinity, "..", "224/..", "224?x", "#"]) {
        await assert.rejects(
          () => client.getAttachmentData(111, id),
          validationError("INVALID_RESOURCE_ID", "attachmentId", /valid attachmentId/)
        );
      }
      for (const number of ["private@example.com", "", 0, -1, 1.5]) {
        await assert.rejects(
          () => client.getConversationByNumber(number),
          validationError(
            "INVALID_CONVERSATION_NUMBER",
            "number",
            /Invalid conversation number/
          )
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    describe("createConversation()", function () {
      const customer = { email: "customer@example.com" };
      const payload = {
        subject: "Delivery question",
        mailboxId: 42,
        type: "email",
        status: "pending",
        customer,
        threads: [{ type: "customer", customer, text: "When will it arrive?" }],
      };

      it("rejects missing, non-array and empty threads before authentication", async function () {
        const { client, authRequests, apiRequests } = setupMockClient();
        const empty = payload.threads.filter(() => false);
        for (const threads of [undefined, null, "private@example.com", {}, empty]) {
          await assert.rejects(
            () => client.createConversation({ ...payload, threads }),
            validationError("INVALID_CONVERSATION_THREADS", "threads", /non-empty array/)
          );
        }
        assert.strictEqual(authRequests.length, 0);
        assert.strictEqual(apiRequests.length, 0);
      });

      it("leaves thread validation and the raw header unchanged for generic create()", async function () {
        const { client, apiRequests } = setupMockClient(async (_req, config) =>
          createMockResponse(config, {}, 201, { "resource-id": "700" })
        );
        const body = { ...payload, threads: [] };
        assert.strictEqual(await client.create("conversations", body), "700");
        assert.deepStrictEqual(apiRequests[0].data, body);
      });

      it("returns only the raw Resource-ID from create(), notes and replies", async function () {
        for (const resourceId of [undefined, "00701", "opaque-id", ""]) {
          const { client, apiRequests } = setupMockClient(async (_req, config) =>
            createMockResponse(config, { threadIds: [999] }, 201, {
              ...(resourceId === undefined ? {} : { "ReSoUrCe-Id": resourceId }),
              Location: "/v2/conversations/123",
            })
          );
          const created = await client.create("conversations", payload);
          const note = await client.addNoteToConversation(55, "Note");
          const reply = await client.addReplyToConversation(55, {
            customer: { id: 42 },
            text: "Reply",
          });
          assert.strictEqual(created, resourceId);
          assert.strictEqual(note, resourceId);
          assert.strictEqual(reply, resourceId);
          assert.deepStrictEqual(apiRequests.map((req) => req.method), [
            "POST", "POST", "POST",
          ]);
        }
      });

      it("returns a string for a numeric Resource-ID and undefined for a repeated one", async function () {
        for (const [header, expected] of [
          [701, "701"],
          [["701", "702"], undefined],
          ["701,702", undefined],
          ["701, 701", undefined],
        ]) {
          const { client } = setupMockClient(async (_req, config) =>
            createMockResponse(config, {}, 201, { "Resource-ID": header })
          );
          assert.strictEqual(await client.create("customers", {}), expected);
          assert.strictEqual(await client.addNoteToConversation(55, "Note"), expected);
        }
      });

      it("rejects invalid conversation IDs for notes and replies before authentication", async function () {
        const { client, authRequests, apiRequests } = setupMockClient();
        client.authenticate = async () => assert.fail("Unexpected authentication");
        const reply = { customer: { id: 42 }, text: "Reply" };
        for (const id of [undefined, null, "", "  ", false, {}, NaN, "..", "%2E%2E", "55/..", "55#"]) {
          for (const call of [
            () => client.addNoteToConversation(id, "Note"),
            () => client.addReplyToConversation(id, reply),
          ]) {
            await assert.rejects(
              call,
              validationError("INVALID_RESOURCE_ID", "conversationId", /valid conversationId/)
            );
          }
        }
        assert.strictEqual(authRequests.length, 0);
        assert.strictEqual(apiRequests.length, 0);
      });

      it("posts the payload unchanged to v2 and returns the conversation Resource-ID", async function () {
        const { client, apiRequests } = setupMockClient(async (_req, config) =>
          createMockResponse(config, { threadIds: [101, 102] }, 201, {
            "Resource-ID": "700",
          })
        );
        const conversation = {
          ...payload,
          assignTo: null,
          autoReply: false,
          tags: ["delivery"],
          fields: [{ id: 8, value: "standard" }],
          threads: [
            ...payload.threads,
            {
              type: "note",
              text: "Check the delivery date",
              attachments: [
                { fileName: "order.txt", mimeType: "text/plain", data: "MTIz" },
              ],
            },
          ],
        };

        assert.strictEqual(await client.createConversation(conversation), 700);
        assert.strictEqual(apiRequests.length, 1);
        assert.strictEqual(apiRequests[0].method, "POST");
        assert.strictEqual(
          apiRequests[0].fullUrl,
          "https://api.helpscout.net/v2/conversations"
        );
        assert.deepStrictEqual(apiRequests[0].data, conversation);
      });

      async function checkCreatedId(headers, expected, options, status = 201) {
        const { client, apiRequests, authRequests } = setupMockClient(
          async (_req, config) =>
            createMockResponse(config, { threadIds: [5541] }, status, headers),
          options
        );
        const id = await client.createConversation(payload);
        assert.strictEqual(id, expected, JSON.stringify(headers));
        assert.strictEqual(authRequests.length, 1);
        assert.strictEqual(apiRequests.length, 1);
        assert.strictEqual(apiRequests[0].method, "POST");
        assert.strictEqual(
          apiRequests[0].fullUrl,
          client.options.baseUrl + "conversations"
        );
        assert.deepStrictEqual(apiRequests[0].data, payload);
      }

      it("reads the documented 201 Location without following it or repeating the POST", async function () {
        await checkCreatedId(
          {
            Location: "https://api.helpscout.net/v2/conversations/123",
            "Web-Location": "https://secure.helpscout.net/conversation/123/89",
          },
          123
        );
      });

      it("prefers a valid Resource-ID when Location identifies a different conversation", async function () {
        await checkCreatedId(
          { "Resource-ID": " 700 ", Location: "/v2/conversations/123" },
          700
        );
      });

      it("falls back to a relative Location for unusable Resource-ID values", async function () {
        for (const value of ["", " ", "abc", "0", "1.5", "1e2", "9007199254740993"]) {
          await checkCreatedId(
            { "resource-id": value, lOcAtIoN: "/v2/conversations/456" },
            456
          );
        }
      });

      it("matches the configured write origin and base path, including a proxy prefix", async function () {
        const options = {
          baseUrl: "https://proxy.example.com:8443/help/v2",
          baseUrlV3: "https://read.example.com/v3",
        };
        await checkCreatedId(
          { location: `${options.baseUrl}/conversations/${Number.MAX_SAFE_INTEGER}` },
          Number.MAX_SAFE_INTEGER,
          options
        );
        await checkCreatedId({ location: "/help/v2/conversations/42/" }, 42, options);
        await checkCreatedId(
          { location: "conversations/42?embed=threads#top" },
          42,
          options
        );
        for (const location of [
          "https://api.helpscout.net/v2/conversations/42",
          "https://read.example.com/help/v2/conversations/42",
          "https://proxy.example.com/help/v2/conversations/42",
          "/v2/conversations/42",
          "/help/v3/conversations/42",
        ]) {
          await checkCreatedId({ location }, undefined, options);
        }
      });

      it("checks the host of a protocol-relative Location", async function () {
        await checkCreatedId(
          { location: "//api.helpscout.net/v2/conversations/123" },
          123
        );
        const options = { baseUrl: "https://proxy.example.com//v2" };
        await checkCreatedId(
          { location: "https://proxy.example.com//v2/conversations/7" },
          7,
          options
        );
        for (const location of [
          "//v2/conversations/7",
          "//proxy.example.com/v2/conversations/7",
          "//user@proxy.example.com//v2/conversations/7",
        ]) {
          await checkCreatedId({ location }, undefined, options);
        }
      });

      it("matches percent-escapes in the base path whatever their case", async function () {
        const options = { baseUrl: "https://proxy.example.com/a%2fb/v2" };
        await checkCreatedId({ location: "/a%2Fb/v2/conversations/7" }, 7, options);
        await checkCreatedId({ location: "/a%2fb/v2/conversations/7" }, 7, options);
        await checkCreatedId({ location: "/a/b/v2/conversations/7" }, undefined, options);
        await checkCreatedId({ location: "/a%2Fb/v2/conversations/%37" }, undefined, options);
      });

      it("reads Location only from a 201 and Resource-ID from any success", async function () {
        for (const status of [200, 202, 204]) {
          await checkCreatedId(
            { location: "/v2/conversations/9" },
            undefined,
            undefined,
            status
          );
          await checkCreatedId(
            { "resource-id": "700", location: "/v2/conversations/9" },
            700,
            undefined,
            status
          );
        }
      });

      it("does not call an overridden create()", async function () {
        const { client, apiRequests } = setupMockClient(async (_req, config) =>
          createMockResponse(config, {}, 201, { "resource-id": "700" })
        );
        client.create = async () => "555";
        assert.strictEqual(await client.createConversation(payload), 700);
        assert.strictEqual(apiRequests.length, 1);
      });

      it("returns undefined when neither header reliably identifies the conversation", async function () {
        for (const headers of [
          {},
          { "resource-id": " " },
          { "resource-id": "abc" },
          { "resource-id": "0" },
          { "resource-id": "9007199254740993" },
          { "resource-id": "12x", location: "/v2/customers/123" },
          { location: ["/v2/conversations/123", "/v2/conversations/456"] },
          { "Web-Location": "https://secure.helpscout.net/conversation/123/89" },
        ]) {
          await checkCreatedId(headers, undefined);
        }
        for (const location of [
          " ",
          "http://[bad",
          "https:///api.helpscout.net/v2/conversations/123",
          "https://foreign.example.com/v2/conversations/123",
          "http://api.helpscout.net/v2/conversations/123",
          "https://user@api.helpscout.net/v2/conversations/123",
          "//foreign.example.com/v2/conversations/123",
          "/v2\\conversations\\123",
          "/v3/conversations/123",
          "/v2/customers/123",
          "/v2/conversations/123/threads/456",
          "/v2/conversations/123/threads/..",
          "/v2/conversations/123/../456",
          "/v2/conversations/123/%2e",
          "/v2/conversations/123 ?other=456",
          "/v2/conversations/123, /v2/conversations/456",
          "/v2/conversations?id=123",
          "/v2/conversations/#123",
          "123",
          "/v2/conversations/0",
          "/v2/conversations/01",
          "/v2/conversations/-1",
          "/v2/conversations/1.5",
          "/v2/conversations/1e2",
          "/v2/conversations/123abc",
          "/v2/conversations/9007199254740992",
        ]) {
          await checkCreatedId({ location }, undefined);
        }
      });

      it("propagates 301 and 503 errors without following Location or retrying the POST", async function () {
        for (const status of [301, 503]) {
          const { client, apiRequests } = setupMockClient(async (_req, config) => {
            throw createAxiosHttpError(config, status, {}, {
              location: "/v2/conversations/123",
            });
          });
          await assert.rejects(
            () => client.createConversation(payload),
            (err) => err instanceof HelpScoutApiError && err.status === status
          );
          assert.strictEqual(apiRequests.length, 1);
        }
      });
    });

    it("addNoteToConversation() forwards optional note fields alongside text", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {}, 201, { "resource-id": "701" })
      );

      await client.addNoteToConversation(55, "Simple note");
      await client.addNoteToConversation(55, "Detailed note", {
        user: 9001,
        status: "pending",
        imported: true,
        createdAt: "2026-01-01T00:00:00Z",
        attachments: [
          { fileName: "note.txt", mimeType: "text/plain", data: "aGk=" },
        ],
        ignoredUndefined: undefined,
      });

      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v2/conversations/55/notes"
      );
      assert.deepStrictEqual(apiRequests[0].data, { text: "Simple note" });

      assert.strictEqual(
        apiRequests[1].url,
        "https://api.helpscout.net/v2/conversations/55/notes"
      );
      assert.deepStrictEqual(apiRequests[1].data, {
        text: "Detailed note",
        user: 9001,
        status: "pending",
        imported: true,
        createdAt: "2026-01-01T00:00:00Z",
        attachments: [
          { fileName: "note.txt", mimeType: "text/plain", data: "aGk=" },
        ],
      });
    });

    it("addReplyToConversation() posts to /v2/conversations/{id}/reply", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {}, 201, { "resource-id": "801" })
      );

      const payload = {
        text: "Hello customer!",
        customer: { id: 42 },
        user: 9001,
        draft: true,
        status: "active",
        cc: ["cc@example.com"],
        bcc: ["bcc@example.com"],
        attachments: [
          { fileName: "reply.pdf", mimeType: "application/pdf", data: "JVBERi0=" },
        ],
      };

      const resourceId = await client.addReplyToConversation(55, payload);
      assert.strictEqual(resourceId, "801");
      assert.strictEqual(apiRequests[0].method, "POST");
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v2/conversations/55/reply"
      );
      assert.deepStrictEqual(apiRequests[0].data, payload);
    });

    it("getConversationByNumber() enforces exact numeric match and returns null if absent", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.params?.number === 1042) {
          return createMockResponse(config, {
            _embedded: {
              conversations: [
                { id: 1, number: 10420 },
                { id: 2, number: 1042, subject: "Exact match" },
              ],
            },
            _links: {},
          });
        }
        return createMockResponse(config, {
          _embedded: {
            conversations: [{ id: 3, number: 9999 }],
          },
          _links: {},
        });
      });

      const found = await client.getConversationByNumber("1042", {
        embed: "threads",
      });
      assert.deepStrictEqual(found, {
        id: 2,
        number: 1042,
        subject: "Exact match",
      });
      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/conversations"
      );
      assert.deepStrictEqual(apiRequests[0].params, {
        status: "all",
        embed: "threads",
        number: 1042,
      });

      const missing = await client.getConversationByNumber(1234);
      assert.strictEqual(missing, null);
    });

    it("sendApiRequest() supports optional version and timeout overrides", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { ok: true })
      );

      await client.sendApiRequest(
        "GET",
        "conversations/123",
        undefined,
        { embed: "threads" },
        { version: "v3", timeout: 1500 }
      );
      await client.sendApiRequest(
        "GET",
        "/mailboxes",
        undefined,
        undefined,
        { version: "v2" }
      );
      await client.sendApiRequest(
        "GET",
        "https://api.helpscout.net/v3/conversations/999",
        undefined,
        undefined,
        { version: "v2" }
      );

      assert.strictEqual(
        apiRequests[0].url,
        "https://api.helpscout.net/v3/conversations/123"
      );
      assert.strictEqual(apiRequests[0].timeout, 1500);
      assert.strictEqual(
        apiRequests[1].url,
        "https://api.helpscout.net/v2/mailboxes"
      );
      assert.strictEqual(
        apiRequests[2].url,
        "https://api.helpscout.net/v3/conversations/999"
      );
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
        (err) =>
          err instanceof HelpScoutApiError &&
          err.status === 401 &&
          err.response &&
          err.response.status === 401
      );
      assert.strictEqual(authRequests.length, 2);
      assert.strictEqual(apiRequests.length, 2);
    });

    it("deduplicates concurrent cold-start authenticate() calls via single-flight promise", async function () {
      let authCalls = 0;
      const client = new HelpScoutClient({ clientId: "id", clientSecret: "s" });
      axios.defaults.adapter = async (config) => {
        authCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return createMockResponse(config, {
          access_token: `shared-token-${authCalls}`,
          refresh_token: "ref",
          token_type: "bearer",
          expires_in: 7200,
        });
      };

      await Promise.all([
        client.authenticate(),
        client.authenticate(),
        client.authenticate(),
      ]);

      assert.strictEqual(authCalls, 1);
      assert.strictEqual(client.apiTokens.accessToken, "shared-token-1");
    });

    it("deduplicates parallel 401 refreshes and does not wipe a freshly refreshed token", async function () {
      let authCalls = 0;
      let releaseDelayed401;
      const delayed401Gate = new Promise((resolve) => {
        releaseDelayed401 = resolve;
      });

      const client = new HelpScoutClient({ clientId: "id", clientSecret: "s" });
      axios.defaults.adapter = async (config) => {
        authCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return createMockResponse(config, {
          access_token: `token-${authCalls}`,
          refresh_token: "ref",
          token_type: "bearer",
          expires_in: 7200,
        });
      };

      client.httpClient.defaults.adapter = async (config) => {
        const authHeader = config.headers.Authorization;
        // Simulate all 3 requests failing on token-1, with request #3 failing
        // slightly later (after token-2 has already been stored).
        if (authHeader === "Bearer token-1") {
          if (config.url.endsWith("/3")) {
            await delayed401Gate;
          }
          throw createAxiosHttpError(config, 401, { message: "Expired" });
        }
        // Token-2 is ready; release the straggling 401 from token-1.
        releaseDelayed401();
        return createMockResponse(config, {
          id: Number(config.url.split("/").pop()),
          token: authHeader,
        });
      };

      await client.authenticate();
      assert.strictEqual(authCalls, 1);

      const results = await Promise.all([
        client.get("conversations", 1),
        client.get("conversations", 2),
        client.get("conversations", 3),
      ]);

      assert.strictEqual(authCalls, 2);
      assert.deepStrictEqual(results, [
        { id: 1, token: "Bearer token-2" },
        { id: 2, token: "Bearer token-2" },
        { id: 3, token: "Bearer token-2" },
      ]);
    });

    it("clears in-flight auth promise after failure so subsequent authenticate() retries", async function () {
      let authCalls = 0;
      const client = new HelpScoutClient({ clientId: "id", clientSecret: "s" });
      axios.defaults.adapter = async (config) => {
        authCalls += 1;
        if (authCalls === 1) {
          throw createAxiosHttpError(config, 401, {
            error: "invalid_client",
            error_description: "Bad credentials",
          });
        }
        return createMockResponse(config, {
          access_token: "recovered-token",
          refresh_token: "ref",
          token_type: "bearer",
          expires_in: 7200,
        });
      };

      await assert.rejects(
        () => client.authenticate(),
        (err) =>
          err instanceof HelpScoutApiError &&
          err.status === 401 &&
          err.message === "Bad credentials" &&
          !JSON.stringify(err).includes("client_secret")
      );

      await client.authenticate();
      assert.strictEqual(authCalls, 2);
      assert.strictEqual(client.apiTokens.accessToken, "recovered-token");
    });

    it("retries on 429 rate limit responses (numeric and HTTP-date Retry-After)", async function () {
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
          if (attempt === 2) {
            const pastOrSoonDate = new Date(Date.now() + 20).toUTCString();
            throw createAxiosHttpError(
              config,
              429,
              { message: "Too Many Requests" },
              { "Retry-After": pastOrSoonDate }
            );
          }
          return createMockResponse(config, {
            _embedded: { customers: [{ id: 88 }] },
            _links: {},
          });
        },
        { rateLimit: 5, maxRetries: 3 }
      );

      const items = await client.list("customers");
      assert.deepStrictEqual(items, [{ id: 88 }]);
      assert.strictEqual(apiRequests.length, 3);
    });

    it("retries on 5xx responses with bounded exponential backoff and throws HelpScoutApiError when exhausted", async function () {
      let attempt = 0;
      const { client, apiRequests } = setupMockClient(
        async (_req, config) => {
          attempt += 1;
          if (attempt <= 2) {
            throw createAxiosHttpError(config, 503, {
              logRef: "srv-503",
              message: "Service Unavailable",
            });
          }
          return createMockResponse(config, {
            _embedded: { customers: [{ id: 1 }] },
            _links: {},
          });
        },
        { rateLimit: 5, maxRetries: 2 }
      );

      const recovered = await client.list("customers");
      assert.deepStrictEqual(recovered, [{ id: 1 }]);
      assert.strictEqual(apiRequests.length, 3);

      // Exhaust maxRetries
      const { client: failingClient, apiRequests: failingReqs } =
        setupMockClient(
          async (_req, config) => {
            throw createAxiosHttpError(config, 502, "<html>Bad Gateway</html>");
          },
          { rateLimit: 2, maxRetries: 2 }
        );

      await assert.rejects(
        () => failingClient.list("customers"),
        (err) =>
          err instanceof HelpScoutApiError &&
          err.status === 502 &&
          !err.message.includes("<html>")
      );
      assert.strictEqual(failingReqs.length, 3);
    });

    it("retries on transient network errors (ECONNRESET, ETIMEDOUT) up to maxRetries", async function () {
      let attempt = 0;
      const { client, apiRequests } = setupMockClient(
        async (_req, config) => {
          attempt += 1;
          if (attempt === 1) {
            throw new axios.AxiosError("socket hang up", "ECONNRESET", config);
          }
          if (attempt === 2) {
            throw new axios.AxiosError("connect ETIMEDOUT", "ETIMEDOUT", config);
          }
          return createMockResponse(config, { id: 77 });
        },
        { rateLimit: 2, maxRetries: 2 }
      );

      const convo = await client.get("conversations", 77);
      assert.deepStrictEqual(convo, { id: 77 });
      assert.strictEqual(apiRequests.length, 3);

      // Exhaust retries on persistent ECONNRESET
      const { client: brokenClient, apiRequests: brokenReqs } = setupMockClient(
        async (_req, config) => {
          throw new axios.AxiosError("socket hang up", "ECONNRESET", config);
        },
        { rateLimit: 1, maxRetries: 1 }
      );

      await assert.rejects(
        () => brokenClient.get("conversations", 77),
        (err) =>
          err.code === "ECONNRESET" &&
          !(err instanceof HelpScoutApiError) &&
          !(err instanceof HelpScoutValidationError)
      );
      assert.strictEqual(brokenReqs.length, 2);
    });

    it("does not retry non-idempotent writes (POST, PATCH) on 5xx or transient network errors", async function () {
      // Simulate connection reset after a committed reply -> must NOT send a duplicate POST
      const { client: resetClient, apiRequests: resetReqs } = setupMockClient(
        async (_req, config) => {
          throw new axios.AxiosError("socket hang up", "ECONNRESET", config);
        },
        { rateLimit: 1, maxRetries: 3 }
      );

      await assert.rejects(
        () =>
          resetClient.addReplyToConversation(55, {
            text: "Reply once",
            customer: { id: 42 },
          }),
        (err) => err.code === "ECONNRESET"
      );
      await assert.rejects(
        () => resetClient.addNoteToConversation(55, "Note once"),
        (err) => err.code === "ECONNRESET"
      );
      await assert.rejects(
        () =>
          resetClient.updatePatch("conversations", 55, {
            op: "add",
            path: "/tags",
            value: "vip",
          }),
        (err) => err.code === "ECONNRESET"
      );
      assert.strictEqual(resetReqs.length, 3);

      // 5xx on POST / PATCH must also fail immediately without retrying
      const { client: serverErrClient, apiRequests: serverErrReqs } =
        setupMockClient(
          async (_req, config) => {
            throw createAxiosHttpError(config, 503, {
              message: "Service Unavailable",
            });
          },
          { rateLimit: 1, maxRetries: 3 }
        );

      await assert.rejects(
        () => serverErrClient.create("customers", { firstName: "Jane" }),
        (err) => err instanceof HelpScoutApiError && err.status === 503
      );
      await assert.rejects(
        () =>
          serverErrClient.updatePatch("conversations", 55, {
            op: "replace",
            path: "/subject",
            value: "Updated",
          }),
        (err) => err instanceof HelpScoutApiError && err.status === 503
      );
      assert.strictEqual(serverErrReqs.length, 2);

      // Idempotent writes (PUT, DELETE) and pre-execution 429 on POST still retry
      let putAttempt = 0;
      let deleteAttempt = 0;
      let post429Attempt = 0;
      const { client: retryClient } = setupMockClient(
        async (req, config) => {
          if (req.method === "PUT") {
            putAttempt += 1;
            if (putAttempt === 1) {
              throw new axios.AxiosError("socket hang up", "ECONNRESET", config);
            }
            return createMockResponse(config, {}, 204);
          }
          if (req.method === "DELETE") {
            deleteAttempt += 1;
            if (deleteAttempt === 1) {
              throw createAxiosHttpError(config, 502, {
                message: "Bad Gateway",
              });
            }
            return createMockResponse(config, {}, 204);
          }
          if (req.method === "POST") {
            post429Attempt += 1;
            if (post429Attempt === 1) {
              throw createAxiosHttpError(
                config,
                429,
                { message: "Too Many Requests" },
                { "retry-after": "0.005" }
              );
            }
            return createMockResponse(config, {}, 201, {
              "resource-id": "555",
            });
          }
          return createMockResponse(config, {});
        },
        { rateLimit: 1, maxRetries: 2 }
      );

      await retryClient.updatePut("customers", 1, { firstName: "Jane" });
      await retryClient.delete("conversations", 55);
      const createdId = await retryClient.addNoteToConversation(55, "Retry 429");
      assert.strictEqual(putAttempt, 2);
      assert.strictEqual(deleteAttempt, 2);
      assert.strictEqual(post429Attempt, 2);
      assert.strictEqual(createdId, "555");
    });

    it("does not manufacture an HTTP status for transport errors", function () {
      const error = new axios.AxiosError("socket hang up", "ECONNRESET");
      assert.throws(
        () => HelpScoutApiError.fromAxiosError(error),
        (err) => err === error
      );
    });

    it("wraps HTTP errors in PII-safe HelpScoutApiError stripping rejectedValue", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) => {
        throw createAxiosHttpError(config, 400, {
          logRef: "64bb72b4-0a92-11e8-ba89-0ed5f89f718b",
          message: "Bad request",
          _embedded: {
            errors: [
              {
                path: "email",
                message: "must be a valid email address",
                rejectedValue: "sensitive.customer@private-domain.com",
                source: "JSON",
                _links: { about: { href: "https://developer.helpscout.com" } },
              },
              {
                path: "subject",
                message: "may not be empty",
              },
            ],
          },
        });
      });

      let caught;
      try {
        await client.create("customers", { email: "sensitive.customer@private-domain.com" });
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof HelpScoutApiError);
      assert.ok(!(caught instanceof HelpScoutValidationError));
      assert.ok(caught instanceof Error);
      assert.strictEqual(axios.isAxiosError(caught), false);
      assert.strictEqual(caught.name, "HelpScoutApiError");
      assert.strictEqual(caught.status, 400);
      assert.strictEqual(caught.message, "Bad request");
      assert.strictEqual(caught.logRef, "64bb72b4-0a92-11e8-ba89-0ed5f89f718b");
      assert.deepStrictEqual(caught._embedded.errors, [
        { path: "email", message: "must be a valid email address" },
        { path: "subject", message: "may not be empty" },
      ]);

      // response and cause are accessible yet non-enumerable & PII-safe by default
      assert.strictEqual(caught.response.status, 400);
      assert.deepStrictEqual(caught.response.data._embedded.errors, [
        { path: "email", message: "must be a valid email address" },
        { path: "subject", message: "may not be empty" },
      ]);
      assert.ok(caught.cause instanceof Error);
      assert.strictEqual(axios.isAxiosError(caught.cause), false);
      assert.strictEqual(caught.cause.code, axios.AxiosError.ERR_BAD_RESPONSE);
      assert.ok(!Object.keys(caught).includes("response"));
      assert.ok(!Object.keys(caught).includes("cause"));

      // Neither JSON.stringify nor util.inspect (traversing err.cause) leaks PII or tokens
      const serialized = JSON.stringify(caught);
      const inspected = util.inspect(caught, { showHidden: true, depth: 5 });
      for (const output of [serialized, inspected]) {
        assert.ok(!output.includes("sensitive.customer@private-domain.com"));
        assert.ok(!output.includes("rejectedValue"));
        assert.ok(!output.includes("mock-token-1"));
        assert.ok(!output.includes("test-client-secret"));
      }
      // 400 must not be retried
      assert.strictEqual(apiRequests.length, 1);
    });

    it("preserves raw error details and AxiosError cause when includeErrorDetails: true", async function () {
      const { client } = setupMockClient(
        async (_req, config) => {
          throw createAxiosHttpError(config, 400, {
            logRef: "debug-log-ref",
            message: "Bad request",
            _embedded: {
              errors: [
                {
                  path: "email",
                  message: "must be a valid email address",
                  rejectedValue: "bad-email@",
                  source: "JSON",
                },
              ],
            },
          });
        },
        { includeErrorDetails: true }
      );

      let caught;
      try {
        await client.create("customers", { email: "bad-email@" });
      } catch (err) {
        caught = err;
      }

      assert.ok(caught instanceof HelpScoutApiError);
      assert.strictEqual(caught.status, 400);
      assert.strictEqual(caught.logRef, "debug-log-ref");
      assert.deepStrictEqual(caught._embedded.errors, [
        {
          path: "email",
          message: "must be a valid email address",
          rejectedValue: "bad-email@",
          source: "JSON",
        },
      ]);
      assert.strictEqual(
        caught.response.data._embedded.errors[0].rejectedValue,
        "bad-email@"
      );
      assert.strictEqual(axios.isAxiosError(caught.cause), true);
      assert.strictEqual(caught.cause.response.status, 400);
      assert.ok(!Object.keys(caught).includes("response"));
      assert.ok(!Object.keys(caught).includes("cause"));
    });

    it("follows same-origin 301 Moved Permanently redirects for get('conversations', oldId)", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url === "https://api.helpscout.net/v3/conversations/111") {
          throw createAxiosHttpError(
            config,
            301,
            {},
            { Location: "https://api.helpscout.net/v3/conversations/222" }
          );
        }
        if (req.url === "https://api.helpscout.net/v3/conversations/222") {
          return createMockResponse(config, {
            id: 222,
            subject: "Merged target conversation",
          });
        }
        if (req.url === "https://api.helpscout.net/v3/conversations/333") {
          throw createAxiosHttpError(
            config,
            301,
            {},
            { location: "/v3/conversations/222" }
          );
        }
        if (req.url === "https://api.helpscout.net/v3/conversations/444") {
          throw createAxiosHttpError(
            config,
            301,
            {},
            { location: "https://evil.example.com/v3/conversations/222" }
          );
        }
        return createMockResponse(config, {});
      });

      const merged = await client.get("conversations", 111);
      assert.deepStrictEqual(merged, {
        id: 222,
        subject: "Merged target conversation",
      });
      assert.strictEqual(apiRequests.length, 2);
      assert.strictEqual(
        apiRequests[1].url,
        "https://api.helpscout.net/v3/conversations/222"
      );
      assert.strictEqual(
        apiRequests[1].headers.Authorization,
        "Bearer mock-token-1"
      );

      // Relative Location header also works
      const mergedRelative = await client.get("conversations", 333);
      assert.strictEqual(mergedRelative.id, 222);

      // Cross-origin 301 redirect is NOT followed (never leaks Bearer token)
      await assert.rejects(
        () => client.get("conversations", 444),
        (err) => err instanceof HelpScoutApiError && err.status === 301
      );
      assert.ok(
        !apiRequests.some((r) => r.url.includes("evil.example.com"))
      );
    });
  });

  describe("Bearer token stays on the configured API origins", function () {
    const foreignOrigin = validationError(
      "FOREIGN_ORIGIN",
      "url",
      /does not resolve to the configured Help Scout API origin/
    );
    const apiStatus = (status) => (err) => {
      assert.ok(err instanceof HelpScoutApiError);
      assert.strictEqual(err.status, status);
      return true;
    };

    // Foreign origins and inputs that must never be treated as API paths.
    const REJECTED_LOCATIONS = [
      "https://evil.example.com/v2/conversations?email=private@example.com",
      "HTTPS://EVIL.EXAMPLE.COM/v2/conversations",
      "//evil.example.com/v2/conversations",
      "/\\evil.example.com/v2/conversations",
      "\\\\evil.example.com/v2/conversations",
      "\\/evil.example.com/v2/conversations",
      "https:\\\\evil.example.com/v2/conversations",
      "http://api.helpscout.net/v2/conversations",
      "https://api.helpscout.net:8443/v2/conversations",
      "https://sub.api.helpscout.net/v2/conversations",
      "https://api.helpscout.net.evil.example.com/v2/conversations",
      "https://api.helpscout.net@evil.example.com/v2/conversations",
      "///evil.example.com/v2/conversations",
      "file:///etc/passwd",
      "file:/etc/passwd",
      "data:text/plain,hi",
      "blob:https://api.helpscout.net/123",
      "http:evil.example.com",
      "https:evil.example.com",
      " https://evil.example.com",
      "/\t/evil.example.com",
      "http://[bad",
    ];
    // Node rejects LF and DEL in HTTP headers and newer Axios releases
    // strip them from mocked headers. Exercise these as raw request inputs.
    const REJECTED_REQUEST_URLS = [
      ...REJECTED_LOCATIONS,
      "https://api.helpscout.net/u\nsers",
      "users\x7f",
    ];

    it("rejects foreign, protocol-relative and backslash URLs in sendApiRequest() before authenticating", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) => createMockResponse(config, { ok: true })
      );

      for (const url of REJECTED_REQUEST_URLS) {
        for (const requestOptions of [undefined, { version: "v3" }]) {
          await assert.rejects(
            () =>
              client.sendApiRequest(
                "GET",
                url,
                undefined,
                undefined,
                requestOptions
              ),
            foreignOrigin,
            url
          );
        }
      }

      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("rejects foreign URLs passed to httpClient directly without attaching the token", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) => createMockResponse(config, { ok: true })
      );
      await client.authenticate();
      assert.ok(client.apiTokens.accessToken);

      for (const url of REJECTED_REQUEST_URLS) {
        await assert.rejects(() => client.httpClient.get(url), foreignOrigin);
      }
      await assert.rejects(
        () =>
          client.httpClient.request({
            url: "conversations",
            baseURL: "https://evil.example.com/v2/",
          }),
        foreignOrigin
      );

      assert.strictEqual(authRequests.length, 1);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("rejects the removed requestOptions.baseUrl, whatever its origin", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) => createMockResponse(config, { ok: true })
      );

      for (const baseUrl of [
        "https://evil.example.com/api",
        "https://api.helpscout.net/v2/",
      ]) {
        await assert.rejects(
          () =>
            client.sendApiRequest("GET", "mailboxes", undefined, undefined, {
              baseUrl,
            }),
          validationError(
            "UNSUPPORTED_PARAMETER",
            "baseUrl",
            /requestOptions\.baseUrl is not supported/
          )
        );
      }

      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);
    });

    it("keeps relative paths and same-origin absolute URLs working", async function () {
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, { ok: true })
      );

      await client.sendApiRequest("GET", "mailboxes");
      await client.sendApiRequest("GET", "/mailboxes");
      await client.sendApiRequest(
        "GET",
        "conversations/1",
        undefined,
        undefined,
        { version: "v3" }
      );
      await client.sendApiRequest(
        "GET",
        "https://api.helpscout.net/v3/conversations/2?embed=threads"
      );
      await client.sendApiRequest(
        "GET",
        "HTTPS://API.HELPSCOUT.NET:443/v2/users/me"
      );
      await client.httpClient.get("tags");
      await client.httpClient.get("https://api.helpscout.net/v2/mailboxes", {
        baseURL: "",
      });
      await client.sendApiRequest("GET", "conversations?query=status:active");

      assert.deepStrictEqual(
        apiRequests.map((r) => r.url),
        [
          "https://api.helpscout.net/v2/mailboxes",
          "https://api.helpscout.net/v2/mailboxes",
          "https://api.helpscout.net/v3/conversations/1",
          "https://api.helpscout.net/v3/conversations/2?embed=threads",
          "https://api.helpscout.net/v2/users/me",
          "https://api.helpscout.net/v2/tags",
          "https://api.helpscout.net/v2/mailboxes",
          "https://api.helpscout.net/v2/conversations?query=status:active",
        ]
      );
      for (const request of apiRequests) {
        assert.strictEqual(request.headers.Authorization, "Bearer mock-token-1");
      }
    });

    it("allows the origins configured in the constructor, and only those", async function () {
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) => createMockResponse(config, { ok: true }),
        {
          baseUrl: "http://127.0.0.1:4010/v2",
          baseUrlV3: "http://localhost:4011/v3",
        }
      );

      await client.sendApiRequest("GET", "mailboxes");
      await client.sendApiRequest(
        "GET",
        "conversations/1",
        undefined,
        undefined,
        { version: "v3" }
      );
      await client.sendApiRequest("GET", "http://127.0.0.1:4010/v2/users/me");
      await client.sendApiRequest("GET", "http://localhost:4011/v3/customers");

      await assert.rejects(
        () =>
          client.sendApiRequest(
            "GET",
            "https://api.helpscout.net/v2/mailboxes"
          ),
        foreignOrigin
      );
      await assert.rejects(
        () => client.sendApiRequest("GET", "http://127.0.0.1:4011/v3/x"),
        foreignOrigin
      );
      await assert.rejects(
        () => client.sendApiRequest("GET", "https://127.0.0.1:4010/v2/x"),
        foreignOrigin
      );
      await assert.rejects(
        () => client.sendApiRequest("GET", "//localhost:4010/v2/x"),
        foreignOrigin
      );

      assert.strictEqual(
        authRequests[0].url,
        "http://127.0.0.1:4010/v2/oauth2/token"
      );
      assert.deepStrictEqual(
        apiRequests.map((r) => r.url),
        [
          "http://127.0.0.1:4010/v2/mailboxes",
          "http://localhost:4011/v3/conversations/1",
          "http://127.0.0.1:4010/v2/users/me",
          "http://localhost:4011/v3/customers",
        ]
      );
    });

    it("refuses to follow _links.next to another origin in listAll() and fetchNextPage()", async function () {
      const FOREIGN_NEXT_LINKS = [
        "https://evil.example.com/v3/customers?cursor=c2",
        "//evil.example.com/v3/customers?cursor=c2",
        "/\\evil.example.com/v3/customers?cursor=c2",
        "\\\\evil.example.com/v3/customers?cursor=c2",
      ];
      let nextHref;
      const { client, apiRequests } = setupMockClient(async (_req, config) =>
        createMockResponse(config, {
          _embedded: { customers: [{ id: 1 }] },
          _links: { next: { href: nextHref } },
        })
      );

      for (const href of FOREIGN_NEXT_LINKS) {
        nextHref = href;
        apiRequests.length = 0;

        await assert.rejects(() => client.listAll("customers"), foreignOrigin);
        assert.strictEqual(apiRequests.length, 1, href);

        const firstPage = await client.listPage("customers");
        assert.strictEqual(firstPage.hasMore, true);
        await assert.rejects(
          () => client.fetchNextPage(firstPage),
          foreignOrigin
        );
        assert.strictEqual(apiRequests.length, 2, href);
      }

      // A page object built or altered by the caller gets the same check.
      await assert.rejects(
        () =>
          client.fetchNextPage({
            items: [],
            hasMore: true,
            nextUrl: "//evil.example.com/v3/customers?cursor=c2",
            links: {},
          }),
        foreignOrigin
      );
      assert.ok(!apiRequests.some((r) => r.url.includes("evil.example.com")));
    });

    it("rejects malformed pagination links without exposing the input", async function () {
      let links;
      const { client, authRequests, apiRequests } = setupMockClient(
        async (_req, config) => createMockResponse(config, { _links: links }),
        { includeErrorDetails: true }
      );
      const malformed = "http://[bad?email=private@example.com";
      for (const nextUrl of ["///", malformed, "https:evil.example.com"]) {
        await assert.rejects(
          () =>
            client.fetchNextPage({ items: [], hasMore: true, nextUrl, links: {} }),
          foreignOrigin
        );
      }
      assert.strictEqual(authRequests.length, 0);
      assert.strictEqual(apiRequests.length, 0);

      for (const rel of ["next", "self"]) {
        links = { [rel]: { href: malformed } };
        await assert.rejects(() => client.listAll("customers"), foreignOrigin);
      }
      assert.strictEqual(apiRequests.length, 2);
    });

    it("keeps following same-origin and relative _links.next", async function () {
      const { client, apiRequests } = setupMockClient(async (req, config) => {
        if (req.url.includes("cursor=c3")) {
          return createMockResponse(config, {
            _embedded: { customers: [{ id: 3 }] },
            _links: {},
          });
        }
        if (req.url.includes("cursor=c2")) {
          return createMockResponse(config, {
            _embedded: { customers: [{ id: 2 }] },
            _links: { next: { href: "/v3/customers?cursor=c3" } },
          });
        }
        return createMockResponse(config, {
          _embedded: { customers: [{ id: 1 }] },
          _links: {
            next: { href: "https://api.helpscout.net/v3/customers?cursor=c2" },
          },
        });
      });

      const items = await client.listAll("customers");
      assert.deepStrictEqual(items, [{ id: 1 }, { id: 2 }, { id: 3 }]);
      assert.deepStrictEqual(
        apiRequests.map((r) => r.url),
        [
          "https://api.helpscout.net/v3/customers",
          "https://api.helpscout.net/v3/customers?cursor=c2",
          "https://api.helpscout.net/v3/customers?cursor=c3",
        ]
      );
    });

    it("follows a 301 to a separate configured v3 origin without replaying params", async function () {
      const location = "https://v3.example.com/conversations/222";
      const { client, apiRequests } = setupMockClient(
        async (req, config) => {
          if (req.url !== location) {
            throw createAxiosHttpError(config, 301, {}, { location });
          }
          return createMockResponse(config, { id: 222 });
        },
        { baseUrlV3: "https://v3.example.com/" }
      );

      await client.sendApiRequest("GET", "conversations/111", undefined, {
        embed: "threads",
      });
      assert.strictEqual(apiRequests.length, 2);
      assert.strictEqual(apiRequests[1].fullUrl, location);
      assert.strictEqual(apiRequests[1].headers.Authorization, "Bearer mock-token-1");
    });

    it("does not follow 301 redirects to foreign or invalid locations", async function () {
      let location;
      const { client, apiRequests } = setupMockClient(async (_req, config) => {
        throw createAxiosHttpError(config, 301, {}, { location });
      });

      for (const url of REJECTED_LOCATIONS) {
        location = url;
        apiRequests.length = 0;
        await assert.rejects(() => client.get("conversations", 555), apiStatus(301));
        assert.strictEqual(apiRequests.length, 1, location);
      }
    });

    describe("Redirects and response headers over real HTTP", function () {
      const http = require("http");
      const servers = [];
      const listen = (handler) =>
        new Promise((resolve, reject) => {
          const server = http.createServer(handler);
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => {
            server.off("error", reject);
            servers.push(server);
            resolve(`http://127.0.0.1:${server.address().port}`);
          });
        });
      const close = (server) =>
        new Promise((resolve) => server.close(() => resolve()));

      let client, foreignBase, foreignHits, apiHits, redirects, createdHeaders;
      beforeEach(async function () {
        foreignHits = [];
        apiHits = [];
        redirects = new Map();
        createdHeaders = undefined;
        foreignBase = await listen((req, res) => {
          foreignHits.push(req.url);
          res.end("{}");
        });

        const apiBase = await listen((req, res) => {
          apiHits.push({ url: req.url, headers: req.headers });
          res.setHeader("Content-Type", "application/json");
          const redirect = redirects.get(req.url);
          if (redirect) {
            res.writeHead(redirect.status, { Location: redirect.location }).end();
          } else if (req.url === "/v2/oauth2/token") {
            res.end(
              JSON.stringify({ access_token: "real-token", expires_in: 7200 })
            );
          } else if (createdHeaders) {
            res.writeHead(201, createdHeaders).end();
          } else {
            res.end(JSON.stringify({ ok: true }));
          }
        });

        client = new HelpScoutClient(
          { clientId: "test-client-id", clientSecret: "test-client-secret" },
          { baseUrl: `${apiBase}/v2/`, maxRetries: 0, timeout: 2000 }
        );
      });

      afterEach(async function () {
        await Promise.all(servers.splice(0).map(close));
      });

      it("sends the token only to the API, including after a relative 301", async function () {
        const ok = await client.sendApiRequest("GET", "mailboxes");
        assert.deepStrictEqual(ok.data, { ok: true });
        const mailboxesHit = apiHits.find((h) => h.url === "/v2/mailboxes");
        assert.strictEqual(
          mailboxesHit.headers.authorization,
          "Bearer real-token"
        );

        redirects.set("/v3/conversations/111", { status: 301, location: "222" });
        const merged = await client.get("conversations", 111);
        assert.deepStrictEqual(merged, { ok: true });
        const target = apiHits.find((h) => h.url === "/v3/conversations/222");
        assert.strictEqual(target.headers.authorization, "Bearer real-token");

        const foreignHost = foreignBase.slice("http://".length);
        for (const url of [
          `${foreignBase}/steal`,
          `//${foreignHost}/steal`,
          `/\\${foreignHost}/steal`,
          `\\\\${foreignHost}/steal`,
        ]) {
          await assert.rejects(
            () => client.sendApiRequest("GET", url),
            foreignOrigin
          );
        }
        assert.deepStrictEqual(foreignHits, []);
      });

      for (const adapter of ["http", "fetch"]) {
        it(`ignores repeated Resource-ID headers with the ${adapter} adapter`, async function () {
          if (adapter === "fetch" && typeof fetch !== "function") this.skip();
          client.httpClient.defaults.adapter = adapter;
          createdHeaders = {
            "Resource-ID": ["701", "702"],
            Location: "/v2/conversations/123",
          };
          assert.strictEqual(await client.create("conversations", {}), undefined);
          assert.strictEqual(await client.addNoteToConversation(55, "Note"), undefined);
          const reply = { customer: { id: 42 }, text: "Reply" };
          assert.strictEqual(await client.addReplyToConversation(55, reply), undefined);

          createdHeaders = { "Resource-ID": "00701" };
          assert.strictEqual(await client.create("conversations", {}), "00701");
        });

        it(`keeps only embed=threads from v3 request params on a real ${adapter} redirect`, async function () {
          if (adapter === "fetch" && typeof fetch !== "function") this.skip();
          client.httpClient.defaults.adapter = adapter;
          const first = "/v3/conversations/111?embed=threads&other=omit";
          redirects.set(first, { status: 301, location: "222" });
          for (const params of [
            { embed: "threads", other: "omit" },
            new URLSearchParams("embed=threads&other=omit"),
          ]) {
            await client.sendApiRequest("GET", "conversations/111", undefined, params, {
              version: "v3",
            });
          }
          const target = "/v3/conversations/222?embed=threads";
          assert.deepStrictEqual(
            apiHits.map((hit) => hit.url),
            ["/v2/oauth2/token", first, target, first, target]
          );
        });
      }

      it("follows allowed v2 redirects with an invalid v3 base and still blocks foreign origins", async function () {
        client.options.baseUrlV3 = "invalid";
        const first = "/v2/conversations/111?embed=threads";
        redirects.set(first, { status: 301, location: "222" });
        await client.sendApiRequest("GET", "conversations/111?embed=threads");
        assert.deepStrictEqual(
          apiHits.map((hit) => hit.url),
          ["/v2/oauth2/token", first, "/v2/conversations/222"]
        );
        redirects.set(first, { status: 301, location: foreignBase });
        await assert.rejects(
          () => client.sendApiRequest("GET", "conversations/111?embed=threads"),
          apiStatus(301)
        );
        assert.deepStrictEqual(foreignHits, []);
      });

      it("never contacts a foreign redirect target, even with direct Axios overrides", async function () {
        const location = `${foreignBase}/landing`;
        for (const status of [301, 302, 303, 307, 308]) {
          redirects.set("/v2/moved", { status, location });
          await assert.rejects(
            () => client.sendApiRequest("GET", "moved"),
            apiStatus(status)
          );
        }
        redirects.set("/v2/moved", { status: 302, location });
        await assert.rejects(
          () => client.httpClient.get("moved", { maxRedirects: 5 }),
          apiStatus(302)
        );
        assert.deepStrictEqual(foreignHits, []);
      });

      it("checks each hop and stops after five allowed 301s", async function () {
        redirects.set("/v2/start", { status: 301, location: "/v2/next" });
        redirects.set("/v2/next", { status: 301, location: foreignBase });
        await assert.rejects(
          () => client.sendApiRequest("GET", "start"),
          apiStatus(301)
        );
        assert.deepStrictEqual(foreignHits, []);
        assert.deepStrictEqual(
          apiHits.map((hit) => hit.url),
          ["/v2/oauth2/token", "/v2/start", "/v2/next"]
        );

        redirects.set("/v2/loop", { status: 301, location: "/v2/loop" });
        await assert.rejects(() => client.httpClient.head("loop"), apiStatus(301));
        assert.strictEqual(apiHits.filter((h) => h.url === "/v2/loop").length, 6);
      });

      it("does not follow a 301 for writes or a 302 even on the API origin", async function () {
        for (const [method, status] of [["POST", 301], ["GET", 302]]) {
          redirects.set("/v2/moved", { status, location: "/v2/landing" });
          await assert.rejects(
            () => client.sendApiRequest(method, "moved"),
            apiStatus(status)
          );
        }
        assert.ok(!apiHits.some((hit) => hit.url === "/v2/landing"));
      });

      it("keeps redirects manual when using the Node fetch adapter", async function () {
        if (typeof fetch !== "function") this.skip();
        await client.authenticate();
        redirects.set("/v2/moved", { status: 302, location: foreignBase });
        await assert.rejects(
          () =>
            client.httpClient.get("moved", {
              adapter: "fetch",
              fetchOptions: { redirect: "follow" },
            }),
          apiStatus(302)
        );
        assert.deepStrictEqual(foreignHits, []);
      });

      it("never replays the OAuth POST body on a 307 or 308", async function () {
        for (const status of [307, 308]) {
          redirects.set("/v2/oauth2/token", { status, location: foreignBase });
          await assert.rejects(() => client.authenticate(), apiStatus(status));
        }
        assert.deepStrictEqual(foreignHits, []);
        assert.strictEqual(apiHits.length, 2);
      });
    });
  });
});
