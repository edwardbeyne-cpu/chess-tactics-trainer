/**
 * Imitates S3 behind CloudFront closely enough to catch routing, header and
 * security policy mistakes before anything is deployed. The rules come from
 * site.template.yaml; the files from the export folder.
 *
 * Not imitated: edge caching, compression, HTTP/2 and 3, access control, API
 * Gateway's own limits. Only a real deployment shows those.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { headersFor, listFiles } from "../upload-plan.mjs";
import { loadTemplate } from "./template.mjs";

const glob = (pattern) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);

function functionFrom(code, name) {
  return new Function(`${code}\nreturn ${name};`)();
}

function securityHeaders(policy, domain) {
  const s = policy.Properties.ResponseHeadersPolicyConfig.SecurityHeadersConfig;
  const headers = {
    "strict-transport-security": `max-age=${s.StrictTransportSecurity.AccessControlMaxAgeSec}`,
    "x-content-type-options": "nosniff",
    "referrer-policy": s.ReferrerPolicy.ReferrerPolicy,
    "content-security-policy": s.ContentSecurityPolicy.ContentSecurityPolicy["Fn::Sub"].replaceAll("${DomainName}", domain),
  };
  if (s.FrameOptions) headers["x-frame-options"] = s.FrameOptions.FrameOption;
  return headers;
}

/**
 * `sync` stands in for the Lambda; by default it is the template's placeholder.
 * @param {{ folder: string, domain?: string, sync?: (event: object) => Promise<{ statusCode?: number, headers?: Record<string, string>, body?: string, isBase64Encoded?: boolean }> }} options
 * @returns {(request: { method?: string, url?: string, headers: object, body?: string }) => Promise<{ status: number, headers: Record<string, string>, body: Buffer }>}
 */
export function createSite({ folder, domain = "chesstacticstrainer.com", sync }) {
  const { Resources } = loadTemplate();
  const root = resolve(folder);
  const config = Resources.Distribution.Properties.DistributionConfig;
  const cleanUrls = functionFrom(Resources.CleanUrls.Properties.FunctionCode, "handler");
  const placeholder = { exports: {} };
  new Function("exports", Resources.SyncFunction.Properties.Code["Fn::If"][2].ZipFile)(placeholder.exports);
  const syncHandler = sync ?? placeholder.exports.handler;

  /** Missing files are a 403: CloudFront may read objects but not list the bucket. */
  function readObject(uri) {
    let key;
    try { key = decodeURIComponent(uri).replace(/^\//, ""); } catch { return { status: 403 }; }
    // Compared with exact names, because S3 minds capitals and a Mac's disk does not.
    if (!listFiles(root).includes(key)) return { status: 403 };
    const { type, cache } = headersFor(key);
    return { status: 200, headers: { "content-type": type, "cache-control": cache }, body: readFileSync(join(root, key)) };
  }

  async function callSync(request, path, query) {
    const result = await syncHandler({
      version: "2.0",
      routeKey: "ANY /api/sync/{proxy+}",
      rawPath: path,
      rawQueryString: query,
      headers: request.headers,
      requestContext: { http: { method: request.method, path, protocol: "HTTP/1.1" } },
      body: request.body,
      isBase64Encoded: false,
    });
    return { status: result.statusCode ?? 200, headers: result.headers ?? {}, body: Buffer.from(result.body ?? "", result.isBase64Encoded ? "base64" : "utf8") };
  }

  return async function respond(request) {
    const [rawPath, query = ""] = request.url.split("?");
    const behavior = config.CacheBehaviors.find((b) => glob(b.PathPattern).test(rawPath)) ?? config.DefaultCacheBehavior;
    const extra = securityHeaders(Resources[behavior.ResponseHeadersPolicyId.Ref], domain);

    let uri = rawPath;
    if (behavior.FunctionAssociations) {
      const querystring = {};
      for (const pair of query.split("&").filter(Boolean)) {
        const [name, ...rest] = pair.split("=");
        const value = rest.join("=");
        if (!querystring[name]) querystring[name] = { value };
        else (querystring[name].multiValue ??= [{ value: querystring[name].value }]).push({ value });
      }
      const result = cleanUrls({ request: { method: request.method, uri, querystring, headers: {} } });
      if (result.statusCode) return { status: result.statusCode, headers: { location: result.headers.location.value }, body: Buffer.alloc(0) };
      uri = result.uri;
    }

    let response = behavior.TargetOriginId === "sync-api" ? await callSync(request, rawPath, query) : readObject(uri);
    const errorPage = config.CustomErrorResponses.find((e) => e.ErrorCode === response.status);
    if (errorPage) response = { ...readObject(errorPage.ResponsePagePath), status: errorPage.ResponseCode };
    return { ...response, headers: { ...response.headers, ...extra } };
  };
}
