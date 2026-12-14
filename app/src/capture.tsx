import { useCallback, useEffect, useRef, useState } from "react";
import { api, capture, isRetryable, sendChat, type ChatAction, type ChatMessage, type Item, type Person } from "./api";
import { errText } from "./auth";
import { localDate, localTime, when, zonedInstant } from "./fmt";
import { Icon } from "./icons";
import { Disclaimer, PersonInput, haptic } from "./ui";
import { DraftCard } from "./draftcard";
import { QuickAdd } from "./quickadd";
import { EXAMPLES } from "./welcome";

type SR = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};
function speechRecognition(): (new () => SR) | null {
  const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function grow(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${Math.min(140, el.scrollHeight)}px`;
}

/**
 * The conversation with Muninn. The box at the bottom sends each message into one ongoing chat; the conversation opens
 * above it. Saves, changes and memories show as cards in the reply, with Undo, or with Confirm when the assistant had
 * just read calendar text written by someone else.
 */
export function CaptureBox({ onCaptured, people }: { onCaptured: () => void; people: Person[] }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState<"" | "speech" | "record">("");
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<ChatMessage[] | null>(null);
  const [more, setMore] = useState(false);
  const [notice, setNotice] = useState("");
  const [err, setErr] = useState("");
  const [source, setSource] = useState<"text" | "voice">("text");
  const rec = useRef<{ stop: () => void } | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const form = useRef<HTMLFormElement | null>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const close = useCallback(() => {
    setOpen(false);
    setNotice("");
    setErr("");
  }, []);

  const load = useCallback(async () => {
    try {
      const r = await api<{ messages: ChatMessage[]; more: boolean }>("/api/chat?limit=40");
      setMsgs(r.messages);
      setMore(r.more);
    } catch (e) {
      setErr(errText(e));
    }
  }, []);

  const show = useCallback(() => {
    setOpen(true);
    if (msgs === null) void load();
  }, [msgs, load]);

  // Muninn wrote first (a notification opened "/?view=chat", or a link in What's new): open the chat, fresh.
  useEffect(() => {
    const open = () => {
      setOpen(true);
      void load();
    };
    if (new URLSearchParams(location.search).get("view") === "chat") {
      open();
      history.replaceState(null, "", location.pathname + location.hash);
    }
    window.addEventListener("muninn:chat", open);
    return () => window.removeEventListener("muninn:chat", open);
  }, [load]);

  // A tapped example ("Emma's birthday is March 3"): into the box, ready to send or change.
  useEffect(() => {
    const on = (e: Event) => {
      const t = (e as CustomEvent<string>).detail;
      if (typeof t !== "string") return;
      setText(t);
      setSource("text");
      setOpen(true);
      if (msgs === null) void load();
      setTimeout(() => area.current?.focus(), 0);
    };
    window.addEventListener("muninn:say", on);
    return () => window.removeEventListener("muninn:say", on);
  }, [msgs, load]);

  // The sheet sits just above the composer, whatever height the composer has grown to.
  useEffect(() => {
    const f = form.current;
    if (!f || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--composer-h", `${Math.round(f.getBoundingClientRect().height)}px`));
    ro.observe(f);
    return () => ro.disconnect();
  }, []);

  // Newest message in view.
  useEffect(() => {
    // Scrolls the chat only; scrollIntoView could also shift the app shell behind it.
    if (open && panel.current) panel.current.scrollTop = panel.current.scrollHeight;
  }, [open, msgs, busy]);

  // Dismiss: a tap anywhere outside the sheet and the composer, or Escape. The tap still reaches what it was on.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t || panel.current?.contains(t) || form.current?.contains(t)) return;
      if ((t as Element).closest?.(".sheet, .sheet-backdrop, .modal, .toast")) return;
      close();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("pointerdown", down, true);
    addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      removeEventListener("keydown", key);
    };
  }, [open, close]);

  // Swipe down on the sheet to dismiss it (only from the top, so scrolling inside it still works).
  const swipe = useRef<{ y: number; top: number } | null>(null);

  async function submit(t = text, src = source) {
    const v = t.trim();
    if (!v || busy) return;
    haptic();
    show();
    setBusy(true);
    setErr("");
    setNotice("");
    const local: ChatMessage = { id: `local-${Date.now()}`, role: "user", text: v, created_at: new Date().toISOString(), meta: null };
    setMsgs((m) => [...(m ?? []), local]);
    setText("");
    if (area.current) area.current.style.height = "";
    setSource("text");
    // One id for this message, whichever way it ends up going in. Leaving the app while Muninn is thinking cuts the
    // request on the phone but not on the server: without the shared id the message would be saved a second time
    // as a note.
    const clientId = crypto.randomUUID();
    try {
      const r = await sendChat(v, clientId);
      setMsgs((m) => [...(m ?? []).filter((x) => x.id !== local.id), r.user, r.reply]);
      if (r.reply.meta?.actions.some((a) => a.status === "done")) onCaptured();
    } catch (e) {
      setMsgs((m) => (m ?? []).filter((x) => x.id !== local.id));
      if (isRetryable(e)) {
        // Offline or the server is struggling: keep it as a note on this phone, sent by itself later.
        const q = await capture(v, src, clientId);
        if (q.type === "queued") setNotice(`Couldn't reach Muninn. "${v.length > 60 ? `${v.slice(0, 60)}…` : v}" is saved on this phone and goes in as a note when you're back online.`);
        else if (q.type === "capture" && q.in_chat) {
          // The conversation did get it: show what it answered (or is about to).
          setNotice("The connection dropped, but Muninn got your message.");
          await load();
          onCaptured();
        } else {
          setNotice("Saved as a note.");
          onCaptured();
        }
      } else {
        setErr(errText(e));
        setText(v);
      }
    } finally {
      setBusy(false);
    }
  }

  async function olderMessages() {
    if (!msgs?.length) return;
    try {
      const r = await api<{ messages: ChatMessage[]; more: boolean }>(`/api/chat?limit=40&before=${encodeURIComponent(msgs[0].id)}`);
      setMsgs([...r.messages, ...msgs]);
      setMore(r.more);
    } catch (e) {
      setErr(errText(e));
    }
  }

  async function startOver() {
    if (!confirm("Start a new conversation? The messages so far are cleared. What Muninn saved from them stays.")) return;
    try {
      await api("/api/chat", { method: "DELETE" });
      setMsgs([]);
      setMore(false);
    } catch (e) {
      setErr(errText(e));
    }
  }

  const replaceAction = (msgId: string, a: ChatAction) =>
    setMsgs((m) => (m ?? []).map((x) => (x.id === msgId && x.meta ? { ...x, meta: { ...x.meta, actions: x.meta.actions.map((y) => (y.id === a.id ? { ...y, ...a } : y)) } } : x)));

  async function recordAudio() {
    // Fallback: record, then transcribe with Whisper on the Worker.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mime = ["audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    mr.ondataavailable = (e) => chunks.push(e.data);
    mr.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      setListening("");
      const blob = new Blob(chunks, { type: mr.mimeType || "audio/webm" });
      setBusy(true);
      try {
        const r = await api<{ text: string }>("/api/transcribe", { raw: blob, contentType: blob.type.split(";")[0] });
        if (r.text) {
          setText(r.text);
          setSource("voice");
        } else setErr("I didn't catch that.");
      } catch (e) {
        setErr(errText(e));
      } finally {
        setBusy(false);
      }
    };
    mr.start();
    setListening("record");
    const mine = { stop: () => mr.state !== "inactive" && mr.stop() };
    rec.current = mine;
    setTimeout(() => mine.stop(), 60_000); // one minute max, for this recording only
  }

  function mic() {
    setErr("");
    if (listening) {
      rec.current?.stop();
      return;
    }
    const Ctor = speechRecognition();
    if (!Ctor) {
      recordAudio().catch((e) => setErr(errText(e)));
      return;
    }
    const sr = new Ctor();
    // The phone's language, so voice works for people who don't speak US English.
    sr.lang = navigator.language || "en-US";
    sr.interimResults = false;
    sr.continuous = false;
    let got = false;
    sr.onresult = (e) => {
      got = true;
      const t = Array.from(e.results)
        .map((r) => r[0].transcript)
        .join(" ");
      setText(t);
      setSource("voice");
    };
    sr.onerror = (e) => {
      // Installed iOS web apps often fail here; fall back to recording.
      if (e.error !== "aborted" && e.error !== "no-speech") {
        setListening("");
        recordAudio().catch((x) => setErr(errText(x)));
      }
    };
    sr.onend = () => {
      if (!got) setListening((l) => (l === "speech" ? "" : l));
      else setListening("");
    };
    sr.start();
    setListening("speech");
    rec.current = sr;
  }

  return (
    <>
      {open && (
        <div
          className="composer-panel chat"
          ref={panel}
          role="log"
          aria-live="polite"
          aria-label="Conversation with Muninn"
          onTouchStart={(e) => (swipe.current = { y: e.touches[0].clientY, top: panel.current?.scrollTop ?? 0 })}
          onTouchEnd={(e) => {
            const s = swipe.current;
            swipe.current = null;
            if (s && s.top <= 0 && e.changedTouches[0].clientY - s.y > 60) close();
          }}
        >
          <div className="panel-bar">
            <span className="grabber" />
            {!!msgs?.length && (
              <button type="button" className="btn ghost small" onClick={startOver} disabled={busy}>
                New conversation
              </button>
            )}
            <button type="button" className="iconbtn" aria-label="Close" onClick={close}>
              <Icon name="x" size={18} />
            </button>
          </div>
          {more && (
            <button type="button" className="btn ghost small" onClick={olderMessages}>
              Earlier messages
            </button>
          )}
          {msgs === null && !err && <p className="muted small center">Loading…</p>}
          {msgs?.length === 0 && !busy && (
            <>
              <p className="muted small center">Tell me something to remember, or ask me anything about your life. For example:</p>
              <div className="chips center-chips">
                {EXAMPLES.map((x) => (
                  <button key={x} type="button" className="chip" onClick={() => (setText(x), area.current?.focus())}>
                    {x}
                  </button>
                ))}
              </div>
            </>
          )}
          {msgs?.map((m) => (
            <Bubble key={m.id} m={m} onAction={(a) => replaceAction(m.id, a)} onChanged={onCaptured} onNavigate={close} />
          ))}
          {busy && (
            <div className="bubble them typing" aria-label="Muninn is thinking">
              <span />
              <span />
              <span />
            </div>
          )}
          {notice && <p className="muted small">{notice}</p>}
          {err && <p className="error">{err}</p>}
        </div>
      )}
      <form
        ref={form}
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <button type="button" className="roundbtn" onClick={() => setAdding(true)} aria-label="Add a task by hand">
          <Icon name="plus" />
        </button>
        <button type="button" className={listening ? "roundbtn rec" : "roundbtn"} onClick={mic} aria-label={listening ? "Stop" : "Speak"}>
          <Icon name={listening ? "x" : "mic"} />
        </button>
        <textarea
          ref={area}
          value={text}
          onFocus={show}
          onChange={(e) => {
            setText(e.target.value);
            setSource("text");
            grow(e.target);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={listening ? "Listening…" : "Talk to Muninn…"}
          rows={1}
          maxLength={2000}
          enterKeyHint="send"
          aria-label="Message Muninn"
        />
        <button className="roundbtn send" disabled={busy || !text.trim()} aria-label="Send">
          {busy ? <span className="spinner" /> : <Icon name="send" />}
        </button>
      </form>
      {adding && <QuickAdd people={people} onClose={() => setAdding(false)} onAdded={onCaptured} />}
    </>
  );
}

/** One message. The assistant's text is shown as plain text: never HTML or markdown, so nothing in it can load. */
function Bubble({ m, onAction, onChanged, onNavigate }: { m: ChatMessage; onAction: (a: ChatAction) => void; onChanged: () => void; onNavigate: () => void }) {
  const [why, setWhy] = useState(false);
  if (m.role === "user") return <div className="bubble me prewrap">{m.text}</div>;
  const meta = m.meta;
  return (
    <div className="turn">
      <div className="bubble them">
        <p className="prewrap">{m.text}</p>
        {meta?.disclaimer && <Disclaimer text={meta.disclaimer} />}
        {!!meta?.because.length && (
          <>
            <button className="btn ghost small" onClick={() => setWhy(!why)} aria-expanded={why}>
              {why ? "Hide reasons" : `Why? (${meta.because.length})`}
            </button>
            {why && (
              <ul className="because">
                {meta.because.map((b, i) => (
                  <li key={i}>
                    <Icon name="known" size={14} />
                    <span>Because: {b.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {meta?.ai_error && (
          <p className="ai-error small" role="alert">
            The AI call failed ({meta.ai_error}). Check Settings → AI usage.
          </p>
        )}
      </div>
      {meta?.actions.map((a) => <ActionCard key={a.id} a={a} at={m.created_at} onAction={onAction} onChanged={onChanged} onNavigate={onNavigate} />)}
      {meta?.drafts?.map((d, i) => <DraftCard key={i} d={d} />)}
      {!!meta?.items.length && (
        <ul className="list cited">
          {meta.items.map((i) => (
            <li key={i.id} className="irow">
              <a className="body" href={`#/item/${i.id}`} onClick={onNavigate}>
                <span className="title">{i.title}</span>
                <span className="meta">
                  {i.status_line ? <span className={`tone-${i.status_line.tone}`}>{i.status_line.text}</span> : (when(i) ?? localDate(i.created_at))}
                </span>
              </a>
              <Icon name="chevronRight" className="chev" size={18} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What the assistant did or wants to do: built by the server from what really happened, never the model's words. */
/** The server takes an undo for 30 minutes; after that the button would only answer "Too late". */
const UNDO_MS = 30 * 60_000;

function ActionCard({ a, at, onAction, onChanged, onNavigate }: { a: ChatAction; at: string; onAction: (a: ChatAction) => void; onChanged: () => void; onNavigate: () => void }) {
  // Confirmed in this session: the 30 minutes start at the tap, not at the message.
  const [doneAt, setDoneAt] = useState<number | null>(null);
  const canUndo = Date.now() - (doneAt ?? new Date(at).getTime()) < UNDO_MS;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [answer, setAnswer] = useState("");
  const [answered, setAnswered] = useState(false);
  async function op(name: "confirm" | "dismiss" | "undo") {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ action: ChatAction }>(`/api/chat/actions/${a.id}`, { body: { op: name } });
      onAction(r.action);
      if (name === "confirm" && r.action.status === "done") setDoneAt(Date.now());
      if (r.action.status === "done" || r.action.status === "undone") onChanged();
      if (r.action.error) setErr(r.action.error);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  }
  async function answerQuestion(e: React.FormEvent) {
    e.preventDefault();
    const q = a.question;
    if (!q || !answer.trim()) return;
    try {
      await api("/api/facts", { body: { subject_type: q.subject_type, subject_id: q.subject_id, key: q.key, value: answer.trim(), source: "asked" } });
      setAnswered(true);
    } catch (x) {
      setErr(errText(x));
    }
  }
  const off = a.status === "undone" || a.status === "dismissed";
  const icon = a.status === "pending" ? "info" : a.status === "failed" ? "x" : a.tool === "remember" ? "known" : a.tool === "add_to_calendar" || a.tool === "move_event" || a.tool === "move_item" || a.updated?.moved ? "calendar" : "check";
  return (
    <div className={`card action ${a.status}`}>
      <p className={off ? "small muted struck" : "small"}>
        <Icon name={icon} size={14} className={a.status === "done" ? "tone-ok" : a.status === "failed" ? "tone-bad" : undefined} />{" "}
        {a.item && !off ? (
          <a href={`#/item/${a.item.id}`} onClick={onNavigate}>
            {a.label}
          </a>
        ) : a.list_id && !off ? (
          <a href={`#/list/${a.list_id}`} onClick={onNavigate}>
            {a.label}
          </a>
        ) : (
          a.label
        )}
        {a.item && when(a.item) && !off ? <span className="muted"> · {when(a.item)}</span> : null}
      </p>
      {!!a.also?.length && !off && (
        <p className="small muted">
          Also:{" "}
          {a.also.map((i, n) => (
            <span key={i.id}>
              {n > 0 && ", "}
              <a href={`#/item/${i.id}`} onClick={onNavigate}>
                {i.title}
              </a>
            </span>
          ))}
        </p>
      )}
      {a.status === "pending" && (
        <>
          {a.reason && <p className="small muted">{a.reason}</p>}
          <div className="row">
            <button className="btn primary small" disabled={busy} onClick={() => op("confirm")}>
              Confirm
            </button>
            <button className="btn ghost small" disabled={busy} onClick={() => op("dismiss")}>
              Skip
            </button>
          </div>
        </>
      )}
      {a.status === "done" && (
        <div className="row">
          {a.item && (
            <a className="btn ghost small" href={`#/item/${a.item.id}`} onClick={onNavigate}>
              Edit
            </a>
          )}
          {canUndo && (
            <button className="btn ghost small" disabled={busy} onClick={() => op("undo")}>
              Undo
            </button>
          )}
        </div>
      )}
      {a.status === "done" && a.question && !answered && (
        <form className="question" onSubmit={answerQuestion}>
          <label className="field">
            {a.question.question}
            <input value={answer} onChange={(e) => setAnswer(e.target.value)} />
          </label>
          <button className="btn primary small">Save</button>
        </form>
      )}
      {(err || (a.status === "failed" && a.error)) && <p className="error small">{err || a.error}</p>}
    </div>
  );
}

export function PersonPick({ people, value, onSave }: { people: Person[]; value: string | null; onSave: (name: string | null) => void }) {
  const [v, setV] = useState(value ?? "");
  return (
    <form
      className="edit"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(v.trim() || null);
      }}
    >
      <PersonInput people={people} value={v} onChange={setV} autoFocus />
      <div className="row">
        <button className="btn primary">Save</button>
        {value && (
          <button type="button" className="btn ghost" onClick={() => onSave(null)}>
            Clear
          </button>
        )}
      </div>
    </form>
  );
}

