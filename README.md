# kiwikv

A small client for [kiwikv](https://kiwikv.my.id), a key-value store with version history: every save is kept as a version you can read or restore, with expiring keys, counters and compare-and-swap.

No dependencies. Runs wherever `fetch` does: Node 18+, Deno, Bun and Cloudflare Workers. For a web page there is a client of its own, which needs no API key: see [In a web page](#in-a-web-page).

```bash
npm install kiwikv
```

pnpm, yarn and Bun take the same name: `pnpm add kiwikv`.

```ts
import { KiwiKV } from "kiwikv";

const kv = new KiwiKV({ apiKey: process.env.KIWI_KEY! }); // a key from https://kiwikv.my.id/dashboard

await kv.put("greeting", "Hello");
await kv.get("greeting"); // "Hello"

await kv.put("user:1", { name: "Budi" }); // objects are stored as JSON
await kv.get<{ name: string }>("user:1"); // { name: "Budi" }
```

## Saving

```ts
const v = await kv.put("doc", "first draft");      // { versionId, updatedAt, contentType, expiresAt }
await kv.put("doc", "second", { ifMatch: v.versionId }); // only if nobody saved since (compare-and-swap)
await kv.put("lock", "me", { onlyIfNew: true });   // only if the key doesn't exist
await kv.put("session", "abc", { expiresIn: 3600 }); // gone in an hour
await kv.put("photo", bytes, { contentType: "image/png" });
```

Strings are saved as text, `Uint8Array`, `ArrayBuffer`, `Blob` and streams as binary, and anything else as JSON.

## Reading

```ts
await kv.get("doc");                      // the value, or null if there's no such key
await kv.get("doc", { as: "bytes" });     // force "text", "json" or "bytes"
await kv.getEntry("doc");                 // { value, versionId, updatedAt, contentType, expiresAt }
await kv.has("doc");                      // true or false, without downloading
```

When a value may be a little old, say how many seconds with `cache` (up to 3600):

```ts
await kv.get("price", { cache: 60 });     // asks the API
await kv.get("price", { cache: 60 });     // within a minute: from this app's memory, with no call
```

A repeat makes no call, so it isn't counted or billed, and many reads of a key at once make one call. On pay as you go, the calls it does make cost the cheaper read price. This client's own writes show at once; a change made elsewhere can take that many seconds. `cache: 0` asks for the newest, and `kv.forget("price")` (or `kv.forget()` for every key) empties the memory. It holds values up to 64 KB, 16 MB in all, for as long as the process runs: on serverless platforms that can be a single request.

Values come back by their content type: JSON is parsed, text is a string, anything else is a `Uint8Array`.

## Versions

```ts
const versions = await kv.versions("doc"); // newest first, deletes included
await kv.get("doc", { version: versions[1].versionId });
await kv.restore("doc", versions[1].versionId); // puts it back as the newest
await kv.delete("doc"); // versions stay for 30 days, so restore still works
```

## Counters

```ts
await kv.incr("page.views");      // 1
await kv.incr("page.views", 10);  // 11
await kv.incr("stock", -1);
```

Concurrent calls never lose a count.

## Listing

```ts
const page = await kv.list({ prefix: "user:", limit: 100 }); // { keys, cursor }
const next = await kv.list({ prefix: "user:", cursor: page.cursor! });

for await (const k of kv.keys({ prefix: "user:" })) console.log(k.key, k.size);
```

## Usage

```ts
await kv.usage(); // your plan and this month's requests, downloads and storage
```

## Errors

Refusals throw `KiwiError` with the `status` and the reason:

```ts
import { KiwiError } from "kiwikv";

try {
  await kv.put("doc", "x", { ifMatch: oldVersion });
} catch (e) {
  if (e instanceof KiwiError && e.isConflict) {
    // someone saved first: read again and retry
  }
  if (e instanceof KiwiError && e.isRateLimited) {
    // wait e.retryAfter seconds
  }
}
```

A read-only key gets `isReadOnly` (403) on every write.

## AI agents without a key

An agent or script can ask its person for a key with an approve link:

```ts
const { client, apiKey } = await KiwiKV.connect({
  name: "My agent",
  onCode: ({ url, code }) => console.log(`Open ${url} and approve code ${code}`),
});
// save apiKey for next time
await client.put("hello", "from the agent");
```

The person signs in, checks the code and presses Approve; `connect` then answers with a working client. It throws if they deny or the code expires (10 minutes).

## In a web page

`kiwikv/browser` lets a page with no server save data, with an app id in place of an API key. Switch on browser access in the dashboard and add your page's web address first. Never put an API key in a page.

```ts
import { KiwiApp } from "kiwikv/browser";

const app = new KiwiApp("app_…");
await app.start();                             // a guest, or the visitor from last time
await app.put("games", ["Sudoku", "Catur"]);   // only this visitor's
await app.get("games");
button.onclick = () => app.signIn();           // the same data on another device

const space = await app.createSpace("Game night", "Sari");
const { link } = await space.invite();         // someone else joins with the link
await space.put("games", ["Domino", "Halma"]); // one list for both

await app.public.get("pick:games");            // what your API key saved for everyone
```

Refusals throw `KiwiAppError` with a `code`. The guide is at https://kiwikv.my.id/docs#web-page.

## Options

```ts
new KiwiKV({
  apiKey: "kiwi_…",
  baseUrl: "https://api.kiwikv.my.id", // the default
  fetch: myFetch,                      // optional: your own fetch
});
```

`kv.request(path, init)` sends any other call with your key and returns the raw `Response`.

Docs: https://kiwikv.my.id/docs · API reference: https://kiwikv.my.id/api-reference

## Development

```sh
npm install
npm test        # unit tests against a fake fetch
npm run build   # writes dist/
```

`dist/` is committed, because installs from GitHub use it as it is. After changing `src/`, run `npm run build` and commit `dist/` too; a test fails when it is out of date.

Bugs and ideas: https://github.com/kiwikvhq/kiwikv-js/issues

## Releasing

1. Bump `version` in package.json and package-lock.json, and commit.
2. In a fresh clone: `npm install`, `npm login`, then `npm publish` (it checks, tests and builds first).

## License

MIT
