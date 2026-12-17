import { afterEach, describe, expect, it, vi } from "vitest";
import { Sanitizer } from "../src/index.js";
import {
  FORWARDED_HEADER,
  createNextjsMiddleware,
  withSanitizer,
} from "../src/integrations/nextjs.js";

const EMAIL = "jane@example.com";

function jsonRequest(body: unknown, path = "/api/chat"): Request {
  const text = JSON.stringify(body);
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(text.length) },
    body: text,
  });
}

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
}

describe("withSanitizer (route handler)", () => {
  it("anonymizes the JSON body and restores a JSON response", async () => {
    let seen: any;
    const POST = withSanitizer(new Sanitizer(), async (req) => {
      seen = await req.json();
      return Response.json({ reply: `I will write to ${seen.prompt.match(/\[EMAIL_\d+\]/)[0]}` });
    });

    const res = await POST(jsonRequest({ prompt: `Email ${EMAIL}`, other: EMAIL }));

    expect(seen.prompt).toBe("Email [EMAIL_1]");
    expect(seen.other).toBe(EMAIL); // not a listed field
    expect(await res.json()).toEqual({ reply: `I will write to ${EMAIL}` });
  });

  it("anonymizes message content strings, content parts and UI message parts", async () => {
    let seen: any;
    const POST = withSanitizer(new Sanitizer(), async (req) => {
      seen = await req.json();
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    });

    await POST(
      jsonRequest({
        messages: [
          { role: "user", content: `I am ${EMAIL}` },
          { role: "user", content: [{ type: "text", text: `cc ${EMAIL}` }] },
          { id: "m1", role: "user", parts: [{ type: "text", text: `from ${EMAIL}` }] },
        ],
      }),
    );

    expect(seen.messages[0].content).toBe("I am [EMAIL_1]");
    expect(seen.messages[1].content[0].text).toBe("cc [EMAIL_1]");
    expect(seen.messages[2].parts[0].text).toBe("from [EMAIL_1]");
    expect(JSON.stringify(seen)).not.toContain(EMAIL);
  });

  it("restores a streamed text response with placeholders split across chunks", async () => {
    const POST = withSanitizer(new Sanitizer(), async () =>
      new Response(streamOf(["Hello [EM", "AIL", "_1], bye"]), {
        headers: { "content-type": "text/plain; charset=utf-8" },
      }),
    );
    const res = await POST(jsonRequest({ prompt: `I am ${EMAIL}` }));
    expect(await res.text()).toBe(`Hello ${EMAIL}, bye`);
  });

  it("JSON-escapes restored values inside event-stream events", async () => {
    const secret = "pa\\ss"; // a backslash must be escaped inside a JSON string
    const POST = withSanitizer(new Sanitizer(), async (req) => {
      const { prompt } = await req.json();
      const token = prompt.match(/\[PASSWORD_\d+\]/)[0];
      const event = JSON.stringify({ type: "text-delta", delta: `it is ${token}` });
      return new Response(streamOf([`data: ${event.slice(0, 30)}`, `${event.slice(30)}\n\n`]), {
        headers: { "content-type": "text/event-stream" },
      });
    });

    const res = await POST(jsonRequest({ prompt: `DB_PASSWORD=${secret}1234` }));
    const line = (await res.text()).trim().replace(/^data: /, "");
    expect(JSON.parse(line).delta).toBe(`it is ${secret}1234`);
  });

  it("drops the stale content-length from the rewritten request and response", async () => {
    let forwardedLength: string | null = "unset";
    const POST = withSanitizer(new Sanitizer(), async (req) => {
      forwardedLength = req.headers.get("content-length");
      return new Response(JSON.stringify({ a: "[EMAIL_1]" }), {
        headers: { "content-type": "application/json", "content-length": "15" },
      });
    });
    const res = await POST(jsonRequest({ prompt: `x ${EMAIL}` }));
    expect(forwardedLength).toBeNull();
    expect(res.headers.get("content-length")).toBeNull();
    expect(await res.json()).toEqual({ a: EMAIL });
  });

  it("passes non-JSON requests through and forwards route context", async () => {
    const handler = vi.fn(async (_req: Request, ctx: { params: { id: string } }) =>
      new Response(`id ${ctx.params.id}`, { headers: { "content-type": "text/plain" } }),
    );
    const GET = withSanitizer(new Sanitizer(), handler);
    const req = new Request("http://localhost/api/item/7");
    const res = await GET(req, { params: { id: "7" } });
    expect(handler.mock.calls[0]![0]).toBe(req);
    expect(await res.text()).toBe("id 7");
  });

  it("uses getSession so replacements stay stable across requests", async () => {
    const sanitizer = new Sanitizer();
    const session = sanitizer.session();
    const seen: string[] = [];
    const POST = withSanitizer(
      sanitizer,
      async (req) => {
        seen.push((await req.json()).prompt);
        return new Response("ok", { headers: { "content-type": "text/plain" } });
      },
      { getSession: () => session },
    );
    await POST(jsonRequest({ prompt: `a@example.com` }));
    await POST(jsonRequest({ prompt: `b@example.com then a@example.com` }));
    expect(seen).toEqual(["[EMAIL_1]", "[EMAIL_2] then [EMAIL_1]"]);
  });
});

describe("createNextjsMiddleware (deprecated)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lets non-matching and non-JSON requests continue without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const mw = createNextjsMiddleware(new Sanitizer(), { routes: ["/api/chat"] });

    expect(await mw(jsonRequest({ prompt: EMAIL }, "/api/other"))).toBeUndefined();
    expect(await mw(new Request("http://localhost/api/chat"))).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards a sanitized request once, lets the forwarded copy through, and restores", async () => {
    const mw = createNextjsMiddleware(new Sanitizer(), { routes: ["/api/chat"] });
    let forwarded: Request | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (req: Request) => {
        forwarded = req;
        const { prompt } = await req.clone().json();
        return Response.json({ echo: prompt });
      }),
    );

    const res = await mw(jsonRequest({ prompt: `Email ${EMAIL}` }));

    expect(await forwarded!.clone().json()).toEqual({ prompt: "Email [EMAIL_1]" });
    expect(forwarded!.headers.get("content-length")).toBeNull();
    // When the forwarded request comes back through the middleware, it passes.
    expect(await mw(forwarded!)).toBeUndefined();
    expect(await res!.json()).toEqual({ echo: `Email ${EMAIL}` });
  });

  it("does not trust a forwarded header it did not set", async () => {
    const mw = createNextjsMiddleware(new Sanitizer());
    const fetchMock = vi.fn(async (req: Request) => Response.json(await req.clone().json()));
    vi.stubGlobal("fetch", fetchMock);

    const req = jsonRequest({ prompt: EMAIL });
    req.headers.set(FORWARDED_HEADER, "guess");
    await mw(req);

    const sent = await (fetchMock.mock.calls[0]![0] as Request).clone().json();
    expect(sent.prompt).toBe("[EMAIL_1]");
  });
});
