import axios, { type AxiosInstance, type InternalAxiosRequestConfig } from "axios";
import type * as Types from "./types";

// Defaults
const BASE_URL_V2 = "https://api.helpscout.net/v2/";
const BASE_URL_V3 = "https://api.helpscout.net/v3/";
const RATE_LIMIT = 200; // tightest rate limit possible is 150 ms between calls
const MAX_RATE_LIMIT_RETRIES = 5;

const V3_LIST_RESOURCES = new Set([
  "customers",
  "customers/search",
  "conversations",
  "conversations/search",
]);

const SEARCH_RESOURCES = new Set<Types.SearchResource>([
  "conversations",
  "customers",
]);

interface RetryableRequestConfig extends InternalAxiosRequestConfig {
  _authRetried?: boolean;
  _rateLimitRetries?: number;
}

interface ResolvedListEndpoint {
  url: string;
  embeddedKey: string;
}

interface ResolvedGetEndpoint {
  url: string;
  normalizedSubResource: string;
  hasSubResource: boolean;
  hasSubResourceId: boolean;
}

function normalizeBaseUrl(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function deriveV3BaseUrl(v2BaseUrl: string): string {
  if (/\/v2\/$/i.test(v2BaseUrl)) {
    return v2BaseUrl.replace(/\/v2\/$/i, "/v3/");
  }
  return BASE_URL_V3;
}

function normalizeSegment(segment: string): string {
  return segment.replace(/^\/+|\/+$/g, "");
}

function getLastSegment(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function resolveUrl(href: string, baseUrl: string): string {
  return new URL(href, baseUrl).toString();
}

function extractCursorFromUrl(
  url: string | undefined,
  baseUrl: string
): string | undefined {
  if (!url) {
    return undefined;
  }
  try {
    const parsed = new URL(url, baseUrl);
    const cursor = parsed.searchParams.get("cursor");
    return cursor !== null && cursor !== "" ? cursor : undefined;
  } catch {
    return undefined;
  }
}

function parseRetryAfterMs(headers: any, fallbackMs: number): number {
  const raw =
    headers?.["x-ratelimit-retry-after"] ?? headers?.["retry-after"];
  if (raw !== undefined && raw !== null) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.ceil(seconds * 1000);
    }
  }
  return fallbackMs;
}

class HelpScoutClient {
  apiCredentials: HelpScoutClient.ApiCredentials;
  apiTokens: HelpScoutClient.ApiAuthTokens | undefined;
  options: HelpScoutClient.ClientOptions;
  httpClient: AxiosInstance;

  constructor(
    credentials: HelpScoutClient.ApiCredentials,
    options?: HelpScoutClient.OptionsParams
  ) {
    this.apiCredentials = credentials;

    const baseUrl = normalizeBaseUrl(options?.baseUrl ?? BASE_URL_V2);
    const baseUrlV3 = normalizeBaseUrl(
      options?.baseUrlV3 ?? deriveV3BaseUrl(baseUrl)
    );

    this.options = {
      baseUrl,
      baseUrlV3,
      rateLimit: options?.rateLimit ?? RATE_LIMIT,
    };

    this.httpClient = axios.create({
      baseURL: this.options.baseUrl,
      headers: {
        "Content-Type": "application/json",
      },
    });

    this.httpClient.interceptors.request.use(async (config) => {
      if (this.apiTokens !== undefined) {
        config.headers.Authorization = `Bearer ${this.apiTokens.accessToken}`;
      }
      return config;
    });

    this.httpClient.interceptors.response.use(
      (response) => response,
      async (error) => {
        if (!axios.isAxiosError(error) || !error.config) {
          return await Promise.reject(error);
        }

        const requestConfig = error.config as RetryableRequestConfig;

        if (error.response?.status === 401 && !requestConfig._authRetried) {
          requestConfig._authRetried = true;
          this.apiTokens = undefined;
          await this.authenticate();
          return await this.httpClient.request(requestConfig);
        }

        if (error.response?.status === 429) {
          const retries = requestConfig._rateLimitRetries ?? 0;
          if (retries < MAX_RATE_LIMIT_RETRIES) {
            requestConfig._rateLimitRetries = retries + 1;
            const retryAfterMs = parseRetryAfterMs(
              error.response.headers,
              this.options.rateLimit
            );
            await new Promise((resolve) => setTimeout(resolve, retryAfterMs));
            return await this.httpClient.request(requestConfig);
          }
        }

        return await Promise.reject(error);
      }
    );
  }

