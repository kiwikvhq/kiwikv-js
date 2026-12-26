/**
 * kiwikv: a small client for the kiwikv key-value API, with version history,
 * expiring keys, counters and compare-and-swap. No dependencies; runs where
 * `fetch` does (Node 18+, Deno, Bun, browsers, Cloudflare Workers).
 *
 *   import { KiwiKV } from "kiwikv";
 *   const kv = new KiwiKV({ apiKey: process.env.KIWI_KEY! });
 *   await kv.put("greeting", "Hello");
 *   await kv.get("greeting"); // "Hello"
 */
export const DEFAULT_BASE_URL = "https://api.kiwikv.my.id";
/** An answer the API refused, with its status and reason. */
export class KiwiError extends Error {
    status;
    retryAfter;
    constructor(status, message, 
    /** Seconds to wait, on 429. */
    retryAfter = null) {
        super(message || `kiwikv answered ${status}`);
        this.status = status;
        this.retryAfter = retryAfter;
        this.name = "KiwiError";
    }
    /** 412: If-Match or onlyIfNew didn't hold. */
    get isConflict() {
        return this.status === 412;
    }
    get isRateLimited() {
        return this.status === 429;
    }
    get isReadOnly() {
        return this.status === 403;
    }
}
const keyPath = (key) => {
    // "." and ".." would be read as folders in the address.
    if (typeof key !== "string" || key === "" || key === "." || key === ".." || key.includes("/")) {
        throw new TypeError('key must be 1 to 512 bytes, without "/", and not "." or ".."');
    }
    return `/kv/${encodeURIComponent(key)}`;
};
async function fail(res) {
    const ra = res.headers.get("Retry-After");
    const text = (await res.text().catch(() => "")).trim();
    throw new KiwiError(res.status, text || res.statusText, ra && /^\d+$/.test(ra) ? Number(ra) : null);
}
function info(res) {
    const exp = res.headers.get("Kiwi-Expires-At");
    return {
        versionId: res.headers.get("X-Version-Id") ?? res.headers.get("ETag")?.replace(/"/g, "") ?? "",
        updatedAt: res.headers.get("X-Updated-At"),
        contentType: res.headers.get("Content-Type"),
        expiresAt: exp && /^\d+$/.test(exp) ? Number(exp) : null,
    };
}
async function read(res, as) {
    const type = (res.headers.get("Content-Type") ?? "").toLowerCase();
    const kind = as !== "auto" ? as : /\bjson\b/.test(type) ? "json" : type.startsWith("text/") || type === "" ? "text" : "bytes";
    if (kind === "json")
        return res.json();
    if (kind === "text")
        return res.text();
    return new Uint8Array(await res.arrayBuffer());
}
function body(value, contentType) {
    if (typeof value === "string")
        return { body: value, type: contentType ?? "text/plain; charset=utf-8" };
    if (value instanceof Uint8Array || value instanceof ArrayBuffer)
        return { body: value, type: contentType ?? "application/octet-stream" };
    if (typeof Blob !== "undefined" && value instanceof Blob)
        return { body: value, type: contentType ?? (value.type || "application/octet-stream") };
    if (typeof ReadableStream !== "undefined" && value instanceof ReadableStream) {
        return { body: value, type: contentType ?? "application/octet-stream" };
    }
    return { body: JSON.stringify(value), type: contentType ?? "application/json" };
}
export class KiwiKV {
    baseUrl;
    #apiKey;
    #fetch;
    constructor(options) {
        if (!options?.apiKey)
            throw new TypeError("apiKey is required (an API key from the dashboard, kiwi_…)");
        this.#apiKey = options.apiKey;
        this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
        this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    }
    /** One API call; answers the Response as it came, errors included. */
    async request(path, init = {}) {
        const headers = new Headers(init.headers);
        headers.set("Authorization", `Bearer ${this.#apiKey}`);
        // Without the "/", the path could change the host the key goes to.
        return this.#fetch(this.baseUrl + (path.startsWith("/") ? path : `/${path}`), { ...init, headers });
    }
    /** The newest value (or an older `version`); null when the key doesn't exist. */
    async get(key, options = {}) {
        const entry = await this.getEntry(key, options);
        return entry ? entry.value : null;
    }
    /** The value with its version id, time and expiry; null when the key doesn't exist. */
    async getEntry(key, options = {}) {
        const q = options.version ? `?version=${encodeURIComponent(options.version)}` : "";
        const res = await this.request(keyPath(key) + q);
        if (res.status === 404)
            return null;
        if (!res.ok)
            return fail(res);
        return { ...info(res), value: (await read(res, options.as ?? "auto")) };
    }
    /** Whether the key exists, without downloading it. */
    async has(key) {
        const res = await this.request(keyPath(key), { method: "HEAD" });
        if (res.status === 404)
            return false;
        if (!res.ok)
            return fail(res);
        return true;
    }
    /** Saves a new version. Strings are text, bytes and blobs are binary, anything else is JSON. */
    async put(key, value, options = {}) {
        const b = body(value, options.contentType);
        const headers = { "Content-Type": b.type };
        if (options.ifMatch)
            headers["If-Match"] = options.ifMatch;
        if (options.onlyIfNew)
            headers["If-None-Match"] = "*";
        if (options.expiresIn !== undefined)
            headers["Kiwi-Expires-In"] = String(options.expiresIn);
        if (options.expiresAt !== undefined) {
            const at = options.expiresAt instanceof Date ? Math.floor(options.expiresAt.getTime() / 1000) : options.expiresAt;
            headers["Kiwi-Expires-At"] = String(at);
        }
        if (options.maxVersions !== undefined)
            headers["Kiwi-Max-Versions"] = String(options.maxVersions);
        const res = await this.request(keyPath(key), {
            method: "PUT",
            body: b.body,
            headers,
            ...(b.body instanceof ReadableStream ? { duplex: "half" } : {}),
        });
        if (!res.ok)
            return fail(res);
        await res.body?.cancel();
        return info(res);
    }
    /** Deletes the key. Its versions stay for 30 days and can be read or restored. */
    async delete(key) {
        const res = await this.request(keyPath(key), { method: "DELETE" });
        if (!res.ok && res.status !== 404)
            return fail(res);
        await res.body?.cancel();
    }
    /** Adds `by` (default 1, may be negative) to a counter and answers the new total. */
    async incr(key, by = 1, options = {}) {
        const headers = {};
        if (options.ifMatch)
            headers["If-Match"] = options.ifMatch;
        if (options.expiresIn !== undefined)
            headers["Kiwi-Expires-In"] = String(options.expiresIn);
        if (options.expiresAt !== undefined) {
            headers["Kiwi-Expires-At"] = String(options.expiresAt instanceof Date ? Math.floor(options.expiresAt.getTime() / 1000) : options.expiresAt);
        }
        const res = await this.request(`${keyPath(key)}/incr`, { method: "POST", body: String(by), headers });
        if (!res.ok)
            return fail(res);
        return Number((await res.text()).trim());
    }
    /** The key's versions, newest first, deletes included. */
    async versions(key) {
        const res = await this.request(`${keyPath(key)}/versions`);
        if (!res.ok)
            return fail(res);
        const raw = (await res.json());
        return raw.map((v) => ({ versionId: v.VersionID, lastModified: v.LastModified, isDeleteMarker: v.IsDeleteMarker, size: v.Size }));
    }
    /** Puts an older version back as the newest (works on a deleted key too). */
    async restore(key, versionId) {
        const old = await this.getEntry(key, { version: versionId, as: "bytes" });
        if (!old)
            throw new KiwiError(404, `no version ${versionId} of ${key}`);
        const newest = (await this.versions(key))[0];
        return this.put(key, old.value, {
            contentType: old.contentType ?? undefined,
            ...(newest && !newest.isDeleteMarker ? { ifMatch: newest.versionId } : { onlyIfNew: true }),
        });
    }
    /** One page of live keys, sorted. Pass `cursor` from the last page for the next. */
    async list(options = {}) {
        const q = new URLSearchParams();
        if (options.prefix)
            q.set("prefix", options.prefix);
        if (options.limit)
            q.set("limit", String(options.limit));
        if (options.cursor)
            q.set("cursor", options.cursor);
        const res = await this.request(`/kv${q.size ? `?${q}` : ""}`);
        if (!res.ok)
            return fail(res);
        const raw = (await res.json());
        return {
            keys: raw.keys.map((k) => ({ key: k.Key, size: k.Size, lastModified: k.LastModified, versionId: k.VersionID })),
            cursor: raw.cursor ?? null,
        };
    }
    /** Every live key (with a prefix, if given), page after page. */
    async *keys(options = {}) {
        let cursor;
        do {
            const page = await this.list({ prefix: options.prefix, limit: options.pageSize, cursor });
            yield* page.keys;
            cursor = page.cursor ?? undefined;
        } while (cursor);
    }
    /** Your plan and this month's usage against it. */
    async usage() {
        const res = await this.request("/usage");
        if (!res.ok)
            return fail(res);
        return (await res.json());
    }
    /**
     * For an AI agent or script without a key: asks for one with an approve
     * link. `onCode` gets the link to show your person; this resolves with a
     * client using the approved key, or throws if they deny or it expires.
     */
    static async connect(options) {
        const base = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
        const f = options.fetch ?? ((input, init) => fetch(input, init));
        const post = (path, payload) => f(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: options.signal });
        const start = await post("/agent/connect", { name: options.name });
        if (start.status !== 201)
            return fail(start);
        const s = (await start.json());
        await options.onCode({ code: s.code, url: s.url, expiresIn: s.expiresIn });
        let wait = s.interval * 1000;
        const deadline = Date.now() + s.expiresIn * 1000 + 60_000;
        while (Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, wait));
            options.signal?.throwIfAborted();
            const res = await post("/agent/token", { token: s.token });
            if (res.status === 200) {
                const k = (await res.json());
                return { ...k, client: new KiwiKV({ apiKey: k.apiKey, baseUrl: base, fetch: options.fetch }) };
            }
            if (res.status === 202)
                continue;
            if (res.status === 429) {
                wait += 1000;
                continue;
            }
            return fail(res);
        }
        throw new KiwiError(410, "the approve code expired");
    }
}
export default KiwiKV;
