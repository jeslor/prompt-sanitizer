/**
 * Next.js integration for prompt-sanitizer.
 *
 * Edge-compatible: uses only the Web Fetch API (Request / Response / streams).
 *
 * The recommended entry point is {@link withSanitizer}, which wraps an App
 * Router route handler: the handler receives a request whose JSON body has
 * been anonymized, and its response (JSON, text, or a stream) is restored
 * before it reaches the client.
 *
 * @example
 * ```ts
 * // app/api/chat/route.ts
 * import { Sanitizer } from "prompt-sanitizer";
 * import { withSanitizer } from "prompt-sanitizer/integrations/nextjs";
 *
 * const sanitizer = new Sanitizer();
 *
 * export const POST = withSanitizer(sanitizer, async (req) => {
 *   const { messages } = await req.json();   // PII already replaced
 *   const result = streamText({ model, messages });
 *   return result.toUIMessageStreamResponse(); // restored on the way out
 * });
 * ```
 */

import type { Sanitizer } from "../sanitizer.js";
import type { Session } from "../session.js";
import { StreamDeanonymizer, deanonymizeDeep, jsonStringEscape } from "../streaming.js";

export interface NextjsSanitizerOptions {
  /**
   * Top-level body fields to anonymize.
   * Default: `["prompt", "messages", "input", "query", "content", "text"]`.
   * String fields are anonymized; for arrays of messages, each message's
   * `content` (string or text parts) and `parts` (AI SDK UI messages) are.
   */
  fields?: string[];
  /**
   * Session to use for a request. Default: a fresh session per request.
   * Return a persisted session (`sanitizer.session(id, { store })`) to keep
   * replacements stable across the turns of a conversation.
   */
  getSession?: (request: Request) => Session | Promise<Session>;
}

export interface NextjsMiddlewareOptions extends NextjsSanitizerOptions {
  /** Path prefixes to intercept. Default: every request the matcher sends. */
  routes?: string[];
}

const DEFAULT_FIELDS = ["prompt", "messages", "input", "query", "content", "text"];

// ── Request side ─────────────────────────────────────────────────────────────

async function anonymizeParts(parts: unknown[], session: Session): Promise<unknown[]> {
  return Promise.all(
    parts.map(async (part) => {
      if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
        const p = part as { text: string };
        return { ...p, text: await session.anonymize(p.text) };
      }
      return part;
    }),
  );
}

async function anonymizeMessage(item: unknown, session: Session): Promise<unknown> {
  if (typeof item === "string") return session.anonymize(item);
  if (!item || typeof item !== "object") return item;
  const msg = { ...(item as Record<string, unknown>) };
  if (typeof msg.content === "string") msg.content = await session.anonymize(msg.content);
  else if (Array.isArray(msg.content)) msg.content = await anonymizeParts(msg.content, session);
  if (Array.isArray(msg.parts)) msg.parts = await anonymizeParts(msg.parts, session);
  return msg;
}

async function anonymizeBody(
  body: Record<string, unknown>,
  fields: string[],
  session: Session,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...body };
  for (const field of fields) {
    const val = body[field];
    if (typeof val === "string") out[field] = await session.anonymize(val);
    else if (Array.isArray(val)) out[field] = await Promise.all(val.map((m) => anonymizeMessage(m, session)));
  }
  return out;
}

function isJson(headers: Headers): boolean {
  return (headers.get("content-type") ?? "").includes("application/json");
}

/** Copy `request` with a new JSON body, keeping its class (e.g. NextRequest). */
function withBody(request: Request, body: unknown, extraHeaders: Record<string, string> = {}): Request {
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
  // `duplex` is required by some runtimes but missing from older lib types.
  const init: RequestInit & { duplex: "half" } = {
    method: request.method,
    headers,
    body: JSON.stringify(body),
    signal: request.signal,
    duplex: "half",
  };
  const Ctor = request.constructor as typeof Request;
  try {
    return new Ctor(request.url, init);
  } catch {
    return new Request(request.url, init);
  }
}

// ── Response side ────────────────────────────────────────────────────────────

function restoreStream(
  body: ReadableStream<Uint8Array>,
  session: Session,
  transform?: (original: string) => string,
): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const restorer = new StreamDeanonymizer(session, transform);
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const out = restorer.feed(decoder.decode(chunk, { stream: true }));
        if (out) controller.enqueue(encoder.encode(out));
      },
      flush(controller) {
        const out = restorer.feed(decoder.decode()) + restorer.flush();
        if (out) controller.enqueue(encoder.encode(out));
      },
    }),
  );
}