  async authenticate(): Promise<void> {
    if (
      this.apiTokens === undefined ||
      this.apiTokens.expiresAt <= Date.now()
    ) {
      await this.#fetchAccessToken();
    }
  }

  async #fetchAccessToken(): Promise<HelpScoutClient.ApiAuthTokens> {
    if (!this.apiCredentials.clientId || !this.apiCredentials.clientSecret) {
      throw new Error(
        "Client ID and Client Secret are required to authenticate with HelpScout API"
      );
    }

    const response = await axios({
      url: this.options.baseUrl + "oauth2/token",
      method: "POST",
      // Sent as a form body so the credentials stay out of the URL.
      data: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.apiCredentials.clientId,
        client_secret: this.apiCredentials.clientSecret,
      }),
    });

    const tokenData = response.data;
    const rawExpiresIn = tokenData?.expires_in;
    const expiresIn = Number(rawExpiresIn);
    if (
      typeof tokenData?.access_token !== "string" ||
      tokenData.access_token === "" ||
      typeof rawExpiresIn === "boolean" ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0
    ) {
      throw new Error(
        "HelpScout API returned an invalid response from the OAuth2 token endpoint"
      );
    }

    this.apiTokens = {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: expiresIn * 1000 + Date.now(),
    };

    return this.apiTokens;
  }

  #buildParentSegment(
    parentResource?: string,
    parentResourceId?: string | number
  ): string {
    const normalizedParent =
      parentResource !== undefined ? normalizeSegment(parentResource) : "";
    if (
      normalizedParent !== "" &&
      parentResourceId !== undefined &&
      parentResourceId !== ""
    ) {
      return `${normalizedParent}/${parentResourceId}/`;
    }
    return "";
  }

  #normalizeQueryParams(
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null
  ): Record<string, any> | URLSearchParams | undefined {
    if (
      queryParams === undefined ||
      queryParams === null ||
      queryParams === ""
    ) {
      return undefined;
    }

    if (typeof queryParams === "string") {
      const trimmed = queryParams.startsWith("?")
        ? queryParams.slice(1)
        : queryParams;
      return trimmed === "" ? undefined : new URLSearchParams(trimmed);
    }

    if (queryParams instanceof URLSearchParams) {
      return queryParams;
    }

    const cleaned: Record<string, any> = {};
    const keys = Object.keys(queryParams);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const value = queryParams[key];
      if (value === undefined || value === null) {
        continue;
      }
      if (Array.isArray(value)) {
        if (value.length > 0) {
          cleaned[key] = value.join(",");
        }
      } else {
        cleaned[key] = value;
      }
    }

    return Object.keys(cleaned).length > 0 ? cleaned : undefined;
  }

  #resolveListEndpoint(
    resource: string,
    parentResource?: string,
    parentResourceId?: string | number
  ): ResolvedListEndpoint {
    const normalizedResource = normalizeSegment(resource);
    const normalizedParent =
      parentResource !== undefined ? normalizeSegment(parentResource) : "";
    const hasParent =
      normalizedParent !== "" &&
      parentResourceId !== undefined &&
      parentResourceId !== "";

    if (!hasParent) {
      if (V3_LIST_RESOURCES.has(normalizedResource)) {
        const embeddedKey = normalizedResource.endsWith("/search")
          ? normalizedResource.slice(0, -"/search".length)
          : normalizedResource;
        return {
          url: this.options.baseUrlV3 + normalizedResource,
          embeddedKey,
        };
      }

      if (/^conversations\/[^/]+\/threads$/.test(normalizedResource)) {
        return {
          url: this.options.baseUrlV3 + normalizedResource,
          embeddedKey: "threads",
        };
      }

      return {
        url: this.options.baseUrl + normalizedResource,
        embeddedKey: getLastSegment(normalizedResource),
      };
    }

    if (
      normalizedParent === "conversations" &&
      normalizedResource === "threads"
    ) {
      return {
        url: `${this.options.baseUrlV3}conversations/${parentResourceId}/threads`,
        embeddedKey: "threads",
      };
    }

    return {
      url: `${this.options.baseUrl}${normalizedParent}/${parentResourceId}/${normalizedResource}`,
      embeddedKey: getLastSegment(normalizedResource),
    };
  }

  #resolveGetEndpoint(
    resource: string,
    resourceId: string | number,
    subResource?: string,
    subResourceId?: string | number
  ): ResolvedGetEndpoint {
    const normalizedResource = normalizeSegment(resource);
    const normalizedSubResource =
      subResource !== undefined ? normalizeSegment(subResource) : "";
    const hasSubResource = normalizedSubResource !== "";
    const hasSubResourceId =
      subResourceId !== undefined && subResourceId !== "";

    const isV3GetConversation =
      normalizedResource === "conversations" && !hasSubResource;
    const isV3ListThreads =
      normalizedResource === "conversations" &&
      normalizedSubResource === "threads" &&
      !hasSubResourceId;

    const baseUrl =
      isV3GetConversation || isV3ListThreads
        ? this.options.baseUrlV3
        : this.options.baseUrl;

    const subResourcePath = hasSubResource
      ? hasSubResourceId
        ? `/${normalizedSubResource}/${subResourceId}`
        : `/${normalizedSubResource}`
      : "";

    return {
      url: `${baseUrl}${normalizedResource}/${resourceId}${subResourcePath}`,
      normalizedSubResource,
      hasSubResource,
      hasSubResourceId,
    };
  }

  async #fetchPage<T = any>(
    url: string,
    embeddedKey: string,
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null
  ): Promise<HelpScoutClient.PaginatedResponse<T>> {
    const params = this.#normalizeQueryParams(queryParams);
    const response = await this.sendApiRequest("GET", url, undefined, params);
    const data = response.data ?? {};
    const rawItems = data._embedded?.[embeddedKey];
    const items: T[] = Array.isArray(rawItems) ? rawItems : [];
    const links: HelpScoutClient.HalLinks = data._links ?? {};
    const nextHref = links.next?.href;
    const nextUrl = nextHref ? resolveUrl(nextHref, url) : undefined;
    const nextCursor = extractCursorFromUrl(nextUrl, url);

    const result: HelpScoutClient.PaginatedResponse<T> = {
      items,
      nextCursor,
      nextUrl,
      hasMore: nextUrl !== undefined,
      links,
    };

    if (data.page !== undefined) {
      result.page = data.page;
    }

    return result;
  }

  async #fetchAllPages<T = any>(
    initialUrl: string,
    embeddedKey: string,
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null,
    options?: HelpScoutClient.PaginationOptions
  ): Promise<T[]> {
    const maxPages = options?.maxPages;
    const delayMs = options?.delayMs ?? 0;

    if (maxPages !== undefined && maxPages <= 0) {
      return [];
    }

    const allItems: T[] = [];
    const visitedUrls = new Set<string>();

    let currentPage = await this.#fetchPage<T>(
      initialUrl,
      embeddedKey,
      queryParams
    );
    allItems.push(...currentPage.items);

    if (currentPage.links.self?.href) {
      visitedUrls.add(resolveUrl(currentPage.links.self.href, initialUrl));
    }

    let pagesFetched = 1;

    while (
      currentPage.hasMore &&
      currentPage.nextUrl !== undefined &&
      (maxPages === undefined || pagesFetched < maxPages)
    ) {
      const nextUrl = currentPage.nextUrl;
      if (visitedUrls.has(nextUrl)) {
        break;
      }
      visitedUrls.add(nextUrl);

      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      // Follow _links.next directly without re-passing queryParams, as it already
      // contains the cursor/page token and original filters/sort parameters.
      currentPage = await this.#fetchPage<T>(nextUrl, embeddedKey);
      allItems.push(...currentPage.items);
      pagesFetched++;
    }

    return allItems;
  }

  #validateSearchInput(
    resource: HelpScoutClient.SearchResource,
    query: string
  ): void {
    if (!SEARCH_RESOURCES.has(resource)) {
      throw new Error(
        `Search is only supported for "conversations" and "customers" resources (received "${resource}")`
      );
    }
    if (typeof query !== "string" || query.trim() === "") {
      throw new Error("A non-empty query string is required for search");
    }
  }

  async sendApiRequest(
    method: HelpScoutClient.HttpMethod,
    url: string,
    data: any = undefined,
    params?: Record<string, any> | URLSearchParams
  ): Promise<any> {
    await this.authenticate();

    const res = await this.httpClient({ url, method, data, params });

    return res;
  }

  async create(
    resource: string,
    data: any,
    parentResource?: string,
    parentResourceId?: string | number
  ): Promise<any> {
    const parentSegment = this.#buildParentSegment(
      parentResource,
      parentResourceId
    );
    const normalizedResource = normalizeSegment(resource);

    const resourceRes = await this.sendApiRequest(
      "POST",
      this.options.baseUrl + parentSegment + normalizedResource,
      data
    );

    return resourceRes.headers["resource-id"];
  }

  async listPage<T = any>(
    resource: string,
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null,
    parentResource?: string,
    parentResourceId?: string | number
  ): Promise<HelpScoutClient.PaginatedResponse<T>> {
    const { url, embeddedKey } = this.#resolveListEndpoint(
      resource,
      parentResource,
      parentResourceId
    );
    return await this.#fetchPage<T>(url, embeddedKey, queryParams);
  }

  async list<T = any>(
    resource: string,
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null,
    parentResource?: string,
    parentResourceId?: string | number
  ): Promise<T[]> {
    const page = await this.listPage<T>(
      resource,
      queryParams,
      parentResource,
      parentResourceId
    );
    return page.items;
  }

  async listAll<T = any>(
    resource: string,
    queryParams?: HelpScoutClient.QueryParams | string | URLSearchParams | null,
    parentResource?: string,
    parentResourceId?: string | number,
    options?: HelpScoutClient.PaginationOptions
  ): Promise<T[]> {
    const { url, embeddedKey } = this.#resolveListEndpoint(
      resource,
      parentResource,
      parentResourceId
    );
    return await this.#fetchAllPages<T>(url, embeddedKey, queryParams, options);
  }

  async searchPage<T = any>(
    resource: "conversations",
    query: string,
    queryParams?: HelpScoutClient.SearchConversationsParams
  ): Promise<HelpScoutClient.PaginatedResponse<T>>;
  async searchPage<T = any>(
    resource: "customers",
    query: string,
    queryParams?: HelpScoutClient.SearchCustomersParams
  ): Promise<HelpScoutClient.PaginatedResponse<T>>;
  async searchPage<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: HelpScoutClient.SearchQueryParams
  ): Promise<HelpScoutClient.PaginatedResponse<T>>;
  async searchPage<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: HelpScoutClient.SearchQueryParams
  ): Promise<HelpScoutClient.PaginatedResponse<T>> {
    this.#validateSearchInput(resource, query);
    const url = `${this.options.baseUrlV3}${resource}/search`;
    const mergedParams = Object.assign({}, queryParams, { query });
    return await this.#fetchPage<T>(url, resource, mergedParams);
  }

  async search<T = any>(
    resource: "conversations",
    query: string,
    queryParams?: HelpScoutClient.SearchConversationsParams
  ): Promise<T[]>;
  async search<T = any>(
    resource: "customers",
    query: string,
    queryParams?: HelpScoutClient.SearchCustomersParams
  ): Promise<T[]>;
  async search<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: HelpScoutClient.SearchQueryParams
  ): Promise<T[]>;
  async search<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: HelpScoutClient.SearchQueryParams
  ): Promise<T[]> {
    const page = await this.searchPage<T>(resource, query, queryParams);
    return page.items;
  }

  async searchAll<T = any>(
    resource: "conversations",
    query: string,
    queryParams?: HelpScoutClient.SearchConversationsParams,
    options?: HelpScoutClient.PaginationOptions
  ): Promise<T[]>;
  async searchAll<T = any>(
    resource: "customers",
    query: string,
    queryParams?: HelpScoutClient.SearchCustomersParams,
    options?: HelpScoutClient.PaginationOptions
  ): Promise<T[]>;
  async searchAll<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: HelpScoutClient.SearchQueryParams,
    options?: HelpScoutClient.PaginationOptions
  ): Promise<T[]>;
  async searchAll<T = any>(
    resource: HelpScoutClient.SearchResource,
    query: string,
    queryParams?: HelpScoutClient.SearchQueryParams,
    options?: HelpScoutClient.PaginationOptions
  ): Promise<T[]> {
    this.#validateSearchInput(resource, query);
    const url = `${this.options.baseUrlV3}${resource}/search`;
    const mergedParams = Object.assign({}, queryParams, { query });
    return await this.#fetchAllPages<T>(url, resource, mergedParams, options);
  }

  async get<T = any>(
    resource: string,
    resourceId: string | number,
    embed?: string[] | string,
    subResource?: string,
    subResourceId?: string | number
  ): Promise<T> {
    const { url, normalizedSubResource, hasSubResource, hasSubResourceId } =
      this.#resolveGetEndpoint(resource, resourceId, subResource, subResourceId);

    const embedList = Array.isArray(embed)
      ? embed.filter((e) => typeof e === "string" && e.trim() !== "")
      : typeof embed === "string" && embed.trim() !== ""
        ? [embed.trim()]
        : [];

    const embedQueryStr =
      embedList.length > 0
        ? "?embed=" +
          embedList.map((e) => encodeURIComponent(e)).join("&embed=")
        : "";

    const resourceRes = await this.sendApiRequest(
      "GET",
      `${url}${embedQueryStr}`
    );

    if (
      hasSubResource &&
      !hasSubResourceId &&
      resourceRes.data?._embedded?.[normalizedSubResource] !== undefined
    ) {
      return resourceRes.data._embedded[normalizedSubResource];
    }

    return resourceRes.data;
  }

  async updatePut(
    resource: string,
    resourceId: string | number,
    data: any,
    parentResource?: string,
    parentResourceId?: string | number
  ): Promise<void> {
    const parentSegment = this.#buildParentSegment(
      parentResource,
      parentResourceId
    );
    const normalizedResource = normalizeSegment(resource);
    const idSegment =
      resourceId !== undefined && resourceId !== "" ? `/${resourceId}` : "";

    await this.sendApiRequest(
      "PUT",
      `${this.options.baseUrl}${parentSegment}${normalizedResource}${idSegment}`,
      data
    );
  }

  async updatePatch(
    resource: string,
    resourceId: string | number,
    data: any,
    parentResource?: string,
    parentResourceId?: string | number
  ): Promise<void> {
    const parentSegment = this.#buildParentSegment(
      parentResource,
      parentResourceId
    );
    const normalizedResource = normalizeSegment(resource);

    await this.sendApiRequest(
      "PATCH",
      `${this.options.baseUrl}${parentSegment}${normalizedResource}/${resourceId}`,
      data
    );
  }

  async delete(
    resource: string,
    resourceId: string | number,
    parentResource?: string,
    parentResourceId?: string | number
  ): Promise<void> {
    const parentSegment = this.#buildParentSegment(
      parentResource,
      parentResourceId
    );
    const normalizedResource = normalizeSegment(resource);

    await this.sendApiRequest(
      "DELETE",
      `${this.options.baseUrl}${parentSegment}${normalizedResource}/${resourceId}`
    );
  }

  async addNoteToConversation(
    conversationId: string | number,
    text: string
  ): Promise<any> {
    return await this.create(
      "notes",
      { text },
      "conversations",
      conversationId
    );
  }
}