export function WhenEdit({ item, onSave }: { item: Item; onSave: (b: Record<string, unknown>) => void }) {
  const start = item.window_start ? localDate(item.window_start) : "";
  const end = item.window_end ? localDate(new Date(new Date(item.window_end).getTime() - 1).toISOString()) : start;
  const [s, setS] = useState(start);
  const [e, setE] = useState(end);
  // An item with a time keeps it: changing only the day of "Dentist, 3:00 PM" must not turn it into an all-day item.
  const [t, setT] = useState(item.due_at ? localTime(item.due_at) : "");
  return (
    <form
      className="edit when"
      onSubmit={(ev) => {
        ev.preventDefault();
        if (!s) return onSave({ start_date: null });
        if (t) {
          // The instant in the zone Muninn is set to (not always the phone's); the server stores UTC.
          return onSave({ due_at: zonedInstant(s, t).toISOString() });
        }
        onSave({ start_date: s, end_date: e && e >= s ? e : s });
      }}
    >
      <div className="row">
        <label className="field">
          From <input type="date" value={s} onChange={(x) => setS(x.target.value)} />
        </label>
        <label className="field">
          To <input type="date" value={e} onChange={(x) => setE(x.target.value)} />
        </label>
      </div>
      <label className="field">
        At (optional) <input type="time" value={t} onChange={(x) => setT(x.target.value)} />
      </label>
      <div className="row">
        <button className="btn primary">Save</button>
        <button type="button" className="btn ghost" onClick={() => onSave({ start_date: null })}>
          No date
        </button>
      </div>
    </form>
  );
}
