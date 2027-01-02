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

/** The parts of the browser this uses, written out so it also compiles where the DOM's types aren't there. */
type Shelf = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
type Popup = { closed: boolean; postMessage(message: unknown, origin: string): void };
type Heard = { data: unknown; origin: string; source: unknown };
type Win = {
  open(url: string, name: string, features: string): Popup | null;
  addEventListener(type: "message", hear: (e: Heard) => void): void;
  removeEventListener(type: "message", hear: (e: Heard) => void): void;
};
const browser = globalThis as unknown as Win & {
  location?: { href: string; origin: string; pathname: string };
  localStorage?: Shelf;
  navigator?: { locks?: { request<T>(name: string, job: () => Promise<T>): Promise<T> } };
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
export class KiwiAppError extends Error {
  override name = "KiwiAppError";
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
    readonly code: string,
    message: string,
    readonly status = 0,
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

export type AppValue = string | Uint8Array | ArrayBuffer | object | number | boolean | null;
export type AppEntry<T = unknown> = { value: T; versionId: string; updatedAt: string | null; contentType: string };
export type AppKey = { key: string; size: number; lastModified: string; versionId: string };
export type AppPage = { keys: AppKey[]; cursor: string | null };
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
export type Who = { visitor: string; signedIn: boolean };
/** `guest`: when the account already had data here, what the visitor saved as a guest before, to read and merge. */
export type SignedIn = Who & { joined: boolean; guest: Reader | null };

/** `add`: reads, and saves only where nothing is saved yet; never changes or deletes, its own saves included. */
export type SpaceRole = "owner" | "edit" | "add" | "read";
export type SpaceInfo = { space: string; name: string; role: SpaceRole; members: number; keys: number; bytes: number; createdAt: string };
export type SpaceMember = { member: string; name: string; role: SpaceRole; joinedAt: string; you: boolean };
export type SpaceInvite = { invite: string; role: SpaceRole; expiresAt: string };
/** `by` is a member's id; null: not a member, but the app's own server. */
export type SpaceChange = { at: string; by: string | null; what: "put" | "incr" | "delete"; key: string };

type Send = (body: Record<string, unknown>) => Promise<Response>;
type Held = { pass: string; expiresAt: string; visitor: string; guest?: string; member?: string };

const enc = new TextEncoder();
function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function packed(value: AppValue, contentType?: string): { value: string; base64?: true; type: string } {
  if (typeof value === "string") return { value, type: contentType ?? "text/plain; charset=utf-8" };
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : value instanceof Uint8Array ? value : null;
  if (bytes) return { value: base64(bytes), base64: true, type: contentType ?? "application/octet-stream" };
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("this value can't be saved as JSON");
  return { value: json, type: contentType ?? "application/json" };
}
async function entry<T>(res: Response): Promise<AppEntry<T>> {
  const contentType = res.headers.get("Kiwi-Type") ?? "application/octet-stream";
  const value = /^application\/(?:[\w.-]+\+)?json\b/.test(contentType) ? await res.json() : contentType.startsWith("text/") ? await res.text() : new Uint8Array(await res.arrayBuffer());
  return { value: value as T, versionId: res.headers.get("X-Version-Id") ?? "", updatedAt: res.headers.get("X-Updated-At"), contentType };
}

/** Data that can be read: public data, or what a guest saved before signing in. */
export class Reader {
  constructor(
    /** @internal */ protected readonly send: Send,
    /** @internal */ protected readonly where: Record<string, unknown> = {},
  ) {}

  /** The value with its version, or null when nothing is saved under the key. */
  async getEntry<T = unknown>(key: string): Promise<AppEntry<T> | null> {
    try {
      return await entry<T>(await this.send({ ...this.where, do: "get", key }));
    } catch (err) {
      if (err instanceof KiwiAppError && err.code === "not-found") return null;
      throw err;
    }
  }
  /** The value, or null. JSON comes back as it was saved, text as text, anything else as bytes. */
  async get<T = unknown>(key: string): Promise<T | null> {
    return (await this.getEntry<T>(key))?.value ?? null;
  }
  /** One page of keys that start with `prefix`. */
  async list(o: { prefix?: string; cursor?: string | null; limit?: number } = {}): Promise<AppPage> {
    const page = (await (await this.send({ ...this.where, do: "list", ...o })).json()) as { keys: Array<{ key: string; size: number; updatedAt: string; version: string }>; cursor: string | null };
    return { keys: page.keys.map((k) => ({ key: k.key, size: k.size, lastModified: k.updatedAt, versionId: k.version })), cursor: page.cursor };
  }
  /** Every key that starts with `prefix`. */
  async *keys(prefix = ""): AsyncGenerator<AppKey> {
    let cursor: string | null = null;
    do {
      const page: AppPage = await this.list({ prefix, cursor, limit: 1000 });
      yield* page.keys;
      cursor = page.cursor;
    } while (cursor);
  }
}

/** Data that can be read and changed: the visitor's own. */
export class Data extends Reader {
  /** Saves a value. Fails with "changed" when `ifMatch` or `onlyIfNew` says it may not. */
  async put(key: string, value: AppValue, o: AppPutOptions = {}): Promise<{ versionId: string }> {
    const res = await this.send({ ...this.where, do: "put", key, ...packed(value, o.contentType), ...(o.ifMatch ? { ifVersion: o.ifMatch } : {}), ...(o.onlyIfNew ? { ifNew: true } : {}) });
    const versionId = ((await res.json()) as { version: string }).version;
    this.saved(key, versionId);
    return { versionId };
  }
  /** Deletes a key, and does nothing when there is none. Fails with "changed" when `ifMatch` isn't the newest version any more. */
  async delete(key: string, o: { ifMatch?: string } = {}): Promise<void> {
    await this.send({ ...this.where, do: "delete", key, ...(o.ifMatch ? { ifVersion: o.ifMatch } : {}) });
  }
  /** Adds to a whole number in one step, so two at once are both counted. Starts at 0. `get` gives it back as text. */
  async incr(key: string, by = 1): Promise<number> {
    const made = (await (await this.send({ ...this.where, do: "incr", key, by })).json()) as { value: number; version: string };
    this.saved(key, made.version);
    return made.value;
  }
  /**
   * Reads a value, changes it and saves it, and starts again with the newer
   * one if someone saved in between. `change` gets null when there is nothing yet.
   */
  async update<T extends AppValue>(key: string, change: (value: T | null) => T | Promise<T>): Promise<T> {
    for (let left = 5; ; left--) {
      const was = await this.getEntry<T>(key);
      const value = await change(was?.value ?? null);
      try {
        await Data.prototype.put.call(this, key, value, was ? { ifMatch: was.versionId } : { onlyIfNew: true });
        return value;
      } catch (err) {
        if (!(err instanceof KiwiAppError) || err.code !== "changed" || left <= 1) throw err;
      }
    }
  }
  /** @internal The page knows this version now: it made it. */
  protected saved(_key: string, _versionId: string): void {}
}

/**
 * A shared space. A save goes through only if nobody changed the key since
 * this page read it: read first, or pass `overwrite`, or use `update` or
 * `incr`, which can't lose another member's change.
 */
export class Space extends Data {
  /** The version of each key this page last read or saved; null: nothing was there. */
  private readonly seen = new Map<string, string | null>();
  constructor(
    send: Send,
    readonly id: string,
  ) {
    super(send, { space: id });
  }
  private async ask<T>(what: string, more: Record<string, unknown> = {}): Promise<T> {
    return (await (await this.send({ do: what, space: this.id, ...more })).json()) as T;
  }

  override async getEntry<T = unknown>(key: string): Promise<AppEntry<T> | null> {
    const e = await super.getEntry<T>(key);
    this.seen.set(key, e?.versionId ?? null);
    return e;
  }
  override async put(key: string, value: AppValue, o: SpacePutOptions = {}): Promise<{ versionId: string }> {
    const { overwrite, ...rest } = o;
    const seen = this.seen.get(key);
    return super.put(key, value, overwrite || rest.ifMatch || rest.onlyIfNew ? rest : { ...rest, ...(seen ? { ifMatch: seen } : { onlyIfNew: true }) });
  }
  protected override saved(key: string, versionId: string): void {
    this.seen.set(key, versionId);
  }
  override async delete(key: string, o: { ifMatch?: string } = {}): Promise<void> {
    await super.delete(key, o);
    this.seen.set(key, null);
  }

  /** Its name, the visitor's role and the members; for the owner, the open invites too. */
  info(): Promise<{ space: SpaceInfo; members: SpaceMember[]; invites?: SpaceInvite[] }> {
    return this.ask("space-info");
  }
  /**
   * An invite that works once, for 7 days. Send the link: `app.invited` on
   * that page reads the code from it. The code can't be shown again.
   * "add" is for records nobody may change later, such as sales: give each
   * its own key, and save it with `onlyIfNew`. Sent again after a lost answer,
   * it fails with "changed": it is there already.
   */
  async invite(role: Exclude<SpaceRole, "owner"> = "edit"): Promise<SpaceInvite & { code: string; link: string }> {
    const made = await this.ask<SpaceInvite & { code: string }>("space-invite", { role });
    const here = browser.location;
    return { ...made, link: here ? `${here.origin}${here.pathname}?${INVITE}=${made.code}` : "" };
  }
  async withdraw(invite: string): Promise<void> {
    await this.ask("space-uninvite", { invite });
  }
  /** "owner" hands the space over; the one who does is an editor then. */
  async setRole(member: string, role: SpaceRole): Promise<void> {
    await this.ask("space-member", { member, role });
  }
  async remove(member: string): Promise<void> {
    await this.ask("space-member", { member, role: null });
  }
  /** Who changed which key, newest first. */
  changes(o: { before?: number | null; limit?: number } = {}): Promise<{ changes: SpaceChange[]; next: number | null }> {
    return this.ask("space-changes", o);
  }
  /** Deletes the space with everything in it, for all its members. */
  async destroy(): Promise<void> {
    while ((await this.ask<{ more: boolean }>("space-delete")).more);
    this.seen.clear();
  }
}

const INVITE = "kiwi-invite";

export class KiwiApp extends Data {
  /** Data the app opened to every visitor: read only. */
  readonly public: Reader;
  private readonly url: string;
  private readonly login: string;
  private readonly name: string;
  private readonly storage: KiwiAppOptions["storage"];
  private readonly call: NonNullable<KiwiAppOptions["fetch"]>;
  private held: Held | null = null;
  /** Whether the visitor's note is on this device, for every tab of the page. */
  private kept = false;
  /** The visitor left in another tab: calls are refused until the page starts again. */
  private left = false;
  /** Someone signed out here: the next person to sign in is asked who they are. */
  private asksWho = false;
  private starting: Promise<Held> | null = null;
  /** @internal for tests */ win: Win = browser;

  constructor(
    readonly id: string,
    o: KiwiAppOptions = {},
  ) {
    super((body) => this.passed(body));
    if (!/^app_[a-z0-9]{20}$/.test(id)) throw new TypeError("KiwiApp takes the app id from the dashboard, which starts with app_");
    this.public = new Reader((body) => this.passed(body), { public: true });
    this.url = (o.url ?? API).replace(/\/+$/, "");
    this.login = this.url === API ? LOGIN : this.url;
    this.name = `kiwikv:${id}`;
    this.call = o.fetch ?? ((input, init) => fetch(input, init));
    this.storage = o.storage === undefined ? ownStorage() : o.storage;
    this.known();
  }

  /** Who the page is for; null before `start`, and once they signed out in any tab. */
  get who(): Who | null {
    this.follow();
    return this.held && { visitor: this.held.visitor, signedIn: !!this.held.member };
  }
  /** The invite in this page's address, or null. Take it to `join`, once the visitor has signed in. */
  get invited(): string | null {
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
  async start(): Promise<Who> {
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
  signIn(o: { lang?: string } = {}): Promise<SignedIn> {
    const w = this.win.open(`${this.login}/sign-in?app=${this.id}${o.lang ? `&lang=${encodeURIComponent(o.lang)}` : ""}${this.whoIsAsked() ? "&who=ask" : ""}`, "kiwikv-sign-in", "popup,width=460,height=680");
    if (!w) return Promise.reject(new KiwiAppError("blocked", "the browser blocked the sign-in window: call signIn straight from a click"));
    const before = this.known();
    const origin = new URL(this.login).origin;
    return new Promise((done, failed) => {
      const end = () => {
        clearInterval(watch);
        this.win.removeEventListener("message", hear);
      };
      const hear = (e: Heard) => {
        const d = e.data as { kiwikv?: string; app?: string; step?: string } & Held & { joined: boolean };
        // Only the window opened here, and only from kiwikv's address.
        if (e.source !== w || e.origin !== origin || d?.kiwikv !== "sign-in" || d.app !== this.id) return;
        if (d.step === "ready") w.postMessage({ kiwikv: "sign-in", app: this.id, step: "start", guest: before?.guest }, origin);
        if (d.step !== "done") return;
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
        if (shut < 3) return;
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
  signOut(): void {
    if (this.held?.member || this.recall()?.member) this.askWho(true);
    this.held = null;
    this.kept = false;
    this.left = false;
    try {
      this.storage?.removeItem(this.name);
    } catch {
      // Nothing was kept, then.
    }
  }

  /** The spaces the visitor is in. */
  async spaces(): Promise<SpaceInfo[]> {
    return ((await (await this.passed({ do: "spaces" })).json()) as { spaces: SpaceInfo[] }).spaces;
  }
  /** A shared space by its id. */
  space(id: string): Space {
    return new Space((body) => this.passed(body), id);
  }
  /** Makes a shared space. `me` is the name its other members see. */
  async createSpace(name: string, me: string): Promise<Space> {
    return this.space(((await (await this.passed({ do: "space-new", name, me })).json()) as { space: SpaceInfo }).space.space);
  }
  /** Joins the space an invite is for. */
  async join(code: string, me: string): Promise<Space> {
    return this.space(((await (await this.passed({ do: "space-join", code, me })).json()) as { space: SpaceInfo }).space.space);
  }
  /** Takes the visitor out of a space. Its owner hands it over first (`setRole`), or deletes it (`destroy`). */
  async leave(space: string): Promise<void> {
    await this.passed({ do: "space-member", space, member: (await this.pass()).visitor, role: null });
  }

  private recall(): Held | null {
    try {
      const h = JSON.parse(this.storage?.getItem(this.name) ?? "null") as Held | null;
      return h && typeof h.visitor === "string" && (h.guest || h.member) ? h : null;
    } catch {
      return null;
    }
  }
  /** The visitor this tab is for, or else the one kept on this device. */
  private known(): Held | null {
    this.follow();
    if (!this.held) {
      this.held = this.recall();
      this.kept = this.held !== null;
    }
    return this.held;
  }
  private keep(h: Held): Held {
    this.held = h;
    try {
      this.storage?.setItem(this.name, JSON.stringify(h));
      this.kept = this.recall()?.visitor === h.visitor;
    } catch {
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
  private follow(): void {
    if (!this.kept) return;
    const now = this.recall();
    if (now?.visitor === this.held?.visitor) {
      // A guest who signed in there is a member here too, never the other way round.
      if (now && (now.member || !this.held!.member)) this.held = now;
      return;
    }
    this.held = null;
    this.kept = false;
    this.left = true;
  }
  /** Kept apart from the visitor's note, as it is about whoever comes next. */
  private askWho(ask: boolean): void {
    this.asksWho = ask;
    try {
      if (ask) this.storage?.setItem(`${this.name}:who`, "ask");
      else this.storage?.removeItem(`${this.name}:who`);
    } catch {
      // Storage is off: it lasts as long as the page.
    }
  }
  private whoIsAsked(): boolean {
    try {
      return this.asksWho || this.storage?.getItem(`${this.name}:who`) === "ask";
    } catch {
      return this.asksWho;
    }
  }

  private async post(path: string, body: Record<string, unknown>): Promise<Response> {
    // A string body is sent as plain text, which a browser sends at once, without asking first.
    const res = await this.call(`${this.url}/app/${this.id}${path}`, { method: "POST", body: JSON.stringify(body), credentials: "omit", cache: "no-store" } as RequestInit);
    if (res.ok) return res;
    const why = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new KiwiAppError(why.error ?? "unavailable", why.message ?? "this didn't work; try again", res.status, Number(res.headers.get("Retry-After")) || null);
  }

  /** A pass that still works: the one at hand, or a new one with the visitor's note. */
  private pass(): Promise<Held> {
    this.follow();
    if (this.left) return Promise.reject(gone());
    if (this.held && lasts(this.held)) return Promise.resolve(this.held);
    this.starting ??= one(this.name, async () => {
      // Another tab may have started meanwhile, or signed out.
      this.follow();
      if (this.left) throw gone();
      const was = this.known();
      if (was && lasts(was)) return was;
      const { member, guest } = was ?? {};
      const h = (await (await this.post("/start", member ? { member } : guest ? { guest } : {})).json()) as Held;
      // Signed out while this was on its way, here or in another tab: it must not bring the visitor back.
      this.follow();
      if (this.held?.visitor !== was?.visitor) throw gone();
      return this.keep(h);
    }).finally(() => (this.starting = null));
    return this.starting;
  }
  /** Calls as the guest from before a sign-in. A page can be open for longer than their pass lasts; their note is still good. */
  private asGuest(was: Held): Send {
    let { pass } = was;
    return async (body) => {
      try {
        return await this.post("", { ...body, pass });
      } catch (err) {
        if (!(err instanceof KiwiAppError) || err.code !== "pass") throw err;
        ({ pass } = (await (await this.post("/start", { guest: was.guest })).json()) as Held);
        return this.post("", { ...body, pass });
      }
    };
  }
  private async passed(body: Record<string, unknown>): Promise<Response> {
    const { pass } = await this.pass();
    try {
      return await this.post("", { ...body, pass });
    } catch (err) {
      // Everyone was signed out, say: once more with a new pass. The old one is dropped, so `start` asks too.
      if (!(err instanceof KiwiAppError) || err.code !== "pass") throw err;
      this.follow();
      if (this.held?.pass === pass) this.keep({ ...this.held, pass: "" });
      const again = await this.pass();
      return this.post("", { ...body, pass: again.pass });
    }
  }
}

/** Whether a pass is good for a while yet. */
const lasts = (h: Held) => !!h.pass && Date.parse(h.expiresAt) - Date.now() > 60_000;
const gone = () => new KiwiAppError("sign-in", "the visitor of this page signed out or changed meanwhile: start again");

/** One tab at a time, so two opened together don't make two guests. */
function one<T>(name: string, job: () => Promise<T>): Promise<T> {
  const locks = browser.navigator?.locks;
  return locks ? locks.request(name, job) : job();
}
function ownStorage(): Shelf | null {
  try {
    return browser.localStorage ?? null;
  } catch {
    return null;
  }
}
