import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import zlib from "node:zlib";
import { BADGE_JS_PATH } from "../client/badge.js";

export const DEFAULT_CLIENT_SCRIPT_SRC = "/__xray/client.js";
export const DEFAULT_BADGE_SCRIPT_SRC = BADGE_JS_PATH;

export interface RelaxCspOptions {
  includeStyleSrc?: boolean;
}

export interface HtmlInjectOptions {
  badge?: boolean;
  badgeScriptSrc?: string;
}

const NONCE_RE = /'nonce-([A-Za-z0-9+/=_-]+)'/i;
const HEAD_OPEN_RE = /<head(?:\s[^>]*)?>/i;
const HEAD_CLOSE_RE = /<\/head>/i;
const BODY_OPEN_RE = /<body(?:\s[^>]*)?>/i;
const BODY_CLOSE_RE = /<\/body>/i;
const DOCTYPE_RE = /^<!doctype[^>]*>/i;

const STRIPPED_HTML_HEADERS = new Set([
  "content-encoding",
  "transfer-encoding",
  "content-md5",
  "etag",
]);

function copyHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) {
      out[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  return out;
}

export function isHtmlContentType(
  contentType: string | string[] | undefined,
): boolean {
  if (contentType === undefined) {
    return false;
  }

  const raw = Array.isArray(contentType) ? contentType[0] : contentType;
  if (!raw) {
    return false;
  }

  const mime = (raw.split(";")[0] ?? "").trim().toLowerCase();
  return mime === "text/html" || mime === "application/xhtml+xml";
}

export function isHtmlLikelyRequest(
  headers: IncomingHttpHeaders,
  method = "GET",
): boolean {
  const upperMethod = method.toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD") {
    return false;
  }

  const secFetchDest = headers["sec-fetch-dest"];
  if (typeof secFetchDest === "string" && secFetchDest.toLowerCase() === "document") {
    return true;
  }

  const secFetchMode = headers["sec-fetch-mode"];
  if (typeof secFetchMode === "string" && secFetchMode.toLowerCase() === "navigate") {
    return true;
  }

  const accept = headers["accept"];
  const acceptStr = Array.isArray(accept) ? accept.join(",") : accept;
  return typeof acceptStr === "string" && acceptStr.toLowerCase().includes("text/html");
}

export function decompressBody(
  body: Buffer,
  contentEncoding: string | string[] | undefined,
): Buffer | null {
  if (contentEncoding === undefined) {
    return body;
  }

  const raw = Array.isArray(contentEncoding)
    ? contentEncoding.join(",")
    : contentEncoding;
  const encodings = raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0 && part !== "identity");

  if (encodings.length === 0) {
    return body;
  }

  let current = body;
  try {
    for (let i = encodings.length - 1; i >= 0; i -= 1) {
      const enc = encodings[i];
      if (enc === "gzip" || enc === "x-gzip") {
        current = zlib.gunzipSync(current);
      } else if (enc === "deflate") {
        try {
          current = zlib.inflateSync(current);
        } catch {
          current = zlib.inflateRawSync(current);
        }
      } else if (enc === "br") {
        current = zlib.brotliDecompressSync(current);
      } else {
        return null;
      }
    }
    return current;
  } catch {
    return null;
  }
}

interface CspDirective {
  name: string;
  lowerName: string;
  tokens: string[];
}

function parseCspDirectives(policy: string): CspDirective[] {
  const directives: CspDirective[] = [];
  for (const rawPart of policy.split(";")) {
    const trimmed = rawPart.trim();
    if (!trimmed) {
      continue;
    }
    const tokens = trimmed.split(/\s+/);
    const name = tokens[0];
    if (!name) {
      continue;
    }
    directives.push({
      name,
      lowerName: name.toLowerCase(),
      tokens: tokens.slice(1),
    });
  }
  return directives;
}

function extractNonceFromPolicy(policy: string): string | undefined {
  const directives = parseCspDirectives(policy);
  const priority = ["script-src-elem", "script-src", "default-src"];

  for (const target of priority) {
    const directive = directives.find((d) => d.lowerName === target);
    if (!directive) {
      continue;
    }
    for (const token of directive.tokens) {
      const match = NONCE_RE.exec(token);
      if (match?.[1]) {
        return match[1];
      }
    }
  }

  return undefined;
}

export function extractScriptNonce(
  cspHeader: string | string[] | undefined,
): string | undefined {
  if (cspHeader === undefined) {
    return undefined;
  }

  const policies = Array.isArray(cspHeader) ? cspHeader : [cspHeader];
  for (const policy of policies) {
    const nonce = extractNonceFromPolicy(policy);
    if (nonce) {
      return nonce;
    }
  }
  return undefined;
}

function tokensAllowSelf(tokens: string[]): boolean {
  return tokens.some((token) => {
    const lower = token.toLowerCase();
    return lower === "'self'" || lower === "*";
  });
}

function ensureSelf(tokens: string[]): string[] {
  if (tokensAllowSelf(tokens)) {
    return tokens;
  }

  const hasNone = tokens.some((token) => token.toLowerCase() === "'none'");
  if (hasNone) {
    return tokens.map((token) =>
      token.toLowerCase() === "'none'" ? "'self'" : token,
    );
  }

  return [...tokens, "'self'"];
}