namespace HelpScoutClient {
  export type HttpMethod = Types.HttpMethod;
  export type ApiCredentials = Types.ApiCredentials;
  export type ClientOptions = Types.ClientOptions;
  export type OptionsParams = Types.OptionsParams;
  export type ApiAuthTokenResponse = Types.ApiAuthTokenResponse;
  export type ApiAuthTokens = Types.ApiAuthTokens;
  export type AccessToken = Types.AccessToken;
  export type SuccessCallback<T> = Types.SuccessCallback<T>;
  export type SearchResource = Types.SearchResource;
  export type ConversationStatus = Types.ConversationStatus;
  export type ConversationSortField = Types.ConversationSortField;
  export type SortOrder = Types.SortOrder;
  export type ListConversationsParams = Types.ListConversationsParams;
  export type SearchConversationsParams = Types.SearchConversationsParams;
  export type ListCustomersParams = Types.ListCustomersParams;
  export type SearchCustomersParams = Types.SearchCustomersParams;
  export type ListThreadsParams = Types.ListThreadsParams;
  export type SearchQueryParams = Types.SearchQueryParams;
  export type QueryParams = Types.QueryParams;
  export type HalLink = Types.HalLink;
  export type HalLinks = Types.HalLinks;
  export type PageMetadata = Types.PageMetadata;
  export type PaginatedResponse<T = any> = Types.PaginatedResponse<T>;
  export type PaginationOptions = Types.PaginationOptions;
}

export type {
  HttpMethod,
  ApiCredentials,
  ClientOptions,
  OptionsParams,
  ApiAuthTokenResponse,
  ApiAuthTokens,
  AccessToken,
  SuccessCallback,
  SearchResource,
  ConversationStatus,
  ConversationSortField,
  SortOrder,
  ListConversationsParams,
  SearchConversationsParams,
  ListCustomersParams,
  SearchCustomersParams,
  ListThreadsParams,
  SearchQueryParams,
  QueryParams,
  HalLink,
  HalLinks,
  PageMetadata,
  PaginatedResponse,
  PaginationOptions,
} from "./types";

export default HelpScoutClient;
