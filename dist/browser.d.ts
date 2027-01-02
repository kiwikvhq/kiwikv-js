/**
 * kiwikv in a web page, with no server and no API key. Each visitor reaches
 * their own data, what the app made public, and spaces they share with others.
 *
 *   import { KiwiApp } from "kiwikv/browser";
 *   const app = new KiwiApp("app_…"); // from the dashboard, under Browser
 *   await app.start();                // a guest, or the visitor from last time
 *   await app.put("save", { level: 3 });
 *   await app.get("save");            // { level: 3 }
 *
 * The app id isn't a secret. The page's address has to be on the app's list.
 * No dependencies.
 */
/** The parts of the browser this uses, written out so it also compiles where the DOM's types aren't there. */
type Shelf = {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
};
type Popup = {
    closed: boolean;
    postMessage(message: unknown, origin: string): void;
};
type Heard = {
    data: unknown;
    origin: string;
    source: unknown;
};
type Win = {
    open(url: string, name: string, features: string): Popup | null;
    addEventListener(type: "message", hear: (e: Heard) => void): void;
    removeEventListener(type: "message", hear: (e: Heard) => void): void;
};
export type KiwiAppOptions = {
    /** Another address of the service, for tests. */
    url?: string;
    /** Where the visitor's notes are kept. Default localStorage; null: only as long as the page is open. */
    storage?: Shelf | null;
    /** Your own fetch, for tests. */
    fetch?: (input: string, init?: RequestInit) => Promise<Response>;
};
/** A refused call. `code` says why, for the page to act on. */
export declare class KiwiAppError extends Error {
    /**
     * sign-in     the visitor has to sign in (again)
     * changed     someone changed this since the page read it
     * slow-down   too many calls: wait `retryAfter` seconds
     * limit, full the app reached its limit, or has no room left
     * visitor-full, space-full  this visitor, or the shared space, has no room left
     * role        the visitor's role in the space doesn't allow it
     * no-space, invite          no such space, or the invite isn't good any more
     * blocked, closed           the sign-in window couldn't open, or was closed
     * and others for a call that isn't right: origin, off, bad-key, bad-call, too-large, …
     */
    readonly code: string;
    readonly status: number;
    readonly retryAfter: number | null;
    name: string;
    constructor(
    /**
     * sign-in     the visitor has to sign in (again)
     * changed     someone changed this since the page read it
     * slow-down   too many calls: wait `retryAfter` seconds
     * limit, full the app reached its limit, or has no room left
     * visitor-full, space-full  this visitor, or the shared space, has no room left
     * role        the visitor's role in the space doesn't allow it
     * no-space, invite          no such space, or the invite isn't good any more
     * blocked, closed           the sign-in window couldn't open, or was closed
     * and others for a call that isn't right: origin, off, bad-key, bad-call, too-large, …
     */
    code: string, message: string, status?: number, retryAfter?: number | null);
}
export type AppValue = string | Uint8Array | ArrayBuffer | object | number | boolean | null;
export type AppEntry<T = unknown> = {
    value: T;
    versionId: string;
    updatedAt: string | null;
    contentType: string;
};
export type AppKey = {
    key: string;
    size: number;
    lastModified: string;
    versionId: string;
};
export type AppPage = {
    keys: AppKey[];
    cursor: string | null;
};
export type AppPutOptions = {
    /** Save only if this version is still the newest. */
    ifMatch?: string;
    /** Save only if nothing is saved under the key yet. */
    onlyIfNew?: boolean;
    /** Default: application/json for objects, numbers and booleans, text/plain for text, else application/octet-stream. */
    contentType?: string;
};
export type SpacePutOptions = AppPutOptions & {
    /** Save even if another member changed it since this page read it. */
    overwrite?: boolean;
};
export type Who = {
    visitor: string;
    signedIn: boolean;
};
/** `guest`: when the account already had data here, what the visitor saved as a guest before, to read and merge. */
export type SignedIn = Who & {
    joined: boolean;
    guest: Reader | null;
};
/** `add`: reads, and saves only where nothing is saved yet; never changes or deletes, its own saves included. */
export type SpaceRole = "owner" | "edit" | "add" | "read";
export type SpaceInfo = {
    space: string;
    name: string;
    role: SpaceRole;
    members: number;
    keys: number;
    bytes: number;
    createdAt: string;
};
export type SpaceMember = {
    member: string;
    name: string;
    role: SpaceRole;
    joinedAt: string;
    you: boolean;
};
export type SpaceInvite = {
    invite: string;
    role: SpaceRole;
    expiresAt: string;
};
/** `by` is a member's id; null: not a member, but the app's own server. */
export type SpaceChange = {
    at: string;
    by: string | null;
    what: "put" | "incr" | "delete";
    key: string;
};
type Send = (body: Record<string, unknown>) => Promise<Response>;
/** Data that can be read: public data, or what a guest saved before signing in. */
export declare class Reader {
    /** @internal */ protected readonly send: Send;
    /** @internal */ protected readonly where: Record<string, unknown>;
    constructor(
    /** @internal */ send: Send, 
    /** @internal */ where?: Record<string, unknown>);
    /** The value with its version, or null when nothing is saved under the key. */
    getEntry<T = unknown>(key: string): Promise<AppEntry<T> | null>;
    /** The value, or null. JSON comes back as it was saved, text as text, anything else as bytes. */
    get<T = unknown>(key: string): Promise<T | null>;
    /** One page of keys that start with `prefix`. */
    list(o?: {
        prefix?: string;
        cursor?: string | null;
        limit?: number;
    }): Promise<AppPage>;
    /** Every key that starts with `prefix`. */
    keys(prefix?: string): AsyncGenerator<AppKey>;
}
/** Data that can be read and changed: the visitor's own. */
export declare class Data extends Reader {
    /** Saves a value. Fails with "changed" when `ifMatch` or `onlyIfNew` says it may not. */
    put(key: string, value: AppValue, o?: AppPutOptions): Promise<{
        versionId: string;
    }>;
    /** Deletes a key, and does nothing when there is none. Fails with "changed" when `ifMatch` isn't the newest version any more. */
    delete(key: string, o?: {
        ifMatch?: string;
    }): Promise<void>;
    /** Adds to a whole number in one step, so two at once are both counted. Starts at 0. `get` gives it back as text. */
    incr(key: string, by?: number): Promise<number>;
    /**
     * Reads a value, changes it and saves it, and starts again with the newer
     * one if someone saved in between. `change` gets null when there is nothing yet.
     */
    update<T extends AppValue>(key: string, change: (value: T | null) => T | Promise<T>): Promise<T>;
    /** @internal The page knows this version now: it made it. */
    protected saved(_key: string, _versionId: string): void;
}
/**
 * A shared space. A save goes through only if nobody changed the key since
 * this page read it: read first, or pass `overwrite`, or use `update` or
 * `incr`, which can't lose another member's change.
 */
