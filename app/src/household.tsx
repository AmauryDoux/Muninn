// Household: the owner invites the people they live with; a member joins from the link and sees only shared lists.
import { useCallback, useEffect, useState } from "react";
import { MIN_PASSWORD } from "../../worker/core/password";
import { api } from "./api";
import { PasswordHint, errText } from "./auth";
import { ago } from "./fmt";
import { ListScreen, ListsScreen } from "./lists";

interface Member {
  id: string;
  name: string;
  username: string;
  created_at: string;
  last_seen_at: string | null;
}
interface Invite {
  id: string;
  created_at: string;
  expires_at: string;
}

/** Settings card for the owner: members, open invite links, a new link. */
export function HouseholdSettings({ onMsg }: { onMsg: (m: string) => void }) {
  const [data, setData] = useState<{ members: Member[]; invites: Invite[] } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const load = useCallback(() => api<{ members: Member[]; invites: Invite[] }>("/api/household").then(setData).catch(() => {}), []);
  useEffect(() => {
    load();
  }, [load]);
  const copy = (t: string) => navigator.clipboard?.writeText(t).then(() => onMsg("Copied."), () => onMsg("Copy failed; select the text instead."));
  async function invite() {
    try {
      setLink((await api<{ link: string }>("/api/household/invites", { body: {} })).link);
      load();
    } catch (e) {
      onMsg(errText(e));
    }
  }
  return (
    <section className="card">
      <h3>Household</h3>
      <p className="muted small">
        Invite the people you live with. They get their own sign-in and see only the lists you share with the household, never your notes,
        people, calendar or chat.
      </p>
      <ul className="plain">
        {data?.members.map((m) => (
          <li key={m.id}>
            {m.name} <span className="muted small">@{m.username}, joined {ago(m.created_at)}{m.last_seen_at ? `, seen ${ago(m.last_seen_at)}` : ""}</span>{" "}
            <button
              className="btn ghost small danger"
              onClick={() =>
                confirm(`Remove ${m.name} from the household? They are signed out at once. Shared lists stay.`) &&
                api(`/api/household/members/${m.id}`, { method: "DELETE" }).then(load).catch((e) => onMsg(errText(e)))
              }
            >
              Remove
            </button>
          </li>
        ))}
        {data?.invites.map((i) => (
          <li key={i.id}>
            Invite link <span className="muted small">made {ago(i.created_at)}, unused</span>{" "}
            <button className="btn ghost small danger" onClick={() => api(`/api/household/invites/${i.id}`, { method: "DELETE" }).then(load).catch((e) => onMsg(errText(e)))}>
              Cancel
            </button>
          </li>
        ))}
      </ul>
      {link ? (
        <div className="notice">
          <p className="small">Send this link to one person. It works once, for 2 days, and is shown only now.</p>
          <code className="token">{link}</code>
          <div className="row">
            <button className="btn small" onClick={() => copy(link)}>Copy link</button>
            {"share" in navigator && (
              <button className="btn small" onClick={() => navigator.share({ title: "Join our household", url: link }).catch(() => {})}>
                Share
              </button>
            )}
            <button className="btn ghost small" onClick={() => setLink(null)}>Done</button>
          </div>
        </div>
      ) : (
        <button className="btn" onClick={invite}>
          Invite someone
        </button>
      )}
    </section>
  );
}

/** The invite token from a `#/join/<token>` link, if this page was opened from one. */
export function joinToken(hash: string): string | null {
  return hash.match(/^#\/join\/(mnh_[A-Za-z0-9_-]{40,60})$/)?.[1] ?? null;
}

/** Joining from an invite link: name, username, password. */
export function Join({ token, onDone }: { token: string; onDone: () => void }) {
  const [valid, setValid] = useState<boolean | null>(null);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/auth/join/check", { body: { token } })
      .then(() => setValid(true))
      .catch((e) => {
        setValid(false);
        setErr(errText(e));
      });
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pass !== pass2) return setErr("The passwords do not match.");
    setBusy(true);
    setErr("");
    try {
      await api("/api/auth/join", { body: { token, name: name.trim(), username: username.trim(), password: pass } });
      history.replaceState(null, "", location.pathname + "#/lists");
      onDone();
    } catch (x) {
      setErr(errText(x));
    } finally {
      setBusy(false);
    }
  }

  if (valid === false)
    return (
      <div className="auth">
        <img className="logo-xl" src="/icons/raven.svg" alt="" width={96} height={96} />
        <h1>Invite link</h1>
        <p className="error">{err}</p>
        <a className="btn" href="/">
          Go to sign in
        </a>
      </div>
    );
  return (
    <form className="auth" onSubmit={submit} method="post" action="/login">
      <img className="logo-xl" src="/icons/raven.svg" alt="" width={96} height={96} />
      <h1>Join the household</h1>
      <p className="muted">You'll share lists like groceries with the people you live with. Pick a username and password for yourself.</p>
      <label className="field">
        Your first name
        <input name="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" required />
      </label>
      <label className="field">
        Username
        <input name="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
      </label>
      <label className="field">
        Password
        <input name="password" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" minLength={MIN_PASSWORD} required />
      </label>
      <PasswordHint username={username} password={pass} />
      <label className="field">
        Confirm password
        <input name="password-confirm" type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} autoComplete="new-password" required />
      </label>
      {err && <p className="error">{err}</p>}
      <button className="btn primary" disabled={busy || !valid}>
        {busy ? "Joining…" : "Join"}
      </button>
    </form>
  );
}

/** What a household member sees: the shared lists, and a way to sign out. */
export function MemberApp({ name, hash, onSignedOut }: { name: string; hash: string; onSignedOut: () => void }) {
  const list = hash.match(/^#\/list\/([0-9A-Z]{26})$/)?.[1];
  return (
    <main className="member-app">
      <div className="row">
        <p className="muted small grow">Signed in as {name || "a household member"}</p>
        <button className="btn ghost small" onClick={() => api("/api/auth/logout", { method: "POST", body: {} }).then(onSignedOut)}>
          Sign out
        </button>
      </div>
      {list ? <ListScreen id={list} onBack={() => (location.hash = "#/lists")} member /> : <ListsScreen onBack={() => (location.hash = "#/lists")} member />}
    </main>
  );
}
