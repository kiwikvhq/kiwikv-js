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
const API = "https://api.kiwikv.my.id";
/** Where visitors sign in on the live service. Pages keep this address in their own code, so it can't move later. */
const LOGIN = "https://login.kiwikv.com";
const browser = globalThis;
/** A refused call. `code` says why, for the page to act on. */
export class KiwiAppError extends Error {
    code;
    status;
    retryAfter;
    name = "KiwiAppError";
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
    code, message, status = 0, retryAfter = null) {
        super(message);
        this.code = code;
        this.status = status;
        this.retryAfter = retryAfter;
    }
}
const enc = new TextEncoder();
function base64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
function packed(value, contentType) {
    if (typeof value === "string")
        return { value, type: contentType ?? "text/plain; charset=utf-8" };
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : value instanceof Uint8Array ? value : null;
    if (bytes)
        return { value: base64(bytes), base64: true, type: contentType ?? "application/octet-stream" };
    const json = JSON.stringify(value);
    if (json === undefined)
        throw new TypeError("this value can't be saved as JSON");
    return { value: json, type: contentType ?? "application/json" };
}
async function entry(res) {
    const contentType = res.headers.get("Kiwi-Type") ?? "application/octet-stream";
    const value = /^application\/(?:[\w.-]+\+)?json\b/.test(contentType) ? await res.json() : contentType.startsWith("text/") ? await res.text() : new Uint8Array(await res.arrayBuffer());
    return { value: value, versionId: res.headers.get("X-Version-Id") ?? "", updatedAt: res.headers.get("X-Updated-At"), contentType };
}
/** Data that can be read: public data, or what a guest saved before signing in. */
export class Reader {
    send;
    where;
    constructor(
    /** @internal */ send, 
    /** @internal */ where = {}) {
        this.send = send;
        this.where = where;
    }
    /** The value with its version, or null when nothing is saved under the key. */
    async getEntry(key) {
        try {
            return await entry(await this.send({ ...this.where, do: "get", key }));
        }
        catch (err) {
            if (err instanceof KiwiAppError && err.code === "not-found")
                return null;
            throw err;
        }
    }
    /** The value, or null. JSON comes back as it was saved, text as text, anything else as bytes. */
    async get(key) {
        return (await this.getEntry(key))?.value ?? null;
    }
    /** One page of keys that start with `prefix`. */
    async list(o = {}) {
        const page = (await (await this.send({ ...this.where, do: "list", ...o })).json());
        return { keys: page.keys.map((k) => ({ key: k.key, size: k.size, lastModified: k.updatedAt, versionId: k.version })), cursor: page.cursor };
    }
    /** Every key that starts with `prefix`. */
    async *keys(prefix = "") {
        let cursor = null;
        do {
            const page = await this.list({ prefix, cursor, limit: 1000 });
            yield* page.keys;
            cursor = page.cursor;
        } while (cursor);
    }
}
/** Data that can be read and changed: the visitor's own. */
export class Data extends Reader {
    /** Saves a value. Fails with "changed" when `ifMatch` or `onlyIfNew` says it may not. */
    async put(key, value, o = {}) {
        const res = await this.send({ ...this.where, do: "put", key, ...packed(value, o.contentType), ...(o.ifMatch ? { ifVersion: o.ifMatch } : {}), ...(o.onlyIfNew ? { ifNew: true } : {}) });
        const versionId = (await res.json()).version;
        this.saved(key, versionId);
        return { versionId };
    }
    /** Deletes a key, and does nothing when there is none. Fails with "changed" when `ifMatch` isn't the newest version any more. */
    async delete(key, o = {}) {
        await this.send({ ...this.where, do: "delete", key, ...(o.ifMatch ? { ifVersion: o.ifMatch } : {}) });
    }
    /** Adds to a whole number in one step, so two at once are both counted. Starts at 0. `get` gives it back as text. */
    async incr(key, by = 1) {
        const made = (await (await this.send({ ...this.where, do: "incr", key, by })).json());
        this.saved(key, made.version);
        return made.value;
    }
    /**
     * Reads a value, changes it and saves it, and starts again with the newer
     * one if someone saved in between. `change` gets null when there is nothing yet.
     */
    async update(key, change) {
        for (let left = 5;; left--) {
            const was = await this.getEntry(key);
            const value = await change(was?.value ?? null);
            try {
                await Data.prototype.put.call(this, key, value, was ? { ifMatch: was.versionId } : { onlyIfNew: true });
                return value;
            }
            catch (err) {
                if (!(err instanceof KiwiAppError) || err.code !== "changed" || left <= 1)
                    throw err;
            }
        }
    }
    /** @internal The page knows this version now: it made it. */
    saved(_key, _versionId) { }
}
/**
 * A shared space. A save goes through only if nobody changed the key since
 * this page read it: read first, or pass `overwrite`, or use `update` or
 * `incr`, which can't lose another member's change.
 */
