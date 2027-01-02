/**
 * kiwikv: a small client for the kiwikv key-value API, with version history,
 * expiring keys, counters and compare-and-swap. No dependencies; runs where
 * `fetch` does (Node 18+, Deno, Bun, Cloudflare Workers). Not for a web page,
 * where anyone could read the API key: that is what browser.ts is for.
 *
 *   import { KiwiKV } from "kiwikv";
 *   const kv = new KiwiKV({ apiKey: process.env.KIWI_KEY! });
 *   await kv.put("greeting", "Hello");
 *   await kv.get("greeting"); // "Hello"
 */
export declare const DEFAULT_BASE_URL = "https://api.kiwikv.my.id";
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type KiwiKVOptions = {
    /** An API key from the dashboard (kiwi_…). */
    apiKey: string;
    /** Default https://api.kiwikv.my.id. */
    baseUrl?: string;
    /** Your own fetch, for tests or custom agents. */
    fetch?: FetchLike;
};
/** What a value is read as: by its Content-Type (auto), or forced. */
export type ReadAs = "auto" | "text" | "json" | "bytes";
export type Value = string | Uint8Array | ArrayBuffer | Blob | ReadableStream | object | number | boolean | null;
export type VersionInfo = {
    /** Id of the version: use with `get(key, { version })` and `ifMatch`. */
    versionId: string;
    updatedAt: string | null;
    contentType: string | null;
    /** Unix seconds, when the value expires. */
    expiresAt: number | null;
};
export type Entry<T = unknown> = VersionInfo & {
    value: T;
};
export type PutOptions = {
    /** Save only if this version is still the newest (compare-and-swap). */
    ifMatch?: string;
    /** Save only if the key doesn't exist yet. */
    onlyIfNew?: boolean;
    /** Seconds until the value expires. */
    expiresIn?: number;
    /** When it expires: Unix seconds or a Date. */
    expiresAt?: number | Date;
    /** How many versions this key keeps (1 to your plan's ceiling), or "default". */
    maxVersions?: number | "default";
    /** Default: application/json for objects, numbers and booleans, text/plain for strings, else application/octet-stream. */
    contentType?: string;
};
export type ReadOptions = {
    /** An older version, by its id. */
    version?: string;
    as?: ReadAs;
    /**
     * How old the answer may be, in seconds (up to 3600). A repeat within that
     * time is answered from this app's memory, without a call, and other calls
     * cost the lower read price. 0: the newest, whatever the dashboard's cheaper
     * reads say. Without it, reads are as the dashboard says.
     */
    cache?: number;
};
export type KeyListing = {
    key: string;
    size: number;
    lastModified: string;
    versionId: string;
};
export type ListPage = {
    keys: KeyListing[];
    cursor: string | null;
};
export type Version = {
    versionId: string;
    lastModified: string;
    isDeleteMarker: boolean;
    size: number;
};
export type Usage = Record<string, unknown> & {
    plan: string;
    month: string;
    requests: {
        used: number;
        included?: number | "unlimited";
    };
    storage: {
        used: number;
        included: number;
    };
};
/** An answer the API refused, with its status and reason. */
export declare class KiwiError extends Error {
    readonly status: number;
    /** Seconds to wait, on 429. */
    readonly retryAfter: number | null;
    constructor(status: number, message: string, 
    /** Seconds to wait, on 429. */
    retryAfter?: number | null);
    /** 412: If-Match or onlyIfNew didn't hold. */
    get isConflict(): boolean;
    get isRateLimited(): boolean;
    get isReadOnly(): boolean;
}
export declare class KiwiKV {
    #private;
    readonly baseUrl: string;
    constructor(options: KiwiKVOptions);
    /** One API call; answers the Response as it came, errors included. */
    request(path: string, init?: RequestInit): Promise<Response>;
    /** Forgets what was kept of a key (or of all keys): the next read asks the API. This client's own writes do it. */
    forget(key?: string): void;
    /** The newest value (or an older `version`); null when the key doesn't exist. */
    get<T = unknown>(key: string, options?: ReadOptions): Promise<T | null>;
    /** The value with its version id, time and expiry; null when the key doesn't exist. */
    getEntry<T = unknown>(key: string, options?: ReadOptions): Promise<Entry<T> | null>;
    /** Whether the key exists, without downloading it. */
    has(key: string): Promise<boolean>;
    /** Saves a new version. Strings are text, bytes and blobs are binary, anything else is JSON. */
    put(key: string, value: Value, options?: PutOptions): Promise<VersionInfo>;
    /** Deletes the key. Its versions stay for 30 days and can be read or restored. */
    delete(key: string): Promise<void>;
    /** Adds `by` (default 1, may be negative) to a counter and answers the new total. */
    incr(key: string, by?: number, options?: Pick<PutOptions, "ifMatch" | "expiresIn" | "expiresAt">): Promise<number>;
    /** The key's versions, newest first, deletes included. */
    versions(key: string): Promise<Version[]>;
    /** Puts an older version back as the newest (works on a deleted key too). */
    restore(key: string, versionId: string): Promise<VersionInfo>;
    /** One page of live keys, sorted. Pass `cursor` from the last page for the next. */
    list(options?: {
        prefix?: string;
        limit?: number;
        cursor?: string;
    }): Promise<ListPage>;
    /** Every live key (with a prefix, if given), page after page. */
    keys(options?: {
        prefix?: string;
        pageSize?: number;
    }): AsyncGenerator<KeyListing>;
    /** Your plan and this month's usage against it. */
    usage(): Promise<Usage>;
    /**
     * For an AI agent or script without a key: asks for one with an approve
     * link. `onCode` gets the link to show your person; this resolves with a
     * client using the approved key, or throws if they deny or it expires.
     */
    static connect(options: {
        name?: string;
        baseUrl?: string;
        fetch?: FetchLike;
        onCode: (request: {
            code: string;
            url: string;
            expiresIn: number;
        }) => void | Promise<void>;
        signal?: AbortSignal;
    }): Promise<{
        client: KiwiKV;
        apiKey: string;
        keyId: string;
        namespace: string;
        readOnly: boolean;
    }>;
}
export default KiwiKV;
