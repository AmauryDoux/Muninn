# Architecture

The full design is the v1 spec. This page records how the code maps to it.

```
phone (PWA, service worker) ──HTTPS, same origin, HttpOnly cookie──▶ Cloudflare Worker
                                                                     ├─ static assets (dist/client)
                                                                     ├─ /api/*  (worker/index.ts)
                                                                     └─ cron */5 (worker/scheduled.ts)
Worker ──▶ D1 (encrypted columns) · Workers AI (embeddings, Whisper) · Anthropic API · Apple/Google push relays
```

## Code layout
| Path | What |
|---|---|
| `worker/core/` | Pure logic, no I/O, unit-tested: civil dates (`civil.ts`), RRULE subset (`rrule.ts`), trigger scheduling (`triggers.ts`), categories and their attrs (`categories.ts`), money, streaks, clustering, seasonal + weather signals, patterns, tip rules (`tips.ts`), occasion playbooks (`occasions.ts`), planner validation (`planner.ts`), dates and time references, reminders and push planning, people matching, recall SQL builder, item grouping, cost estimates, model output schemas |
| `worker/lib/` | Crypto (AES-GCM per field, HMAC), web push (VAPID + RFC 8291), HTTP helpers, settings, ULIDs, usage logging |
| `worker/auth.ts` | Setup code, username + password, passkeys (SimpleWebAuthn), sessions, rate limits, fresh-check for sensitive screens |
| `worker/engine.ts` | Life engine I/O: attrs, things, trigger sync and firing, recurring roll-forward |
| `worker/advice.ts` | Tip refresh/selection, pattern and weather refresh |
| `worker/ai.ts`, `worker/brief.ts`, `worker/chat.ts` | Every model call; `chat.ts` is the conversation (tools, summary, confirm and undo), its pure rules in `worker/core/chat.ts` |
| `worker/routes/` | Capture/recall/advice, items, profile (people, facts, patterns), push, settings, usage, export |
| `worker/scheduled.ts` | Trigger firing, reminders, morning brief, patterns (03:00), weather (05:00), tips and the day planner (from 06:00, then again after changes, see `planDue`), ideas digest (Sun 18:00), housekeeping, weekly backup; each job isolated |
| `app/src/` | React 19 PWA |
| `migrations/` | D1 schema |

## Rules the code follows
- **Code computes, the model reads language.** The parser returns a time *reference* ("relative week +1"); `worker/core/time.ts` turns it into dates. Recall gets a filter object; `worker/core/recall.ts` builds parameterised SQL. The model never writes SQL. Only the conversation (`worker/chat.ts`) has tools, and its writes go through the same code paths as the app (capture parser, item actions, facts).
- **Text from other people is untrusted.** Calendar event titles and locations reach the conversation model only through `get_calendar`, stripped of tags and control characters and labelled untrusted. While such text is in the recent window, every write the model attempts becomes a proposal the user confirms with a tap (`needsConfirmation` in `worker/core/chat.ts`). Replies are shown as plain text, never HTML or markdown, so there is no channel to load a URL.
- **Model output is data.** Every response is validated against a Zod schema (structured outputs); unknown ids are dropped.
- **Encrypted at the application layer:** note text, titles, details, attributes, people's names and aliases, fact values, cached briefs. AES-256-GCM, random IV, `table:id:column` as associated data. Not encrypted: ids, times, status, kind, relation, fact keys, place hints, event metadata.
- **Push payloads are end-to-end encrypted to the device** (RFC 8291), so Apple and Google relay them unread. They carry item titles by default; with Settings → "Show what is due in notifications" off (`push_titles` = 0) they carry counts only ("Reminder: 2 items due").
- **Sensitive screens** (What I know, export, deletes, new passkeys, password change) need a passkey or password check within 5 minutes.

## API
All under `/api`, JSON, same-origin `Origin` required on writes.

| Method and path | Auth | Purpose |
|---|---|---|
| `GET /auth/status` | none | Setup and sign-in state |
| `POST /auth/setup` | setup code | First run only |
| `POST /auth/login` | username + password | Rate limited |
| `POST /auth/passkey/{login,reauth,register}/{options,verify}` | varies | WebAuthn |
| `POST /auth/reauth`, `/auth/password`, `/auth/logout`, `/auth/logout-all`, `GET /auth/username` | session | |
| `POST /capture` | session | Tell or ask: returns a confirmed item or an answer (iOS Shortcut and the offline queue) |
| `GET|POST|DELETE /chat` | session | The conversation: history, one turn (reply plus what was done), forget it |
| `POST /chat/actions/:id` (`confirm|dismiss|undo`) | session | Confirm a proposed write, skip it, or undo a write (30 minutes) |
| `POST /transcribe` | session | Audio to text (Whisper) |
| `GET /items?view=open|done|recent`, `GET|PATCH|DELETE /items/:id`, `POST /items/:id/act` | session (delete: fresh) | |
| `GET /brief` | session | Today, overdue, one-line summary |
| `GET|POST /people`, `PATCH|DELETE /people/:id` | session (delete: fresh) | |
| `POST /facts`, `PATCH|DELETE /facts/:id` | session (edit: fresh) | |
| `GET /know`, `PATCH /patterns/:id`, `GET /export` | fresh | |
| `POST /push/{subscribe,unsubscribe,test}`, `GET /devices`, `DELETE /devices/:id` | session | |
| `GET|PUT /settings`, `GET /usage?month=` | session | |
| `GET /life`, `GET|POST /life/items?subtype=`, `PATCH /life/items/:id` | session | Categories (attrs replaced whole on PATCH) |
| `POST /life/seasonal-starter` | session | Adds the seasonal template items |
| `GET /dates` | session | Upcoming birthdays, anniversaries, expiries |
| `GET|POST /things`, `GET|PATCH|DELETE /things/:id` | session (delete: fresh) | Home inventory |
| `GET /tips`, `POST /tips/:id` (`act|snooze|dismiss`) | session | Proactive tips |
| `GET /digest` | session | Ideas grouped by similarity |
| `GET /google`, `POST /google/connect[?write=1]`, `POST /google/sync`, `PATCH /google/calendars/:id`, `DELETE /google/accounts/:id` | session | Linked Google accounts (read, and add or move events where allowed) |
| `GET /google/callback` | single-use OAuth state | Google's redirect back after consent |
| `GET /calendar?from=&to=` | session | Holidays, important dates, dated items and linked calendar events per local day (max 62 days) |
| `GET /plan?date=` | session | A plan for one day (today to 14 days ahead): fixed blocks, tasks and errand runs fitted into free time, what didn't fit |
| `POST /auth/join/check`, `POST /auth/join` | invite token | Check an invite link; join as a household member (name, username, password) |
| `GET /household`, `POST /household/invites`, `DELETE /household/invites/:id`, `DELETE /household/members/:id` | owner (invite, remove: fresh) | Household members and invite links |
| Member sessions | member | Only the allow-list in `worker/core/household.ts` (shared lists); everything else answers 403 |