export declare class Space extends Data {
    readonly id: string;
    /** The version of each key this page last read or saved; null: nothing was there. */
    private readonly seen;
    constructor(send: Send, id: string);
    private ask;
    getEntry<T = unknown>(key: string): Promise<AppEntry<T> | null>;
    put(key: string, value: AppValue, o?: SpacePutOptions): Promise<{
        versionId: string;
    }>;
    protected saved(key: string, versionId: string): void;
    delete(key: string, o?: {
        ifMatch?: string;
    }): Promise<void>;
    /** Its name, the visitor's role and the members; for the owner, the open invites too. */
    info(): Promise<{
        space: SpaceInfo;
        members: SpaceMember[];
        invites?: SpaceInvite[];
    }>;
    /**
     * An invite that works once, for 7 days. Send the link: `app.invited` on
     * that page reads the code from it. The code can't be shown again.
     * "add" is for records nobody may change later, such as sales: give each
     * its own key, and save it with `onlyIfNew`. Sent again after a lost answer,
     * it fails with "changed": it is there already.
     */
    invite(role?: Exclude<SpaceRole, "owner">): Promise<SpaceInvite & {
        code: string;
        link: string;
    }>;
    withdraw(invite: string): Promise<void>;
    /** "owner" hands the space over; the one who does is an editor then. */
    setRole(member: string, role: SpaceRole): Promise<void>;
    remove(member: string): Promise<void>;
    /** Who changed which key, newest first. */
    changes(o?: {
        before?: number | null;
        limit?: number;
    }): Promise<{
        changes: SpaceChange[];
        next: number | null;
    }>;
    /** Deletes the space with everything in it, for all its members. */
    destroy(): Promise<void>;
}
export declare class KiwiApp extends Data {
    readonly id: string;
    /** Data the app opened to every visitor: read only. */
    readonly public: Reader;
    private readonly url;
    private readonly login;
    private readonly name;
    private readonly storage;
    private readonly call;
    private held;
    /** Whether the visitor's note is on this device, for every tab of the page. */
    private kept;
    /** The visitor left in another tab: calls are refused until the page starts again. */
    private left;
    /** Someone signed out here: the next person to sign in is asked who they are. */
    private asksWho;
    private starting;
    /** @internal for tests */ win: Win;
    constructor(id: string, o?: KiwiAppOptions);
    /** Who the page is for; null before `start`, and once they signed out in any tab. */
    get who(): Who | null;
    /** The invite in this page's address, or null. Take it to `join`, once the visitor has signed in. */
    get invited(): string | null;
    /**
     * Starts as the visitor from last time, or as a new guest. Fails with
     * "sign-in" when they have to sign in (again): show a button that calls
     * `signIn`. Other calls start by themselves if the page hasn't. After a
     * sign-out in another tab they fail with "sign-in" too, until the page
     * starts again: what it still shows was the last visitor's.
     */
    start(): Promise<Who>;
    /**
     * Opens kiwikv's sign-in window. Call it straight from a click, or the
     * browser blocks the window. What a guest saved stays theirs. If the account
     * already had data in this app, `joined` is false and `guest` reads the rest.
     * `lang` is the window's language, such as "id"; left out, or one it doesn't
     * speak, it follows the browser's.
     */
    signIn(o?: {
        lang?: string;
    }): Promise<SignedIn>;
    /**
     * Forgets the visitor on this device, in every tab of the page. Their data
     * stays, and signing in brings it back; a guest's can't be reached again.
     * The next sign-in on this device asks who it is, also when it is the same person.
     */
    signOut(): void;
    /** The spaces the visitor is in. */
    spaces(): Promise<SpaceInfo[]>;
    /** A shared space by its id. */
    space(id: string): Space;
    /** Makes a shared space. `me` is the name its other members see. */
    createSpace(name: string, me: string): Promise<Space>;
    /** Joins the space an invite is for. */
    join(code: string, me: string): Promise<Space>;
    /** Takes the visitor out of a space. Its owner hands it over first (`setRole`), or deletes it (`destroy`). */
    leave(space: string): Promise<void>;
    private recall;
    /** The visitor this tab is for, or else the one kept on this device. */
    private known;
    private keep;
    /**
     * Goes by what is kept on this device, which another tab may have changed: a
     * newer pass of the same visitor is used here too. When the visitor signed
     * out there, or another one came, this tab lets go of its own.
     */
    private follow;
    /** Kept apart from the visitor's note, as it is about whoever comes next. */
    private askWho;
    private whoIsAsked;
    private post;
    /** A pass that still works: the one at hand, or a new one with the visitor's note. */
    private pass;
    /** Calls as the guest from before a sign-in. A page can be open for longer than their pass lasts; their note is still good. */
    private asGuest;
    private passed;
}
export {};