/**
 * Restore original values in a response: JSON bodies value by value, and text
 * bodies (including event streams) chunk by chunk as they stream. Values in
 * `text/event-stream` bodies are JSON-escaped, since their events are JSON.
 */
async function restoreResponse(response: Response, session: Session): Promise<Response> {
  const type = response.headers.get("content-type") ?? "";
  if (!response.body) return response;

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const init = { status: response.status, statusText: response.statusText, headers };

  if (type.includes("application/json")) {
    const restored = deanonymizeDeep(await response.json(), session);
    return new Response(JSON.stringify(restored), init);
  }
  if (type.startsWith("text/")) {
    const transform = type.includes("text/event-stream") ? jsonStringEscape : undefined;
    return new Response(restoreStream(response.body, session, transform), init);
  }
  return response;
}

// ── Route handler wrapper ────────────────────────────────────────────────────

/**
 * Wrap an App Router route handler. JSON request bodies are anonymized before
 * the handler sees them; the handler's response is restored before it is
 * returned. Non-JSON requests are passed through unchanged, but their
 * responses are still restored.
 */
export function withSanitizer<C extends unknown[]>(
  sanitizer: Sanitizer,
  handler: (request: Request, ...context: C) => Response | Promise<Response>,
  options: NextjsSanitizerOptions = {},
): (request: Request, ...context: C) => Promise<Response> {
  const fields = options.fields ?? DEFAULT_FIELDS;
  return async (request: Request, ...context: C): Promise<Response> => {
    const session = options.getSession ? await options.getSession(request) : sanitizer.session();
    let forwarded = request;
    if (isJson(request.headers)) {
      let body: unknown;
      try {
        body = await request.clone().json();
      } catch {
        body = undefined; // not valid JSON: let the handler deal with it
      }
      if (body && typeof body === "object" && !Array.isArray(body)) {
        forwarded = withBody(request, await anonymizeBody(body as Record<string, unknown>, fields, session));
      }
    }
    return restoreResponse(await handler(forwarded, ...context), session);
  };
}

// ── Middleware (deprecated) ──────────────────────────────────────────────────

/** Header marking a request this middleware already forwarded. */
export const FORWARDED_HEADER = "x-prompt-sanitizer-forwarded";

/** `undefined` tells Next.js to continue to the route as normal. */
type NextMiddlewareFn = (request: Request) => Promise<Response | undefined>;

function randomToken(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

/**
 * Next.js middleware that anonymizes JSON request bodies and restores the
 * responses.
 *
 * @deprecated Use {@link withSanitizer} on the route handler instead. Next.js
 * middleware cannot rewrite a request body, so this middleware forwards the
 * rewritten request with `fetch()`, which costs an extra round trip through
 * your server. (Before 1.2 it also forwarded every request it did not
 * handle, which sent requests back through the middleware in a loop.)
 */
export function createNextjsMiddleware(
  sanitizer: Sanitizer,
  options: NextjsMiddlewareOptions = {},
): NextMiddlewareFn {
  const fields = options.fields ?? DEFAULT_FIELDS;
  const routes = options.routes;
  const token = randomToken();

  return async (request: Request): Promise<Response | undefined> => {
    // Our own forwarded request: let it through to the route.
    if (request.headers.get(FORWARDED_HEADER) === token) return undefined;

    const { pathname } = new URL(request.url);
    if (routes && !routes.some((r) => pathname.startsWith(r))) return undefined;
    if (!isJson(request.headers)) return undefined;

    let body: unknown;
    try {
      body = await request.clone().json();
    } catch {
      return undefined;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;

    const session = options.getSession ? await options.getSession(request) : sanitizer.session();
    const sanitized = await anonymizeBody(body as Record<string, unknown>, fields, session);
    const response = await fetch(withBody(request, sanitized, { [FORWARDED_HEADER]: token }));
    return restoreResponse(response, session);
  };
}

/**
 * Route matcher config helper.
 * Pass the returned object as `export const config` in your middleware.ts.
 *
 * @example
 * ```ts
 * export const config = matcherConfig(["/api/chat", "/api/completion"]);
 * ```
 */
export function matcherConfig(routes: string[]): { matcher: string[] } {
  return { matcher: routes };
}