function relaxSingleCsp(policy: string, options: RelaxCspOptions = {}): string {
  const directives = parseCspDirectives(policy);
  if (directives.length === 0) {
    return policy;
  }

  const includeStyleSrc = Boolean(options.includeStyleSrc);
  let hasScriptSrc = false;
  let hasConnectSrc = false;
  let hasStyleSrc = false;
  let hasStyleSrcElem = false;
  let defaultSrc: CspDirective | undefined;

  for (const directive of directives) {
    if (
      directive.lowerName === "script-src" ||
      directive.lowerName === "script-src-elem" ||
      directive.lowerName === "connect-src"
    ) {
      directive.tokens = ensureSelf(directive.tokens);
      if (directive.lowerName === "script-src") {
        hasScriptSrc = true;
      } else if (directive.lowerName === "connect-src") {
        hasConnectSrc = true;
      }
    } else if (
      includeStyleSrc &&
      (directive.lowerName === "style-src" ||
        directive.lowerName === "style-src-elem")
    ) {
      directive.tokens = ensureSelf(directive.tokens);
      if (directive.lowerName === "style-src") {
        hasStyleSrc = true;
      } else {
        hasStyleSrcElem = true;
      }
    } else if (directive.lowerName === "default-src") {
      defaultSrc = directive;
    }
  }

  if (defaultSrc && !tokensAllowSelf(defaultSrc.tokens)) {
    const nonNoneDefaults = defaultSrc.tokens.filter(
      (token) => token.toLowerCase() !== "'none'",
    );
    if (!hasScriptSrc) {
      directives.push({
        name: "script-src",
        lowerName: "script-src",
        tokens: ["'self'", ...nonNoneDefaults],
      });
    }
    if (!hasConnectSrc) {
      directives.push({
        name: "connect-src",
        lowerName: "connect-src",
        tokens: ["'self'", ...nonNoneDefaults],
      });
    }
    if (includeStyleSrc && !hasStyleSrc && !hasStyleSrcElem) {
      directives.push({
        name: "style-src",
        lowerName: "style-src",
        tokens: ["'self'", ...nonNoneDefaults],
      });
    }
  }

  return directives
    .map((directive) =>
      directive.tokens.length > 0
        ? `${directive.name} ${directive.tokens.join(" ")}`
        : directive.name,
    )
    .join("; ");
}

export function relaxCspForXray(
  cspHeader: string | string[],
  options: RelaxCspOptions = {},
): string | string[] {
  if (Array.isArray(cspHeader)) {
    return cspHeader.map((policy) => relaxSingleCsp(policy, options));
  }
  return relaxSingleCsp(cspHeader, options);
}

export function injectScriptIntoHtml(
  html: string,
  scriptSrc = DEFAULT_CLIENT_SCRIPT_SRC,
  nonce?: string,
  options: HtmlInjectOptions = {},
): { html: string; injected: boolean } {
  const nonceAttr = nonce ? ` nonce="${nonce}"` : "";
  const tags: string[] = [];

  if (!html.includes(`src="${scriptSrc}"`) && !html.includes(`src='${scriptSrc}'`)) {
    tags.push(`<script src="${scriptSrc}"${nonceAttr}></script>`);
  }

  if (options.badge) {
    const badgeSrc = options.badgeScriptSrc ?? DEFAULT_BADGE_SCRIPT_SRC;
    if (!html.includes(`src="${badgeSrc}"`) && !html.includes(`src='${badgeSrc}'`)) {
      tags.push(`<script src="${badgeSrc}"${nonceAttr} defer></script>`);
    }
  }

  if (tags.length === 0) {
    return { html, injected: false };
  }

  const tag = tags.join("");

  if (HEAD_OPEN_RE.test(html)) {
    return {
      html: html.replace(HEAD_OPEN_RE, (match) => `${match}${tag}`),
      injected: true,
    };
  }

  if (HEAD_CLOSE_RE.test(html)) {
    return {
      html: html.replace(HEAD_CLOSE_RE, (match) => `${tag}${match}`),
      injected: true,
    };
  }

  if (BODY_OPEN_RE.test(html)) {
    return {
      html: html.replace(BODY_OPEN_RE, (match) => `${match}${tag}`),
      injected: true,
    };
  }

  if (BODY_CLOSE_RE.test(html)) {
    return {
      html: html.replace(BODY_CLOSE_RE, (match) => `${tag}${match}`),
      injected: true,
    };
  }

  if (DOCTYPE_RE.test(html)) {
    return {
      html: html.replace(DOCTYPE_RE, (match) => `${match}${tag}`),
      injected: true,
    };
  }

  return {
    html: `${tag}${html}`,
    injected: true,
  };
}

export function prepareInjectedHtmlResponse(
  body: Buffer,
  headers: IncomingHttpHeaders,
  scriptSrc = DEFAULT_CLIENT_SCRIPT_SRC,
  options: HtmlInjectOptions = {},
): { body: Buffer; headers: OutgoingHttpHeaders; injected: boolean } {
  const decompressed = decompressBody(body, headers["content-encoding"]);
  if (decompressed === null) {
    return {
      body,
      headers: copyHeaders(headers),
      injected: false,
    };
  }

  const nonce = extractScriptNonce(headers["content-security-policy"]);
  const html = decompressed.toString("utf8");
  const result = injectScriptIntoHtml(html, scriptSrc, nonce, options);
  const outBody = Buffer.from(result.html, "utf8");

  const outHeaders: OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    const lowerKey = key.toLowerCase();
    if (STRIPPED_HTML_HEADERS.has(lowerKey)) {
      continue;
    }
    if (lowerKey === "content-security-policy") {
      outHeaders[key] = relaxCspForXray(value, {
        includeStyleSrc: Boolean(options.badge),
      });
      continue;
    }
    outHeaders[key] = Array.isArray(value) ? [...value] : value;
  }

  outHeaders["content-length"] = String(outBody.byteLength);

  return {
    body: outBody,
    headers: outHeaders,
    injected: result.injected,
  };
}