export class Space extends Data {
    id;
    /** The version of each key this page last read or saved; null: nothing was there. */
    seen = new Map();
    constructor(send, id) {
        super(send, { space: id });
        this.id = id;
    }
    async ask(what, more = {}) {
        return (await (await this.send({ do: what, space: this.id, ...more })).json());
    }
    async getEntry(key) {
        const e = await super.getEntry(key);
        this.seen.set(key, e?.versionId ?? null);
        return e;
    }
    async put(key, value, o = {}) {
        const { overwrite, ...rest } = o;
        const seen = this.seen.get(key);
        return super.put(key, value, overwrite || rest.ifMatch || rest.onlyIfNew ? rest : { ...rest, ...(seen ? { ifMatch: seen } : { onlyIfNew: true }) });
    }
    saved(key, versionId) {
        this.seen.set(key, versionId);
    }
    async delete(key, o = {}) {
        await super.delete(key, o);
        this.seen.set(key, null);
    }
    /** Its name, the visitor's role and the members; for the owner, the open invites too. */
    info() {
        return this.ask("space-info");
    }
    /**
     * An invite that works once, for 7 days. Send the link: `app.invited` on
     * that page reads the code from it. The code can't be shown again.
     * "add" is for records nobody may change later, such as sales: give each
     * its own key, and save it with `onlyIfNew`. Sent again after a lost answer,
     * it fails with "changed": it is there already.
     */
    async invite(role = "edit") {
        const made = await this.ask("space-invite", { role });
        const here = browser.location;
        return { ...made, link: here ? `${here.origin}${here.pathname}?${INVITE}=${made.code}` : "" };
    }
    async withdraw(invite) {
        await this.ask("space-uninvite", { invite });
    }
    /** "owner" hands the space over; the one who does is an editor then. */
    async setRole(member, role) {
        await this.ask("space-member", { member, role });
    }
    async remove(member) {
        await this.ask("space-member", { member, role: null });
    }
    /** Who changed which key, newest first. */
    changes(o = {}) {
        return this.ask("space-changes", o);
    }
    /** Deletes the space with everything in it, for all its members. */
    async destroy() {
        while ((await this.ask("space-delete")).more)
            ;
        this.seen.clear();
    }
}
const INVITE = "kiwi-invite";
export class KiwiApp extends Data {
    id;
    /** Data the app opened to every visitor: read only. */
    public;
    url;
    login;
    name;
    storage;
    call;
    held = null;
    /** Whether the visitor's note is on this device, for every tab of the page. */
    kept = false;
    /** The visitor left in another tab: calls are refused until the page starts again. */
    left = false;
    /** Someone signed out here: the next person to sign in is asked who they are. */
    asksWho = false;
    starting = null;
    /** @internal for tests */ win = browser;
    constructor(id, o = {}) {
        super((body) => this.passed(body));
        this.id = id;
        if (!/^app_[a-z0-9]{20}$/.test(id))
            throw new TypeError("KiwiApp takes the app id from the dashboard, which starts with app_");
        this.public = new Reader((body) => this.passed(body), { public: true });
        this.url = (o.url ?? API).replace(/\/+$/, "");
        this.login = this.url === API ? LOGIN : this.url;
        this.name = `kiwikv:${id}`;
        this.call = o.fetch ?? ((input, init) => fetch(input, init));
        this.storage = o.storage === undefined ? ownStorage() : o.storage;
        this.known();
    }
    /** Who the page is for; null before `start`, and once they signed out in any tab. */
    get who() {
        this.follow();
        return this.held && { visitor: this.held.visitor, signedIn: !!this.held.member };
    }
    /** The invite in this page's address, or null. Take it to `join`, once the visitor has signed in. */
    get invited() {
        const here = browser.location;
        return here ? new URL(here.href).searchParams.get(INVITE) : null;
    }
    /**
     * Starts as the visitor from last time, or as a new guest. Fails with
     * "sign-in" when they have to sign in (again): show a button that calls
     * `signIn`. Other calls start by themselves if the page hasn't. After a
     * sign-out in another tab they fail with "sign-in" too, until the page
     * starts again: what it still shows was the last visitor's.
     */
    async start() {
        this.follow();
        this.left = false;
        const { visitor, member } = await this.pass();
        return { visitor, signedIn: !!member };
    }
    /**
     * Opens kiwikv's sign-in window. Call it straight from a click, or the
     * browser blocks the window. What a guest saved stays theirs. If the account
     * already had data in this app, `joined` is false and `guest` reads the rest.
     * `lang` is the window's language, such as "id"; left out, or one it doesn't
     * speak, it follows the browser's.
     */
    signIn(o = {}) {
        const w = this.win.open(`${this.login}/sign-in?app=${this.id}${o.lang ? `&lang=${encodeURIComponent(o.lang)}` : ""}${this.whoIsAsked() ? "&who=ask" : ""}`, "kiwikv-sign-in", "popup,width=460,height=680");
        if (!w)
            return Promise.reject(new KiwiAppError("blocked", "the browser blocked the sign-in window: call signIn straight from a click"));
        const before = this.known();
        const origin = new URL(this.login).origin;
        return new Promise((done, failed) => {
            const end = () => {
                clearInterval(watch);
                this.win.removeEventListener("message", hear);
            };
            const hear = (e) => {
                const d = e.data;
                // Only the window opened here, and only from kiwikv's address.
                if (e.source !== w || e.origin !== origin || d?.kiwikv !== "sign-in" || d.app !== this.id)
                    return;
                if (d.step === "ready")
                    w.postMessage({ kiwikv: "sign-in", app: this.id, step: "start", guest: before?.guest }, origin);
                if (d.step !== "done")
                    return;
                end();
                this.left = false;
                this.askWho(false);
                this.keep({ pass: d.pass, expiresAt: d.expiresAt, visitor: d.visitor, member: d.member });
                const left = before?.guest && !d.joined ? new Reader(this.asGuest(before)) : null;
                done({ visitor: d.visitor, signedIn: true, joined: d.joined, guest: left });
            };
            // The window's way through Google can hide it for a moment: closed twice in a row means closed.
            let shut = 0;
            const watch = setInterval(() => {
                shut = w.closed ? shut + 1 : 0;
                if (shut < 3)
                    return;
                end();
                failed(new KiwiAppError("closed", "the sign-in window was closed"));
            }, 500);
            this.win.addEventListener("message", hear);
        });
    }
    /**
     * Forgets the visitor on this device, in every tab of the page. Their data
     * stays, and signing in brings it back; a guest's can't be reached again.
     * The next sign-in on this device asks who it is, also when it is the same person.
     */
    signOut() {
        if (this.held?.member || this.recall()?.member)
            this.askWho(true);
        this.held = null;
        this.kept = false;
        this.left = false;
        try {
            this.storage?.removeItem(this.name);
        }
        catch {
            // Nothing was kept, then.
        }
    }
    /** The spaces the visitor is in. */
    async spaces() {
        return (await (await this.passed({ do: "spaces" })).json()).spaces;
    }
    /** A shared space by its id. */
    space(id) {
        return new Space((body) => this.passed(body), id);
    }
    /** Makes a shared space. `me` is the name its other members see. */
    async createSpace(name, me) {
        return this.space((await (await this.passed({ do: "space-new", name, me })).json()).space.space);
    }
    /** Joins the space an invite is for. */
    async join(code, me) {
        return this.space((await (await this.passed({ do: "space-join", code, me })).json()).space.space);
    }
    /** Takes the visitor out of a space. Its owner hands it over first (`setRole`), or deletes it (`destroy`). */
    async leave(space) {
        await this.passed({ do: "space-member", space, member: (await this.pass()).visitor, role: null });
    }
    recall() {
        try {
            const h = JSON.parse(this.storage?.getItem(this.name) ?? "null");
            return h && typeof h.visitor === "string" && (h.guest || h.member) ? h : null;
        }
        catch {
            return null;
        }
    }
    /** The visitor this tab is for, or else the one kept on this device. */
    known() {
        this.follow();
        if (!this.held) {
            this.held = this.recall();
            this.kept = this.held !== null;
        }
        return this.held;
    }
    keep(h) {
        this.held = h;
        try {
            this.storage?.setItem(this.name, JSON.stringify(h));
            this.kept = this.recall()?.visitor === h.visitor;
        }
        catch {
            // Storage is off or full: the visitor lasts as long as the page.
            this.kept = false;
        }
        return h;
    }
    /**
     * Goes by what is kept on this device, which another tab may have changed: a
     * newer pass of the same visitor is used here too. When the visitor signed
     * out there, or another one came, this tab lets go of its own.
     */
    follow() {
        if (!this.kept)
            return;
        const now = this.recall();
        if (now?.visitor === this.held?.visitor) {
            // A guest who signed in there is a member here too, never the other way round.
            if (now && (now.member || !this.held.member))
                this.held = now;
            return;
        }
        this.held = null;
        this.kept = false;
        this.left = true;
    }
    /** Kept apart from the visitor's note, as it is about whoever comes next. */
    askWho(ask) {
        this.asksWho = ask;
        try {
            if (ask)
                this.storage?.setItem(`${this.name}:who`, "ask");
            else
                this.storage?.removeItem(`${this.name}:who`);
        }
        catch {
            // Storage is off: it lasts as long as the page.
        }
    }
    whoIsAsked() {
        try {
            return this.asksWho || this.storage?.getItem(`${this.name}:who`) === "ask";
        }
        catch {
            return this.asksWho;
        }
    }
    async post(path, body) {
        // A string body is sent as plain text, which a browser sends at once, without asking first.
        const res = await this.call(`${this.url}/app/${this.id}${path}`, { method: "POST", body: JSON.stringify(body), credentials: "omit", cache: "no-store" });
        if (res.ok)
            return res;
        const why = (await res.json().catch(() => ({})));
        throw new KiwiAppError(why.error ?? "unavailable", why.message ?? "this didn't work; try again", res.status, Number(res.headers.get("Retry-After")) || null);
    }
    /** A pass that still works: the one at hand, or a new one with the visitor's note. */
    pass() {
        this.follow();
        if (this.left)
            return Promise.reject(gone());
        if (this.held && lasts(this.held))
            return Promise.resolve(this.held);
        this.starting ??= one(this.name, async () => {
            // Another tab may have started meanwhile, or signed out.
            this.follow();
            if (this.left)
                throw gone();
            const was = this.known();
            if (was && lasts(was))
                return was;
            const { member, guest } = was ?? {};
            const h = (await (await this.post("/start", member ? { member } : guest ? { guest } : {})).json());
            // Signed out while this was on its way, here or in another tab: it must not bring the visitor back.
            this.follow();
            if (this.held?.visitor !== was?.visitor)
                throw gone();
            return this.keep(h);
        }).finally(() => (this.starting = null));
        return this.starting;
    }
    /** Calls as the guest from before a sign-in. A page can be open for longer than their pass lasts; their note is still good. */
    asGuest(was) {
        let { pass } = was;
        return async (body) => {
            try {
                return await this.post("", { ...body, pass });
            }
            catch (err) {
                if (!(err instanceof KiwiAppError) || err.code !== "pass")
                    throw err;
                ({ pass } = (await (await this.post("/start", { guest: was.guest })).json()));
                return this.post("", { ...body, pass });
            }
        };
    }
    async passed(body) {
        const { pass } = await this.pass();
        try {
            return await this.post("", { ...body, pass });
        }
        catch (err) {
            // Everyone was signed out, say: once more with a new pass. The old one is dropped, so `start` asks too.
            if (!(err instanceof KiwiAppError) || err.code !== "pass")
                throw err;
            this.follow();
            if (this.held?.pass === pass)
                this.keep({ ...this.held, pass: "" });
            const again = await this.pass();
            return this.post("", { ...body, pass: again.pass });
        }
    }
}
/** Whether a pass is good for a while yet. */
const lasts = (h) => !!h.pass && Date.parse(h.expiresAt) - Date.now() > 60_000;
const gone = () => new KiwiAppError("sign-in", "the visitor of this page signed out or changed meanwhile: start again");
/** One tab at a time, so two opened together don't make two guests. */
function one(name, job) {
    const locks = browser.navigator?.locks;
    return locks ? locks.request(name, job) : job();
}
function ownStorage() {
    try {
        return browser.localStorage ?? null;
    }
    catch {
        return null;
    }
}
