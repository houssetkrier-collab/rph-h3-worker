import type { Env } from "./types.ts";

const DEFAULT_UPSTREAM_ORIGIN = "https://sta1n156.github.io";
const DEFAULT_UPSTREAM_BASE_PATH = "/RP-Hub";

function upstreamBasePath(env: Env): string {
  const path = (env.UPSTREAM_BASE_PATH ?? DEFAULT_UPSTREAM_BASE_PATH).trim().replace(/^\/+|\/+$/g, "");
  return path ? "/" + path : "";
}

function withoutBasePath(path: string, basePath: string): string {
  return basePath && (path === basePath || path.startsWith(basePath + "/"))
    ? path.slice(basePath.length) || "/"
    : path;
}

export function buildUpstreamUrl(requestUrl: URL, env: Env): string {
  const origin = new URL(env.UPSTREAM_ORIGIN?.trim() || DEFAULT_UPSTREAM_ORIGIN).origin;
  const basePath = upstreamBasePath(env);
  return origin + basePath + withoutBasePath(requestUrl.pathname, basePath) + requestUrl.search;
}

export function rewriteUpstreamLocation(
  locationHeader: string,
  requestOrigin: string,
  env: Env,
  upstreamRequestUrl?: string,
): string {
  try {
    const entryUrl = buildUpstreamUrl(new URL(requestOrigin), env);
    const upstreamOrigin = new URL(entryUrl).origin;
    const basePath = upstreamBasePath(env);
    const resolved = new URL(locationHeader, upstreamRequestUrl ?? entryUrl);
    if (resolved.origin !== upstreamOrigin || resolved.username || resolved.password) return locationHeader;
    if (basePath && resolved.pathname !== basePath && !resolved.pathname.startsWith(basePath + "/")) {
      return resolved.href;
    }
    return requestOrigin + withoutBasePath(resolved.pathname, basePath) + resolved.search + resolved.hash;
  } catch {
    return locationHeader;
  }
}

export function isMainHtmlPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/index.html";
}

export async function proxyRpHubRequest(
  request: Request,
  env: Env,
  addonVersion: string,
): Promise<Response> {
  const requestUrl = new URL(request.url);
  const upstreamUrl = buildUpstreamUrl(requestUrl, env);
  const normalizedPath = withoutBasePath(requestUrl.pathname, upstreamBasePath(env));
  const isEntry = isMainHtmlPath(normalizedPath);

  const forwardHeaders = new Headers();
  const copyHeaders = ["Accept", "Accept-Language", "Content-Type"];
  if (!isEntry) copyHeaders.push("Range", "If-Range", "If-None-Match", "If-Modified-Since");
  const isTrustedGalleryLibrary = request.method === "GET" &&
    normalizedPath === "/image/api/library" &&
    Boolean(env.UPSTREAM_ORIGIN?.trim()) &&
    new URL(upstreamUrl).origin !== DEFAULT_UPSTREAM_ORIGIN;
  if (isTrustedGalleryLibrary) copyHeaders.push("x-rp-sync-password");
  for (const name of copyHeaders) {
    const value = request.headers.get(name);
    if (value) forwardHeaders.set(name, value);
  }

  const upstreamResponse = await fetch(upstreamUrl, {
    method: request.method,
    body: request.body,
    headers: forwardHeaders,
    redirect: "manual",
  });
  const headers = new Headers(upstreamResponse.headers);
  // RP-Hub is static. Its upstream cannot set cookies on the Worker origin.
  headers.delete("Set-Cookie");

  if (upstreamResponse.status >= 300 && upstreamResponse.status < 400) {
    const location = headers.get("Location");
    if (location) headers.set("Location", rewriteUpstreamLocation(location, requestUrl.origin, env, upstreamUrl));
  }

  const contentType = headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  const inject = request.method === "GET" && upstreamResponse.status === 200 && isEntry &&
    contentType === "text/html" && requestUrl.searchParams.get("vanilla") !== "1";
  if (inject) {
    headers.set("Cache-Control", "no-cache, must-revalidate");
    for (const name of ["Content-Length", "Content-Encoding", "ETag", "Last-Modified", "Accept-Ranges"]) {
      headers.delete(name);
    }
  }

  const response = new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers,
  });
  if (!inject) return response;

  const scriptTag = '<script src="/__h3/addon.js?v=' + encodeURIComponent(addonVersion) + '" defer></script>';
  return new HTMLRewriter()
    .on('meta[name="viewport"]', {
      element(el) {
        const content = el.getAttribute("content") ?? "width=device-width, initial-scale=1";
        const fitted = /(?:^|,)\s*viewport-fit\s*=/i.test(content)
          ? content.replace(/(^|,)\s*viewport-fit\s*=[^,]*/i, "$1 viewport-fit=cover").trim()
          : content + ", viewport-fit=cover";
        el.setAttribute("content", fitted);
      },
    })
    .on("body", {
      element(el) { el.append(scriptTag, { html: true }); },
    })
    .transform(response);
}
