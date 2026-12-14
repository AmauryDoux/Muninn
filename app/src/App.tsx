import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, flushQueue, queuedCount, setAuthHandlers, type Item, type Person, type Tip } from "./api";
import { Login, Reauth, Setup, errText, registerPasskey } from "./auth";
import { DayCard, MonthView, type DaySummary } from "./calendar";
import { CaptureBox } from "./capture";
import { setBadge } from "./badge";
import { setTz } from "./fmt";
import { Icon } from "./icons";
import { DoneList, ItemDetail, OpenList } from "./items";
import { Know } from "./know";
import { CategoryScreen, Digest, LifeHome, ThingDetail, ThingsScreen } from "./life";
import { Settings } from "./settings";
import { Tips } from "./tips";
import { UndoToast } from "./undo";
import { ReviewScreen } from "./review";
import { PlanCard, PlanScreen } from "./plan";
import { TzBanner, checkTz } from "./tzbanner";
import { PushBanner } from "./pushbanner";
import { InboxScreen } from "./inbox";
import { SearchScreen } from "./search";
import { ListScreen, ListsScreen } from "./lists";
import { PersonScreen } from "./person";
import { Welcome } from "./welcome";
import { routeFor, unreadLabel } from "./inboxroute";
import { scroller, scrollToTop } from "./shell";
import { Join, MemberApp, joinToken } from "./household";

interface Status {
  setup_done: boolean;
  signed_in: boolean;
  has_passkey: boolean;
  needs_username: boolean;
  /** "member" for someone in the household who isn't the owner: they see only shared lists. */
  role?: "owner" | "member" | null;
  member?: { name: string } | null;
}
type Tab = "home" | "upcoming" | "life" | "know" | "settings";

const TABS: [Tab, string, string][] = [
  ["home", "Today", "today"],
  ["upcoming", "Calendar", "calendar"],
  ["life", "Life", "life"],
  ["know", "Memory", "known"],
  ["settings", "Settings", "settings"],
];

