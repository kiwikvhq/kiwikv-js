// Checks what the client for a web page sends and keeps, against a fake fetch.
import { describe, expect, it } from "vitest";
import { KiwiApp, KiwiAppError, type KiwiAppOptions } from "../src/browser";

const ID = `app_${"a".repeat(20)}`;
type Call = { path: string; body: Record<string, unknown> };

const shelf = () => {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
};
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers });
const pass = (n: number) => ({ pass: `p${n}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), visitor: "v1", guest: "note" });

function fake(answer: (call: Call) => Response, o: KiwiAppOptions = {}) {
  const calls: Call[] = [];
  let passes = 0;
  const fetch = async (url: string, init: RequestInit = {}) => {
    const call = { path: url.replace(`https://kv.test/app/${ID}`, ""), body: JSON.parse(String(init.body)) };
    calls.push(call);
    return call.path === "/start" ? json(pass(++passes)) : answer(call);
  };
  const storage = o.storage ?? shelf();
  return { calls, storage, app: new KiwiApp(ID, { url: "https://kv.test/", storage, fetch }) };
}
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e instanceof KiwiAppError ? e.code : String(e)));

describe("KiwiApp", () => {
  it("takes an app id, never an API key", () => {
    expect(() => new KiwiApp("kiwi_secret")).toThrow(TypeError);
    expect(new KiwiApp(ID, { storage: null }).who).toBeNull();
  });

  it("starts as a guest, and as the same one the next time", async () => {
    const { app, calls, storage } = fake(() => json({}));
    expect(await app.start()).toEqual({ visitor: "v1", signedIn: false });
    const again = fake(() => json({}), { storage });
    expect(again.app.who).toEqual({ visitor: "v1", signedIn: false });
    await again.app.start();
    expect(calls).toEqual([{ path: "/start", body: {} }]);
    expect(again.calls).toEqual([]); // the pass from before is still good
    again.app.signOut();
    expect(app.who).toBeNull(); // in every tab
  });

  it("saves and reads by type, and opens public data apart", async () => {
    const { app, calls } = fake((c) => {
      if (c.body.do === "put") return json({ version: "v2" });
      if (c.body.key === "missing") return json({ error: "not-found" }, 404);
      return json({ level: 3 }, 200, { "Kiwi-Type": "application/json", "X-Version-Id": "v1" });
    });
    expect(await app.put("save", { level: 3 })).toEqual({ versionId: "v2" });
    expect(await app.get("save")).toEqual({ level: 3 });
    expect(await app.get("missing")).toBeNull();
    await app.public.get("menu:today");
    expect(calls.slice(1).map((c) => c.body)).toEqual([
      { do: "put", key: "save", value: '{"level":3}', type: "application/json", pass: "p1" },
      { do: "get", key: "save", pass: "p1" },
      { do: "get", key: "missing", pass: "p1" },
      { public: true, do: "get", key: "menu:today", pass: "p1" },
    ]);
  });

  it("asks for a new pass once when the old one ended", async () => {
    const { app, calls } = fake((c) => (c.body.pass === "p1" ? json({ error: "pass" }, 401) : json({ value: 1, version: "v" })));
    expect(await app.incr("n")).toBe(1);
    expect(calls.map((c) => c.path)).toEqual(["/start", "", "/start", ""]);
  });

  it("says why a call was refused", async () => {
    const { app } = fake(() => json({ error: "slow-down", message: "too many" }, 429, { "Retry-After": "7" }));
    await expect(app.get("k")).rejects.toMatchObject({ code: "slow-down", message: "too many", status: 429, retryAfter: 7 });
  });

  it("saves in a shared space only over what the page has read", async () => {
    const { app, calls } = fake((c) => {
      if (c.body.do === "get") return new Response("old", { headers: { "Kiwi-Type": "text/plain", "X-Version-Id": "v1" } });
      return c.body.ifVersion === "v1" ? json({ version: "v2" }) : json({ error: "changed" }, 412);
    });
    const space = app.space("s1");
    expect(await code(space.put("list", "new"))).toBe("changed"); // not read yet: only if it is new
    await space.get("list");
    expect(await code(space.put("list", "new"))).toBe("ok");
    expect(calls.filter((c) => c.body.do === "put").map((c) => [c.body.space, c.body.ifNew, c.body.ifVersion])).toEqual([
      ["s1", true, undefined],
      ["s1", undefined, "v1"],
    ]);
  });
});
