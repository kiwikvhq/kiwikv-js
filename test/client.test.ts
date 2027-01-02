// Checks what the client sends and how it reads answers, against a fake fetch.
import { describe, expect, it } from "vitest";
import { DEFAULT_BASE_URL, KiwiError, KiwiKV } from "../src/index";

type Call = { url: string; method: string; headers: Headers; body: string | null };

function fake(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit = {}) => {
    const req = new Request(url, init);
    const body = init.body === undefined ? null : await req.text();
    const call = { url, method: req.method, headers: req.headers, body };
    calls.push(call);
    return answer(call);
  };
  return { calls, kv: new KiwiKV({ apiKey: "kiwi_test", baseUrl: "https://kv.test/", fetch }) };
}

const json = (value: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(value), { ...init, headers: { "Content-Type": "application/json", ...init.headers } });

describe("KiwiKV", () => {
  it("needs an API key and defaults to the public API", () => {
    expect(() => new KiwiKV({ apiKey: "" })).toThrow(TypeError);
    expect(new KiwiKV({ apiKey: "kiwi_x" }).baseUrl).toBe(DEFAULT_BASE_URL);
  });

  it("sends the key and reads values by their type", async () => {
    const { calls, kv } = fake((c) => {
      if (c.url.endsWith("/kv/text")) return new Response("héllo", { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Version-Id": "v1" } });
      if (c.url.endsWith("/kv/obj")) return json({ a: 1 });
      if (c.url.endsWith("/kv/bin")) return new Response(new Uint8Array([0, 255]), { headers: { "Content-Type": "application/octet-stream" } });
      return new Response("not found", { status: 404 });
    });
    expect(await kv.get("text")).toBe("héllo");
    expect(calls[0].url).toBe("https://kv.test/kv/text");
    expect(calls[0].headers.get("Authorization")).toBe("Bearer kiwi_test");
    expect(await kv.get("obj")).toEqual({ a: 1 });
    expect(await kv.get("bin")).toEqual(new Uint8Array([0, 255]));
    expect(await kv.get("obj", { as: "text" })).toBe('{"a":1}');
    expect(await kv.get("missing")).toBeNull();
    expect(await kv.getEntry("text")).toMatchObject({ value: "héllo", versionId: "v1" });
  });

  it('encodes keys and refuses a slash, "." and ".."', async () => {
    const { calls, kv } = fake(() => new Response("x"));
    await kv.get("a b?c");
    expect(calls[0].url).toBe("https://kv.test/kv/a%20b%3Fc");
    await expect(kv.get("a/b")).rejects.toThrow(TypeError);
    // "." and ".." would be read as folders in the address: "." would list the keys.
    for (const key of [".", ".."]) {
      await expect(kv.get(key)).rejects.toThrow(TypeError);
      await expect(kv.put(key, "x")).rejects.toThrow(TypeError);
      await expect(kv.delete(key)).rejects.toThrow(TypeError);
      await expect(kv.versions(key)).rejects.toThrow(TypeError);
    }
    expect(calls).toHaveLength(1);
    await kv.get("doc", { version: "v 1" });
    expect(calls[1].url).toBe("https://kv.test/kv/doc?version=v%201");
  });

  it("sends other calls to the same host, whatever the path", async () => {
    const { calls, kv } = fake(() => new Response("x"));
    for (const path of ["/usage", "usage", "@other.test/x", ".other.test/x"]) await kv.request(path);
    expect(calls.map((c) => c.url)).toEqual(["/usage", "/usage", "/@other.test/x", "/.other.test/x"].map((p) => `https://kv.test${p}`));
  });

  it("puts strings, JSON and bytes with their options as headers", async () => {
    const { calls, kv } = fake(() => new Response("", { headers: { "X-Version-Id": "v2", "Kiwi-Expires-At": "2000000000" } }));
    const saved = await kv.put("k", "text", { ifMatch: "v1", expiresIn: 60, maxVersions: 3 });
    expect(saved).toMatchObject({ versionId: "v2", expiresAt: 2000000000 });
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].body).toBe("text");
    expect(calls[0].headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(calls[0].headers.get("If-Match")).toBe("v1");
    expect(calls[0].headers.get("Kiwi-Expires-In")).toBe("60");
    expect(calls[0].headers.get("Kiwi-Max-Versions")).toBe("3");

    await kv.put("k", { n: 1 }, { onlyIfNew: true, expiresAt: new Date(2_000_000_000_000) });
    expect(calls[1].body).toBe('{"n":1}');
    expect(calls[1].headers.get("Content-Type")).toBe("application/json");
    expect(calls[1].headers.get("If-None-Match")).toBe("*");
    expect(calls[1].headers.get("Kiwi-Expires-At")).toBe("2000000000");

    await kv.put("k", new Uint8Array([1, 2]));
    expect(calls[2].headers.get("Content-Type")).toBe("application/octet-stream");
  });

  it("turns refusals into KiwiError", async () => {
    const { kv } = fake((c) => {
      if (c.method === "PUT") return new Response("version changed", { status: 412 });
      if (c.method === "DELETE") return new Response("read-only key", { status: 403 });
      return new Response("slow down", { status: 429, headers: { "Retry-After": "7" } });
    });
    await expect(kv.put("k", "v", { ifMatch: "old" })).rejects.toMatchObject({ status: 412, isConflict: true, message: "version changed" });
    await expect(kv.delete("k")).rejects.toMatchObject({ isReadOnly: true });
    const err = await kv.usage().catch((e) => e);
    expect(err).toBeInstanceOf(KiwiError);
    expect(err).toMatchObject({ isRateLimited: true, retryAfter: 7 });
  });

  it("counts, lists versions and pages through keys", async () => {
    const { calls, kv } = fake((c) => {
      if (c.url.endsWith("/incr")) return new Response("6\n");
      if (c.url.endsWith("/versions")) {
        return json([{ VersionID: "v2", LastModified: "2026-01-02", IsDeleteMarker: false, Size: 3 }]);
      }
      if (c.url.includes("cursor=c1")) return json({ keys: [{ Key: "b", Size: 1, LastModified: "t", VersionID: "v" }], cursor: null });
      return json({ keys: [{ Key: "a", Size: 1, LastModified: "t", VersionID: "v" }], cursor: "c1" });
    });
    expect(await kv.incr("n", 5)).toBe(6);
    expect(calls[0]).toMatchObject({ method: "POST", body: "5" });
    expect(await kv.versions("doc")).toEqual([{ versionId: "v2", lastModified: "2026-01-02", isDeleteMarker: false, size: 3 }]);
    const keys: string[] = [];
    for await (const k of kv.keys({ prefix: "p", pageSize: 1 })) keys.push(k.key);
    expect(keys).toEqual(["a", "b"]);
    expect(calls.at(-1)!.url).toBe("https://kv.test/kv?prefix=p&limit=1&cursor=c1");
  });

  it("connects an agent once its person approves", async () => {
    let polls = 0;
    const seen: string[] = [];
    const fetch = async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/agent/connect")) {
        return json({ code: "ABCD-1234", url: "https://kv.test/connect?code=ABCD-1234", token: "t", expiresIn: 600, interval: 0 }, { status: 201 });
      }
      expect(JSON.parse(String(init.body))).toEqual({ token: "t" });
      return ++polls < 2 ? new Response("waiting", { status: 202 }) : json({ apiKey: "kiwi_new", keyId: "k1", namespace: "default", readOnly: false });
    };
    const out = await KiwiKV.connect({ name: "bot", baseUrl: "https://kv.test", fetch, onCode: (r) => void seen.push(r.code) });
    expect(seen).toEqual(["ABCD-1234"]);
    expect(out).toMatchObject({ apiKey: "kiwi_new", keyId: "k1" });
    expect(out.client).toBeInstanceOf(KiwiKV);
  });

  it("answers a repeat from memory with cache, until its own write", async () => {
    let n = 0;
    const { calls, kv } = fake((c) => (c.method === "GET" ? json({ n: ++n }) : new Response("", { headers: { "X-Version-Id": "v" } })));
    const asked = () => calls.map((c) => `${c.method} ${c.headers.get("Kiwi-Cache") ?? "-"}`);
    const first = await kv.get<{ n: number }>("price", { cache: 60 });
    first!.n = 99; // the caller's own copy
    expect(await kv.get("price", { cache: 60 })).toEqual({ n: 1 });
    expect(await Promise.all([kv.get("other", { cache: 60 }), kv.get("other", { cache: 60 })])).toEqual([{ n: 2 }, { n: 2 }]);
    expect(asked()).toEqual(["GET 60", "GET 60"]);

    expect(await kv.get("price")).toEqual({ n: 3 });
    expect(await kv.get("price", { cache: 0 })).toEqual({ n: 4 });
    await kv.put("price", "x");
    expect(await kv.get("price", { cache: 60 })).toEqual({ n: 5 }); // and it asks the API for the newest
    expect(asked().slice(2)).toEqual(["GET -", "GET 0", "PUT -", "GET 0"]);
    kv.forget();
    expect(await kv.get("price", { cache: 60 })).toEqual({ n: 6 });
    for (const cache of [-1, 1.5, 3601, NaN]) await expect(kv.get("price", { cache })).rejects.toThrow(TypeError);
  });

  it("keeps no refusal and nothing the API has had for too long", async () => {
    const answers = [new Response("wait", { status: 429 }), new Response("a", { headers: { Age: "50" } }), new Response("b")];
    const { calls, kv } = fake(() => answers.shift()!);
    await expect(kv.get("k", { cache: 60 })).rejects.toMatchObject({ isRateLimited: true });
    expect(await kv.get("k", { cache: 60, as: "text" })).toBe("a");
    expect(await kv.get("k", { cache: 60, as: "text" })).toBe("a");
    expect(await kv.get("k", { cache: 30, as: "text" })).toBe("b");
    expect(calls).toHaveLength(3);
  });
});
