# kiwikv

A small client for [kiwikv](https://kiwikv.my.id), a key-value store with version history: every save is kept as a version you can read or restore, with expiring keys, counters and compare-and-swap.

No dependencies. Runs wherever `fetch` does: Node 18+, Deno, Bun, browsers and Cloudflare Workers.

```bash
npm install github:kiwikvhq/kiwikv-js
```

The package isn't on npm yet. This installs the same `kiwikv` package from GitHub, so the import below stays the same. pnpm, yarn and bun take the same `github:kiwikvhq/kiwikv-js`.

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

1. Bump `version` in package.json and commit.
2. `npm login`, then `npm publish --access public` (it checks, tests and builds first).
3. Tag the commit: `git tag v0.1.0 && git push --tags`.

## License

MIT