function useHash(): string {
  const [h, setH] = useState(location.hash);
  useEffect(() => {
    const on = () => setH(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return h;
}

export function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [err, setErr] = useState("");
  const [reauth, setReauth] = useState<((ok: boolean) => void) | null>(null);
  const hash = useHash();
  const refreshStatus = useCallback(() => {
    api<Status>("/api/auth/status")
      .then(setStatus)
      .catch((e) => setErr(errText(e)));
  }, []);
  useEffect(refreshStatus, [refreshStatus]);

  useEffect(() => {
    setAuthHandlers(
      () => new Promise<boolean>((resolve) => setReauth(() => resolve)),
      () => setStatus((s) => (s ? { ...s, signed_in: false } : s)),
    );
  }, []);

  if (!status) return <p className="muted center">{err || ""}</p>;
  if (!status.setup_done) return <Setup onDone={refreshStatus} />;
  const invite = joinToken(hash);
  if (!status.signed_in && invite) return <Join token={invite} onDone={refreshStatus} />;
  if (!status.signed_in) return <Login hasPasskey={status.has_passkey} needsUsername={status.needs_username} onDone={refreshStatus} />;
  const member = status.role === "member";
  return (
    <>
      {member ? (
        <MemberApp name={status.member?.name ?? ""} hash={hash} onSignedOut={refreshStatus} />
      ) : (
        <Main hasPasskey={status.has_passkey} onSignedOut={refreshStatus} onPasskeyAdded={refreshStatus} />
      )}
      {reauth && (
        <Reauth
          hasPasskey={status.has_passkey && !member}
          onClose={(ok) => {
            reauth(ok);
            setReauth(null);
          }}
        />
      )}
    </>
  );
}

interface Brief {
  summary: string;
  day: DaySummary | null;
  date: string;
  today: Item[];
  overdue: Item[];
  tips: Tip[];
  /** A new day plan is being made from the latest changes; it lands within a few minutes. */
  updating?: boolean;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Late night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function Main({ hasPasskey, onSignedOut, onPasskeyAdded }: { hasPasskey: boolean; onSignedOut: () => void; onPasskeyAdded: () => void }) {
  const initial = new URLSearchParams(location.search).get("view");
  const [tab, setTab] = useState<Tab>(initial === "upcoming" ? "upcoming" : initial === "life" ? "life" : initial === "settings" ? "settings" : "home");
  const [items, setItems] = useState<Item[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [brief, setBrief] = useState<Brief | null>(null);
  // Bumped whenever the brief reloads, so "Your day" follows what was just captured, done or snoozed.
  const [planTick, setPlanTick] = useState(0);
  const [queued, setQueued] = useState(queuedCount());
  const [tzOffer, setTzOffer] = useState<{ zone: string; saved: string } | null>(null);
  // undefined until settings load: the push banner waits for the server's key.
  const [vapid, setVapid] = useState<string | null | undefined>(undefined);
  const hash = useHash();
  const loaded = useRef(false);

  const loadItems = useCallback(() => api<{ items: Item[] }>("/api/items?view=open").then((r) => setItems(r.items)), []);
  const loadPeople = useCallback(() => api<{ people: Person[] }>("/api/people").then((r) => setPeople(r.people)), []);
  const loadBrief = useCallback(
    () =>
      api<Brief>("/api/brief")
        .then((b) => {
          setBrief(b);
          setPlanTick((n) => n + 1);
        })
        .catch(() => {}),
    [],
  );
  // Unread notifications: the bell's count and the Home Screen badge are the same number.
  const [unread, setUnread] = useState(0);
  const loadUnread = useCallback(
    () =>
      api<{ unread: number }>("/api/inbox")
        .then((r) => {
          setUnread(r.unread);
          setBadge(r.unread);
        })
        .catch(() => {}),
    [],
  );
  const clearUnread = useCallback(() => setUnread(0), []);

  // Anything changed anywhere (an item, a person, a fact, a tip, the chat): refresh what Today shows right away.
  // While the app is open, refresh every few minutes too: the plan moves with the clock and the cron updates tips.
  useEffect(() => {
    const on = () => {
      void loadItems();
      void loadBrief();
      void loadUnread();
    };
    window.addEventListener("muninn:changed", on);
    const tick = setInterval(() => document.visibilityState === "visible" && on(), 5 * 60_000);
    return () => {
      window.removeEventListener("muninn:changed", on);
      clearInterval(tick);
    };
  }, [loadItems, loadBrief, loadUnread]);

  // After a change, the planner rewrites the day's suggestions on the server within a few minutes. While it does,
  // check back every minute (only while the app is on screen, for at most 25 minutes) so they appear without a tap.
  const updatingSince = useRef<number | null>(null);
  useEffect(() => {
    if (!brief?.updating) {
      updatingSince.current = null;
      return;
    }
    updatingSince.current ??= Date.now();
    if (Date.now() - updatingSince.current > 25 * 60_000) return;
    const t = setTimeout(() => document.visibilityState === "visible" && void loadBrief(), 60_000);
    return () => clearTimeout(t);
  }, [brief, loadBrief]);

  // A typed name in a form may have created a person: reload the list everywhere.
  useEffect(() => {
    const on = () => void loadPeople();
    window.addEventListener("muninn:people", on);
    return () => window.removeEventListener("muninn:people", on);
  }, [loadPeople]);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    api<{ settings: Record<string, string | null>; vapid_public_key: string | null }>("/api/settings").then(async (r) => {
      setTz(r.settings.tz);
      setVapid(r.vapid_public_key);
      const zone = await checkTz(r.settings);
      if (zone && r.settings.tz) setTzOffer({ zone, saved: r.settings.tz });
    });
    loadItems();
    loadPeople();
    loadBrief();
    loadUnread();
    if (initial === "digest") location.hash = "#/digest";
    if (initial === "review") location.hash = "#/review";
    const flush = () =>
      flushQueue().then((n) => {
        setQueued(queuedCount());
        if (n) loadItems();
      });
    flush();
    addEventListener("online", flush);
    // Coming back to the app (it stays alive in the iOS app switcher): refresh.
    const vis = () => document.visibilityState === "visible" && (loadItems(), loadBrief(), loadUnread());
    document.addEventListener("visibilitychange", vis);
    return () => {
      removeEventListener("online", flush);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [loadItems, loadPeople, loadBrief, loadUnread, initial]);

  const route = hash.match(/^#\/(item|life|thing|list|person)\/([0-9A-Za-z_]{2,40})$/);
  const planRoute = hash.match(/^#\/plan\/(today|\d{4}-\d{2}-\d{2})$/);
  const sub = planRoute ? { kind: "plan", id: planRoute[1] } : route ? { kind: route[1], id: route[2] } : hash === "#/things" ? { kind: "things", id: "" } : hash === "#/digest" ? { kind: "digest", id: "" } : hash === "#/review" ? { kind: "review", id: "" } : hash === "#/inbox" ? { kind: "inbox", id: "" } : hash === "#/search" ? { kind: "search", id: "" } : hash === "#/lists" ? { kind: "lists", id: "" } : null;
  const back = () => {
    if (history.length > 1) history.back();
    else location.hash = "";
    loadItems();
    loadBrief();
  };

  // Like a native navigation stack: a screen you open starts at the top, and going back lands where you were.
  const screen = sub ? `${sub.kind}:${sub.id}` : tab;
  const scrollPos = useRef(new Map<string, number>());
  const current = useRef(screen);
  useEffect(() => {
    const el = scroller();
    if (!el) return;
    const on = () => scrollPos.current.set(current.current, el.scrollTop);
    el.addEventListener("scroll", on, { passive: true });
    return () => el.removeEventListener("scroll", on);
  }, []);
  const isSub = !!sub;
  useLayoutEffect(() => {
    if (current.current === screen) return;
    current.current = screen;
    const el = scroller();
    if (el) el.scrollTop = isSub ? 0 : (scrollPos.current.get(screen) ?? 0);
  }, [screen, isSub]);

  const counts = { overdue: brief?.overdue.length ?? 0, today: brief?.today.length ?? 0 };
  const titles: Record<Tab, string> = { home: greeting(), upcoming: "Calendar", life: "Life", know: "Memory", settings: "Settings" };
  const showComposer = !sub && (tab === "home" || tab === "upcoming" || tab === "life");
  const now = new Date();

  return (
    <div className="app">
      <header className="topbar">
        <div className="row1">
          <img className="logo" src="/icons/raven.svg" alt="" width={30} height={30} />
          <span className="brand">Muninn</span>
          <span className="spacer" />
          {queued > 0 && <span className="badge">{queued} waiting</span>}
          <button className="iconbtn" aria-label="Search" onClick={() => (location.hash = "#/search")}>
            <Icon name="search" />
          </button>
          <button className="iconbtn bell" aria-label={unread ? `What's new, ${unread} unread` : "What's new"} onClick={() => (location.hash = "#/inbox")}>
            <Icon name="bell" />
            {unread > 0 && <span className="count">{unreadLabel(unread)}</span>}
          </button>
        </div>
      </header>

      {/* Only this area scrolls, like an iOS app: the bar above and the tab bar below never move. The large title
          scrolls with the content, like iOS. */}
      <div className="scroller">
        {!sub && (
          <div className="titlebar">
            <h1 className="largetitle">{titles[tab]}</h1>
            {tab === "home" && !brief?.day && <p className="subtitle">{now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>}
          </div>
        )}
        <main className={showComposer ? "" : "no-composer"}>
          {sub?.kind === "item" ? (
            <ItemDetail id={sub.id} people={people} onBack={back} />
          ) : sub?.kind === "life" ? (
            <CategoryScreen subtype={sub.id} people={people} onBack={back} />
          ) : sub?.kind === "thing" ? (
            <ThingDetail id={sub.id} onBack={back} />
          ) : sub?.kind === "things" ? (
            <ThingsScreen onBack={back} />
          ) : sub?.kind === "digest" ? (
            <Digest onBack={back} />
          ) : sub?.kind === "inbox" ? (
            <InboxScreen
              onBack={back}
              onSeen={clearUnread}
              onOpen={(url) => {
                if (/[?&]view=chat\b/.test(url)) {
                  setTab("home");
                  history.replaceState(null, "", location.pathname + location.search);
                  dispatchEvent(new HashChangeEvent("hashchange"));
                  setTimeout(() => dispatchEvent(new Event("muninn:chat")), 0);
                  return;
                }
                const r = routeFor(url);
                setTab(r.tab);
                // Replace the list in history so Back from the item returns to where you were before it.
                history.replaceState(null, "", location.pathname + location.search + r.hash);
                dispatchEvent(new HashChangeEvent("hashchange"));
              }}
            />
          ) : sub?.kind === "lists" ? (
            <ListsScreen onBack={back} />
          ) : sub?.kind === "list" ? (
            <ListScreen key={sub.id} id={sub.id} onBack={back} />
          ) : sub?.kind === "search" ? (
            <SearchScreen onBack={back} onPerson={(id) => (location.hash = `#/person/${id}`)} />
          ) : sub?.kind === "person" ? (
            <PersonScreen key={sub.id} id={sub.id} onBack={back} />
          ) : sub?.kind === "plan" ? (
            <PlanScreen key={sub.id} date={sub.id} onBack={back} />
          ) : sub?.kind === "review" ? (
            <ReviewScreen onBack={back} />
          ) : (
            <>
              {tab === "home" && (
                <>
                  {/* One notice at a time, most urgent first, so Today starts with your day rather than a stack of banners. */}
                  {tzOffer ? (
                    <TzBanner
                      zone={tzOffer.zone}
                      saved={tzOffer.saved}
                      onDone={() => {
                        setTzOffer(null);
                        loadItems();
                        loadBrief();
                      }}
                    />
                  ) : !hasPasskey ? (
                    <PasskeyNudge onAdded={onPasskeyAdded} />
                  ) : (
                    vapid !== undefined && <PushBanner vapid={vapid} />
                  )}
                  <Welcome people={people} itemCount={items.length} onChange={() => (loadPeople(), loadItems())} />
                  {brief && <DayCard day={brief.day} summary={brief.summary} counts={counts} updating={brief.updating ?? false} />}
                  <PlanCard refresh={planTick} />
                  {brief && <Tips tips={brief.tips} onChange={loadBrief} />}
                  <OpenList
                    items={items}
                    onChange={() => (loadItems(), loadBrief())}
                    only={["overdue", "today", "anytime"]}
                    cap={{ anytime: 5 }}
                    emptyText="Nothing due. Tell me what's on your mind."
                  />
                </>
              )}
              {tab === "upcoming" && <CalendarTab items={items} onChange={loadItems} />}
              {tab === "life" && <LifeHome />}
              {tab === "know" && <Know onPeopleChanged={loadPeople} />}
              {tab === "settings" && <Settings onSignedOut={onSignedOut} />}
            </>
          )}
        </main>
      </div>
      {showComposer && (
        <CaptureBox
          people={people}
          onCaptured={() => {
            loadItems();
            loadPeople();
            loadBrief();
            setQueued(queuedCount());
          }}
        />
      )}
      <UndoToast />
      <nav className="tabbar" aria-label="Sections">
        {TABS.map(([t, label, icon]) => (
          <button
            key={t}
            className={tab === t && !sub ? "on" : ""}
            aria-current={tab === t && !sub ? "page" : undefined}
            onClick={() => {
              if (sub) location.hash = "";
              // Tapping the tab you are on scrolls it to the top, as on iOS; another tab opens where you left it.
              if (tab === t && !sub) scrollToTop();
              setTab(t);
            }}
          >
            <Icon name={icon} size={24} />
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}

const VIEW_KEY = "muninn:calendar-view";

function CalendarTab({ items, onChange }: { items: Item[]; onChange: () => void }) {
  const [view, setView] = useState<"month" | "list">(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "list" ? "list" : "month";
    } catch {
      return "month";
    }
  });
  const pick = (v: "month" | "list") => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode: not remembered */
    }
  };
  return (
    <>
      <div className="seg" role="tablist">
        <button role="tab" aria-selected={view === "month"} className={view === "month" ? "on" : ""} onClick={() => pick("month")}>
          Month
        </button>
        <button role="tab" aria-selected={view === "list"} className={view === "list" ? "on" : ""} onClick={() => pick("list")}>
          Upcoming
        </button>
      </div>
      {view === "month" ? (
        <MonthView />
      ) : (
        <>
          <OpenList items={items} onChange={onChange} only={["upcoming", "snoozed"]} emptyText="Nothing scheduled ahead." />
          <DoneSection />
        </>
      )}
    </>
  );
}

function DoneSection() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn ghost edit" onClick={() => setOpen(!open)}>
        {open ? "Hide done" : "Show done"}
      </button>
      {open && <DoneList />}
    </>
  );
}

function PasskeyNudge({ onAdded }: { onAdded: () => void }) {
  const [err, setErr] = useState("");
  return (
    <div className="card notice">
      <p className="small">Add a passkey so you can sign in with Face ID instead of your password.</p>
      <button
        className="btn primary small"
        onClick={() =>
          registerPasskey(/iPhone|iPad/.test(navigator.userAgent) ? "iPhone" : "This device")
            .then(onAdded)
            .catch((e) => setErr(errText(e)))
        }
      >
        <Icon name="lock" size={18} /> Add passkey
      </button>
      {err && <p className="error">{err}</p>}
    </div>
  );
}
