# Progress and decisions

## 2026-12-14: choose °F or °C and 12 or 24 hour times

- **Asked by the user:** build everything in the feature and usability review (last part).
- Settings → Suggestions and life has **Temperatures** (Auto, °F, °C) and **Times in messages** (Auto, 3:00 PM, 15:00). Auto keeps the old rule: US style with USD, metric and 24h otherwise. Each choice stands on its own.
- New settings `temp_unit` and `clock`; `styleOf(settings)` in `worker/core/units.ts` is now the one place the morning plan, check-ins, notifications, suggestions and the chat read them.

## 2026-12-14: households (merge plan, phase 1)

- **Asked by the user:** merge Smart Household AI into Muninn (plan in docs/MERGE.md); first step, people at home.
- **Members and invite links.** Settings, Household: "Invite someone" makes a single-use link valid 2 days (`#/join/<token>`, shown once; only a SHA-256 of the token is stored; the token sits in the URL fragment so it never reaches server logs). Making a link and removing a member need the fresh check. The person picks a name, username and password (same rules as the owner's) and is signed in. Up to 8 members, 5 open links.
- **What a member reaches:** an allow-list in `worker/core/household.ts`, checked in `index.ts` right after the session and in `auth.ts` for auth routes. Today that is lists marked shared: see, add, tick, rename, clear ticked, make new ones (always shared). Not: deleting or unsharing a list, an item's steps, or anything personal (notes, people, facts, calendar, chat, search, settings, devices, export, passkeys, sessions). A private list answers 404 to a member, not 403.
- **Owner's list switch:** "Share with the household" on each list, and on the new-list sheet. Lists made by the chat stay private.
- **Sign-in:** members' verifiers are HMAC(id + password) keyed from DATA_KEY, like the owner's. Login checks the owner first, then members, one MAC each way. With the owner's password sign-in turned off, members can still sign in with theirs (and the owner's password is refused). The owner's password change no longer signs members out; "Sign out all devices" still does. The owner gets the usual sign-in push, naming the member. The owner's Sign-in list shows members' devices with their name.
- **Storage** (migration 0013, additive): `members`, `invites`, `sessions.member_id`, `lists.shared`. Members are in the weekly backup (like passkeys); invites and sessions are not.
- **Cost:** none.

## 2026-12-14: habits, subscriptions, and texts and emails drafted for you

- **Asked by the user:** build everything in the feature and usability review (fifth part).
- **Habits** (Health). A habit has a weekly goal (1 to 7 times) and comes back every day after it is ticked. The Habits screen shows "2 of 3 this week · 4 weeks in a row"; Life shows how many are on track. Progress counts distinct days from `done` events (an undone tick is renamed `done_undone`, so it drops out). Pure logic in `worker/core/habits.ts`.
- **Subscriptions & bills** (Money): price, every month/year/week, next renewal, where to cancel. A reminder comes 3 days before each renewal (1 for weekly) while it is kept; Life shows the monthly total per currency.
- Both categories are **form-only for now** (`parsed: false`): the note parser's schema has an unpublished size limit, so they join it only after `npm run check:ai` has passed with them. Recall can still ask for them.
- **Drafted texts and emails.** New chat tool `draft_message`: "text Emma happy birthday" shows a card with the words (editable), Copy, and Open in Messages or Mail with the person's saved phone or email filled in. Muninn never sends anything itself, and drafting is not a write (no Undo needed, nothing saved).

## 2026-12-14: a switch for each kind of message, why each was sent, and an accessibility pass

- **Asked by the user:** build everything in the feature and usability review (fourth part).
- **One switch per kind of message.** "Muninn writes first" now opens three switches of its own: the morning plan, the evening check-in and "How did it go?" after appointments. The Sunday weekly review (already sent at 6 PM) gets a switch too. Settings `talk_morning_on`, `talk_evening_on`, `talk_followup_on` and `review_push`, all on by default, so nothing changes until the user turns one off. The cron checks each before running that job. (Quiet hours, the daily limit, the daily suggestion and the calendar heads-up already had their own settings.)
- **Why was this sent?** Each entry in What's new says why in a few words and where to turn it down ("Evening check-in on what's still open from today. Turn off in Settings, Muninn writes first."), from the notification's tag (`whyFor` in `inboxroute.ts`).
- **Accessibility.** The item screen's tap-to-edit values are buttons for screen readers and keyboards (Enter or Space), with labels; sheets have a Close button; a focus ring shows for keyboard and Switch Control users (`:focus-visible`, never on touch); animations and transitions stop when the phone asks for reduced motion.
- **Not in this change:** a units and clock setting builds on `worker/core/units.ts` from the audit PR, so it comes in its own change.
- **Cost:** none.

## 2026-12-14: a calmer Today, a page per person, and a first-run guide

- **Asked by the user:** build everything in the feature and usability review (third part).
- **Today, calmer.** One notice at a time (time zone first, then the passkey nudge, then notifications) instead of a stack. The top suggestion shows in full and the rest wait behind "N more suggestions". Anytime tasks show 5 with "Show all N".
- **A page per person** (`#/person/<id>`, `GET /api/people/<id>/overview`): their next date with a countdown ("Birthday in 5 days, turns 11", with a nudge about gift ideas when it is within 30 days), other dates, what you owe each other, what's open with them, gift ideas, what you know about them (edit and add), and what was done recently. Edit and Forget are in a sheet. The route needs the fresh check, like Memory, because it returns facts. Search, Memory and the date cards on Life open it.
- **Life shows what you use.** Areas with something in them come first; the others are folded under "More areas Muninn can help with" (shown open when nothing is used yet, so a new user picks from them).
- **First-run guide** on Today until there are 2 people and 3 open items, or it is dismissed: add the people who matter with a birthday (which becomes the usual birthday reminders), tap an example sentence to try, then calendar and areas. The empty chat shows the same tappable examples.
- **Swipe on a row**: right to finish, left for the snooze options. Only a clearly sideways drag counts, so scrolling still works; the row tints past the threshold to show what letting go will do.
- **Cost:** none.

## 2026-12-14: lists and steps

- **Asked by the user:** build everything in the feature and usability review (second part: lists and subtasks).
- **Lists.** Groceries, packing, a store, anything: Life starts with a Lists section, `#/lists` has them all and `#/list/<id>` one. Type "eggs, milk" in the box to add two (split on lines, commas and semicolons, never on "and", so "mac and cheese" stays whole; what is already on the list isn't added twice). Tick to move an entry under Ticked; "Clear ticked" after the shop. Tap an entry to reword it.
- **In the chat.** A new write tool `add_to_list` ("add eggs and milk to the grocery list") finds the list by name ("grocery list" finds "Groceries"; when two lists fit equally it asks), or makes one with a kind guessed from the name. It runs at once with Undo (30 minutes); undo removes the entries it added and the list too if the chat made it and nothing else was added. The lists and their open entries (up to 40) are in the chat's context, so "what's on my grocery list?" needs no tool.
- **Steps on any item.** The item screen has Steps ("Renew passport": photo, form, pay), with the same add and tick.
- **Storage** (migration 0012, additive): `lists` and `list_entries`. An entry belongs to a list or an item (a CHECK enforces exactly one); text and list names are encrypted like every other user text (AAD `list_entries:<id>:text`, `lists:<id>:name`); entries go with their list or item (ON DELETE CASCADE). Both tables are in the weekly backup and the JSON export. Deleting a whole list needs the fresh check, like deleting a thing.
- **Cost:** none beyond the chat's own call. The context grows by the list names and up to 40 short entries.

## 2026-12-14: find, add and change things without the chat

- **Asked by the user:** build everything in the feature and usability review (first part: the quick wins).
- **Search bar.** There was no way to find a note except asking the chat, an AI call. A search icon in the top bar opens `#/search`: results as you type (300 ms pause) in three groups, people, things, notes and tasks, plus your last six searches. `GET /api/search?q=` (`routes/search.ts`) matches words by code (`core/search.ts`: every word must start a word in the title, note, people, place or category fields; accents and case ignored; title and whole-word matches rank higher; open items before done ones) over the 600 most recent items. From 4 characters it also adds close meanings from the same embeddings the chat uses (cosine 0.62 or more, so "car" can find "oil change" but unrelated notes stay out). Facts are left out on purpose: reading them needs the fresh Face ID check that Memory asks for.
- **Quick add.** A + in the chat box opens a short form (what, today/tomorrow/a day, time, repeat, for someone). It posts to `/api/life/items` with no category, which now creates a plain task. For people who would rather tap than talk.
- **Snooze to any time.** The snooze sheet adds "This weekend" (the coming Saturday morning) and "Pick a date and time…". The item route takes `until`, an ISO time in the next year; undo works as for presets.
- **Asks before wiping.** "New conversation" asks first. Deleting a fact asks first.
- **Editing is visible.** The item title has a pencil with Save and Cancel; every editable value on the item screen shows a pencil; people have an Edit button; facts are edited in a sheet instead of the browser's prompt box; the person form has Cancel.
- **Plain words.** Memory shows "Shoe size" instead of `shoe_size`, "You told me" instead of `told`, and habits as sentences ("You usually run errands on Saturday") instead of JSON, never raw data even for a habit it doesn't know. The first-run screen no longer mentions `wrangler`. Settings: "Download my data"; system status and AI costs are folded under Advanced. Life's examples are general ones.
- **Voice in the phone's language** instead of always US English.
- **Cost:** none. Search uses no model; the meaning part is one Workers AI embedding (free tier) per pause in typing.


## 2026-12-11: full audit, and the fixes

- **Asked by the user:** a pass on the whole app for bugs, then fix them. Reviewed `main` at 0e5d1f6 (527 tests, lint, typecheck and build green before). Everything below has a test unless it says otherwise.
- **A note could be saved twice, or block the phone's queue for good.**
  - Leaving the app while Muninn was thinking cut the request on the phone but not on the server. The phone then saved the same message again as a note. The message now keeps one id whichever way it goes in (`sendChat` and `capture` share `client_id`), and the capture route recognises a message the conversation already has (`duplicateOf` in `routes/capture.ts`).
  - A queued note that had been added to an existing item ("bought the necklace") failed on its resend with a 500, every time, so it stayed "waiting" and held back every note behind it. The duplicate check only looked for an item made by that note; it now looks at the note itself, and two sends racing each other are caught the same way.
- **The conversation could get stuck or lose a reply.** A turn that failed outside the model call (a database hiccup) left the message without an answer, and a resend was told "still working" forever. Every message now gets a reply; a message whose first try died is answered on the resend (after 2 minutes, and without running its tools twice).
- **Undo in the conversation.** "Done" and "Snoozed" cards undid the item's latest action, whatever it was (so undoing an old snooze could reopen something marked done since), and stopped working after 10 minutes while the card promised 30. The card now only takes back its own change, for 30 minutes, and the Undo button disappears when it can no longer work. Undoing a note that had moved an item also puts its "prepare 7 days before" reminders back on the old day.
- **"Remember" refused ordinary facts.** The secret filter matched letters inside words: `shipping_address`, `opinion_on_...`, `pref_camping` (pin), `passport_expiry` (pass) were refused as passwords. It now matches whole parts of the key; passwords, PINs, card and account numbers are still refused.
- **Monthly items drifted off the 31st.** "Rent on the 31st every month" landed on 28 February and then stayed on the 28th for good, because the day was read back from the item's current date. An item that repeats monthly or yearly from the 29th, 30th or 31st now carries the day in its rule (`pinMonthDay`). Items created before this keep their current day: edit the date once to fix one.
- **A snooze outlived a new date.** Editing an item's date left an earlier snooze in place, so the reminder for the new time stayed silent until the snooze ran out. A new date now ends the snooze, as moving it by chat already did.
- **Reminders kept a person's old name** after a rename ("Em's birthday in 7 days"). Renaming now rebuilds that person's date reminders and item reminders.
- **Fahrenheit and 12-hour times, everywhere.** The weather suggestion said "lows average 3°C" to a US user while the morning message used °F, and the summary and event heads-ups wrote "15:00" while cards wrote "3:00 PM". One rule now (`core/units.ts`): US style when the currency is USD (the default), metric and 24h otherwise. The assistant gets the day's weather already in the user's unit. In the app, item dates use the phone's own locale ("Fri, Dec 11, 3:00 PM"), like the plan and calendar screens already did, instead of British formats.
- **Editing "When" dropped the time.** Changing only the day of a timed item turned it into an all-day one, and a typed time was read in the phone's zone instead of the zone Muninn is set to. The time is kept and read in Muninn's zone.
- **Smaller ones:** a summary backlog of more than 100 messages could never be marked done (D1 takes 100 values per statement) and was paid for again on every turn, now done in chunks; hourly housekeeping failing no longer skips calendar sync and search upkeep in that run; a question asked while search is down gets an answer instead of an error; a row no longer stays ticked after a failed or undone "done", or when a repeating item rolls on; a voice recording is no longer cut by the previous recording's one-minute timer; a saved link that is not a web address no longer breaks the item screen; a screen that fails to draw shows "Reload Muninn" instead of a blank page (not unit-tested: app-only); a malformed passkey id returns 400, not 500.
- **Docs:** the password comment said 12+ characters (the rule is 8+, mixed); ARCHITECTURE said pushes carry no item text (they do by default, end-to-end encrypted, with a switch).
- **Left as they are, on purpose:** seasonal rules of thumb in Celsius thresholds (winter tires at 7°C) are a product choice; receipt photos still need the R2 bucket; the reply to a resent message is found by order, not by a link to its message (fine for one user). Still open from the 2026-12-04 audit: single user, App Store requirements.
- **Cost:** none. No new model calls; two fixes remove wasted ones (the duplicate parse, the repeated summary).
## 2026-12-10: feels like an app, not a web page

- **Asked by the user:** no zooming and no moving the page around like a web page does; it needs to feel like an app.
- **No zoom:** the viewport forbids it (`maximum-scale=1, user-scalable=no`), `touch-action: pan-x pan-y` on the page turns off pinch and double-tap zoom, and since some iOS versions ignore `user-scalable=no`, `appfeel.ts` also cancels WebKit's pinch gestures and two-finger moves. Every text field stays at 16px or more, so iOS never zooms in on focus (a test checks it).
- **The page never moves:** the document no longer scrolls. Only `.scroller` (everything between the top bar and the tab bar) does, with its own iOS bounce at the ends, and nothing can slide sideways. The top bar is part of the frame now instead of sticky; the large title still scrolls away with the content, as on iOS. The window going back to 0 after the keyboard closes keeps the tab bar on the bottom.
- **Navigation like a native stack:** a screen you open starts at the top; going back lands where you were; each tab keeps its place; tapping the tab you are on scrolls it to the top.
- **No web gestures on the interface:** long-press no longer selects labels and buttons or pops up link previews. Text you would copy (fields, chat replies, notes, codes) is still selectable. Open sheets hold the screen behind them still (a counted lock, so nested sheets release in order). The chat scrolls its own panel to the newest message instead of `scrollIntoView`, which could shift the frame behind it.
- **Still zoomable on purpose:** a photo or receipt opens in its own viewer (unchanged), where pinch works.
- **Cost:** none.

## 2026-12-08: move anything to any day by saying it

- **Asked by the user:** when he says in a conversation that a date changed, it should update; he picked "yes, any date, at once with Undo" over asking for a tap each time.
- **Before:** the chat could only mark an item done or snooze it by a fixed amount (an hour, this evening, tomorrow, next week). "The dentist moved to Friday at 3" was added to the item's notes and its date stayed, so reminders, the plan and suggestions kept the old day. People's dates (remember) and Google Calendar events (move_event) already worked.
- **Chat:** a new `move_item` tool takes the item id, the new day (YYYY-MM-DD, resolved from <context>'s date and weekday, like add_to_calendar) and an optional time. Code checks the id was shown to the model, the item is open, the day is real, not past and within 3 years. It runs at once (it becomes a tap to confirm, like every write, when untrusted calendar text is in view). The card reads "Moved: Dentist to Fri, Dec 18, 3:00 PM" so a wrong day is easy to spot, with Undo for 30 minutes unless the item changed again.
- **Notes:** the parser gets `update_moves` next to `update_done`: when a note says an open item now happens at another time, its `when` becomes the item's new time and the note is still kept on the item. A progress note that merely mentions a date doesn't move anything. Undo of the note puts the old time back.
- **One path for both** (`moveItem` in `routes/items.ts`): new window and time, snooze cleared, reminders reset so they fire at the new time, category triggers resynced, a `move` event logged. The data change counter (migration 0011) makes the summary, suggestions and plan follow at once.
- **Cost:** none; no extra model call. The parse schema grew by one boolean (checked by check:ai before deploy).

## 2026-12-07: suggestion wording never keeps an old count

- **Asked by the user:** the day plan still said Christmas is 22 days away on Dec 7 (it is 18). Updates like this must happen on their own and be exact.
- **Cause:** a tip's natural wording (one small AI call) was written once, when the tip was new, and kept for the tip's whole life. The tip's own text is rebuilt from the data every refresh ("in 18 days"), but the plan, Today's cards, the chat and the morning message show the wording first, so Dec 3's "22 days away" stayed.
- **Fix:** on every refresh, a tip's wording is dropped when the tip's text changed since, or when the wording doesn't carry exactly the tip's current numbers and names (`wordingStale` in `worker/advice.ts`). Until it is written again the card shows the code's own text, which is always current. The faithfulness check now works both ways: a wording with a number the tip doesn't have is rejected too.
- **Rewording follows:** every planner run (not only the first of the day) rewords new tips and tips whose wording was dropped, in the same small call, only when there are any.
- **Cost:** a countdown changes once a day, so at most one extra small call a day for it.

## 2026-12-07: suggestions and the summary keep up with every change

- **Asked by the user:** after a change or a new entry, the suggestions and the summary still didn't update when they should. Muninn has to be extremely smart: a life assistant for everything.
- **What was still stale after #32 and #33:**
  - **The calendar sync spent the planner's reruns.** The fingerprint included each calendar's `synced_at`, which moves on every sync even when nothing changed. Every 90 minutes the planner reran on that noise, so its 4 runs a day were usually gone by midday and a real change in the afternoon never reached the suggestions.
  - **Some edits didn't count as changes.** Editing a fact's value (what she likes) or a person's name or relation keeps no timestamp, so the fingerprint didn't move.
  - **Yesterday's suggestions outlived midnight** by up to 6 hours: the date wasn't part of the fingerprint.
  - **A planner suggestion stayed after you did the thing.** Its card lasted until the next plan even when the task it was built on was done.
  - **The summary only looked at today,** so a birthday added for Saturday changed nothing in it.
- **A change counter kept by the database** (migration 0011): `data_rev` is bumped by triggers on every insert, delete and meaningful update of items, facts, people, things and calendar events. Bookkeeping columns (a reminder marked sent, a calendar heads-up, Google's event id) don't count. Every write path is covered, including ones added later. The fingerprint (`worker/lib/datarev.ts`) is now that counter, the local date, the settings that change suggestions (holidays, home location, time zone) and the day's forecast. Tested on local D1 with wrangler.
- **Stale planner cards go at once:** a planner suggestion or idea is shown only while every task it cites is still open and every fact it cites still active (`citesStand` in `core/planner.ts`). The code suggestions already followed the data.
- **The planner keeps up, paced by the budget:** again 10 minutes after its last run when the data changed, up to 12 times a day, 6 AM to 11 PM, and again when the plan is 5 hours old (so "this morning" isn't still the advice at 3 PM). Past half the month's AI budget it slows to every 90 minutes and 4 a day; past 70% it stops, as before, and now it checks before trying. Each run is about a cent.
- **The app shows it's catching up:** the brief returns `updating` while the plan is behind the data; Today shows "Updating your suggestions with your latest changes…" and checks again every minute while on screen (at most 25 minutes) until the new plan lands.
- **The summary looks ahead:** people's dates in the next 3 days ("Lauren's birthday tomorrow", "Mom's birthday on Thursday") are part of its input, so adding one rewrites it. Its daily cap went from 40 to 80 rewrites (Haiku, a fraction of a cent each) since it now changes more often.
- **Cost:** typical days add a few planner runs, about $1 to $2 a month; the most it can add is 12 runs a day (about $3.60 a month) and only while under half the budget.

## 2026-12-03: updates reach the phone, and a polish pass

- **Asked by the user:** the summary still didn't update after the last release, suggestions showed unfinished sentences, and the app needed a polish.
- **The phone kept running the old version.** The installed app stays alive in the app switcher and almost never navigates, so the browser rarely checked for a new service worker; when one did take over, the open page kept the old code. `app/src/update.ts` now checks on every return to the app and every 30 minutes, and reloads once when a new version takes over (after you stop typing, if you are). Settings shows the version (commit and build time) at the bottom, to tell at a glance.
- **Cut-off text.** The planner's suggestions were cut at a fixed length in the middle of a word, and its schema never told the model the limits. The schema now gives each field a length, and `fit()` (`worker/core/text.ts`) cuts anything still too long at the last full sentence, or at a word with an ellipsis. The summary line and suggestion pushes use it too.
- **Suggestions stack instead of scrolling sideways.** The side-scroller always showed the next card half off the screen, which read as broken sentences. Now they are full width: the first one open, the others showing their title and first step until tapped.
- **Smaller fixes:** the "0 today" line under the summary only shows when there is something to count ("3 due today", "1 overdue"); errand suggestions keep a store's own name ("2 errands at Target", "at Home Depot") and say "the pharmacy" for a kind of place, instead of "2 things need a target".

## 2026-12-03: everything follows the data

- **Asked by the user:** after changing things in the app, the summary didn't update. "Everything should update all the time."
- **Why it lagged:** the summary line only looked at today's and overdue tasks and stopped rewriting after 6 changes a day; suggestions were recomputed only every 6 hours; the planner ran once a morning; and closing an item, a Life form or a person screen didn't refresh Today.
- **A data fingerprint** (`worker/lib/datarev.ts`): one query over items, facts, people, things and calendar syncs, no decryption. Suggestions are recomputed (by code, free) whenever it moves, and at least every 6 hours as before.
- **The planner runs again** when the fingerprint moved since its last run, at most every 90 minutes and 4 times a day (6:00 to 22:00), still on the AI budget guard. Estimated extra cost: under $1 a month.
- **The summary reads the whole day:** today's and overdue items, birthdays and other dates today, holidays, how many calendar events and when the first starts (never their titles), what's done today, and the top suggestion. Any change to that rewrites it on the next look, up to 40 times a day (Haiku, a fraction of a cent each); past that, or without AI, a summary written by code from the same data.
- **The app refreshes itself:** every successful change (any write except sign-in, push setup, marking notifications seen and voice) raises one `muninn:changed` event per burst; Today reloads the summary, plan card, suggestions and list. Leaving any detail screen reloads them too, and while the app is open it refreshes every 5 minutes.

## 2026-12-03: Muninn talks first

- **Asked by the user:** Muninn should start the conversation, like an assistant, instead of waiting to be asked.
- **Three messages, written by code into the chat** (`worker/core/talk.ts` builds the words, `worker/talk.ts` decides when; no model call, so no cost and nothing invented):
  - **Morning** (from the brief time, once a day): the day's plan in order (from the day planner), what didn't fit with an offer to move it, the best suggestion and its first step, then "Want me to change anything?". No extra push: the morning brief is the morning push. If the message lists calendar events it is stored as untrusted, so writes in the next turns wait for a tap, as with `get_calendar`.
  - **Evening check-in** (from the evening hour, once a day): what was due today and is still open, and what tomorrow starts with (never a calendar event's text). Pushed.
  - **Follow-up** (90 minutes to 6 hours after an appointment or event the user saved): how did it go, anything to follow up. Once per item, at most two a day, not in quiet hours. Pushed.
- **Pushes** go through the same gates as reminders: a device and keys, the failure back-off, quiet hours, the daily cap (`talk_*` push_sent events count toward it). Without titles in notifications they say only "I wrote you a message". Tapping one opens the chat (`/?view=chat`); so does the item in What's new.
- **The conversation can now open with Muninn.** A window that holds the whole conversation keeps a leading assistant message (a cut-off window still opens with the user); the model then sees "[Muninn wrote first.]" before it, and consecutive turns by the same side are joined, so the history always alternates.
- **Setting:** "Muninn writes first" (`talk_first`, on by default) in Settings → Notifications.

## 2026-12-03: acting in Google Calendar

- **Asked by the user:** Muninn should act, not only remind: add and move calendar events.
- **Opt-in per account.** Settings → Calendar → Allow adding events relinks the account with the extra scope `calendar.events` (sensitive, no security audit; Google verification needed before other people use it, see README). `google_accounts.can_write` records whether it was granted. Read-only accounts stay read-only.
- **Only from the chat, only when asked, always confirmed.** Tools `add_to_calendar` (title, day, time or all-day, length) and `move_event` (an event id from `get_calendar` or `plan_day`, new day and time, length kept; all-day events move by whole days). Both are in `ALWAYS_CONFIRM`: they are stored as proposals and run only when the user taps Confirm, even with no calendar text in view, because they change something outside Muninn. The prompt-injection guard still applies on top.
- **Undo for 30 minutes:** an added event is deleted at Google; a moved one is put back at its old times. Already gone at Google counts as undone.
- **Where events go:** the primary calendar of the first linked account that allowed adding events. Moves go to the event's own calendar; Google's 403 (a calendar you can only read) comes back as a plain message.
- **Migration 0010** (additive): `google_accounts.can_write`, `calendar_events.gid_enc` (Google's event id, encrypted with AAD `calendar_events:<id>:gid`, needed to move an event), and `events_hash` reset once so the next sync fills `gid_enc` for existing rows.
- **check:ai now also sends the chat's strict tools** the way the chat does, since three new tools make the compiled grammar bigger and a refused tool set would break every chat turn.

## 2026-12-03: plans your days, part 2 (weather, durations, weekly review, trips)

- **Asked by the user:** part 2 of day planning, together with calendar actions and Muninn talking first.
- **Weather in the plan.** The daily forecast now also fetches the chance of rain (`precipitation_probability_max`, still Open-Meteo, still opt-in, still coordinates rounded to about 1 km). A plan shows the day's low, high and rain; with rain at 60% or more and an errand run, it says to take an umbrella. Units follow the phone's region (°F in the US).
- **How long things take** is estimated by code from the kind and wording: calls, bookings, payments and orders 15 minutes; chores, repairs, cooking and workouts 60; appointments 60; the rest 30. Used for both timed items and tasks being fitted.
- **Sunday weekly review:** on Sundays the plan holds 20 minutes from 17:00 for the review screen.
- **Trips** (`worker/core/trips.ts`, pure): an open item that reads like travel ("Flight to Denver Friday", "Trip to Austin") or a calendar event whose title does, in the next two weeks. Calendar titles are only matched against words; the suggestion says "Your trip", never the event's text. Within 7 days it becomes a `trip_prep` suggestion with steps counted back from the first day: a packing list (days from the event's span, ID or boarding pass when flying, a warm layer when it is cold at home, a laundry bag for long trips), laundry and prescriptions and pets, check-in and charging the day before, leaving on the day.

## 2026-12-03: plans your days

- **Asked by the user:** Muninn should plan days, not only list tasks ("plan my Saturday"), as the first of the assistant features he picked (then calendar and email, then talking first).
- **A plan is code, not a model call** (`worker/core/dayplan.ts`, pure): calendar events and items with a clock time stay where they are; then overdue tasks, tasks due that day, one errand run per kind of store (tasks with a place hint, grouped like the errand tip; 15 minutes of travel plus 15 per stop, only between 9:00 and 20:00) and at most 3 anytime tasks are fitted into the free time on a 15 minute grid. What does not fit is listed as "Didn't fit". So a plan is the same every time it is asked for, is instant and costs nothing.
- **The planned day** runs from the start hour setting (default 9:00) to the start of quiet hours (default 22:00); for today, nothing is placed before now. Today up to 14 days ahead. A "this week" task can be pulled into any day of its window; notes and snoozed items stay out; tasks with no date fill free time only.
- **Where it shows:** "Your day" on Today (what is left, Full plan, Tomorrow), a plan screen with a strip of the next 8 days (`#/plan/<date>`), "Plan this day" under the month calendar, and the chat tool `plan_day`, so "plan my Saturday" is answered from the same plan. `GET /api/plan?date=`.
- **Security:** calendar event titles in a plan are third party text: `plan_day` returns them sanitised and marked untrusted, and reading them puts the turn in confirm mode, as `get_calendar` does. The plan itself never moves or creates anything.
- **Next:** travel and packing, then acting in Google Calendar (create and move events, confirmed with a tap).

## 2026-12-03: an assistant that plans, not a to-do list

- **Asked by the user:** "For the birthday it should have suggested a cake in the morning", "it feels like an AI to-do list", and "not only for birthdays, I want everything". Why it happened: the birthday rule only ever talked about gifts (even on the day itself), was a single tip for the whole three weeks (so "Got it" on day 12 hid the morning-of plan), ignored birthdays that live only on a linked calendar, and the one daily push went out at 12:30, too late for a morning cake. The chat had no list of upcoming dates and no instruction to anticipate.
- **Every suggestion now has concrete steps with when** (`Tip.steps`, stored inside the encrypted tip content, no migration). The Today card shows them as a short checklist ("This morning: wake Emma with candles on the chocolate cake"; "By Sun 6 Dec: get the Lego set, order online so it arrives").
- **Occasion playbooks** (`worker/core/occasions.ts`, pure): birthdays and anniversaries are planned by phase (plan 8 to 21 days out, prep 3 to 7, eve 1 to 2, the day), each phase its own tip, and by how close the person is: household (cake in their favourite flavour, decorations the night before, breakfast in bed, dinner with their favourite food), family (a card mailed in time, a call with the kids on the day), friends (a message, a drink), colleagues (a message, no gift). Milestone ages get a bigger plan. Facts are read by key: likes, favourite cake/food/restaurant/flowers, allergies and diets (added as "mind allergies: nuts" on anything edible), saved gift ideas.
- **Holidays that involve your people:** Mother's/Father's Day (the kids make breakfast for their mother; call your own), Valentine's (book early), Christmas (order saved gifts, ask about the rest, mail cards), Halloween, Thanksgiving, Easter, New Year's Eve. The holiday setting is respected.
- **Appointments and events the day before:** questions and documents for a doctor, what to bring for an event.
- **Birthdays on a linked calendar** count when the event title names a person Muninn knows. Only the person's id and the date come out of that match: calendar text (written by other people) never reaches a suggestion or the model.
- **The daily planner** (`worker/core/planner.ts`, `planDay` in `worker/ai.ts`): from 6 AM, once a day (caught up if missed), one call on `ADVICE_MODEL` reads your people and their facts, the next 14 days, open items, the code-built suggestions and what you dismissed lately, and returns personal ideas for existing suggestions plus up to 4 new ones. Code checks everything: each must cite ids it was shown, a person must be known, dates must fall in the next 3 weeks, links are dropped, text is trimmed and stripped of control characters and angle brackets. "Why?" lines are written by code from the cited ids, never by the model. Stored encrypted as `plan:YYYY-MM-DD` (3 days). Setting `planner_ai` (on by default). It skips the day once 70% of the monthly AI budget is spent, so captures keep working. Estimated cost about $1 a month.
- **Morning brief leads with today's suggestion** ("Emma's birthday is today (turns 8). This morning: wake Emma with candles on the cake and sing") and marks it pushed, so the 12:30 nudge picks something else.
- **Chat anticipates:** the context pack now has the next 14 days' dates and holidays and each suggestion's steps; the system prompt tells the assistant to offer one or two concrete, timely actions grounded in what it knows, and not on every reply.
- **Tests:** occasion playbooks, holidays, calendar matching (including that "Al" never matches "Alice"), planner validation, the cron path with a stubbed API (planned once, made-up people and ids dropped, budget guard). Two engine tests that depended on the real clock now pin it.

## 2026-11-30: "What's new" behind the badge

- **Asked by the user:** the icon badge appeared, but nothing in the app said what was new. Now every notification that reaches a device is kept for 30 days as an `events` row of type `notice` (title, body and link encrypted, no migration). A bell in the top bar shows the unread count and opens "What's new", newest first. Tapping one opens its item or tab.
- **Badge = unread notifications** (it used to be today's plus overdue items, which had no visible counterpart). `pushToDevices` sets it on each push (unread + 1). Opening the list stores one watermark (`inbox_seen_at`) and clears the badge. Test pushes aren't kept. Stored links are same-origin paths only.

## 2026-11-30: a real conversation

- **Asked by the user:** talk to Muninn like an assistant, with memory, instead of each line being a separate task, and have that make the whole app smarter. Cost accepted: about $1 to 3 a month. **Chosen by the user:** the box at the bottom becomes the chat (not a separate tab).
- **How a turn works** (`worker/chat.ts`): the model (`PARSE_MODEL`, Haiku) sees a running summary, the last 12 messages (8,000 characters at most), and a context pack built by code: the time, facts and preferences about you and your people, observed habits, overdue/today/next-7-days items, notes related to the message (by embedding), today's suggestions, and only the *count* of calendar events. Tools: `search_notes`, `get_calendar` (14 days max), `save_note` (runs the existing capture parser, with references like "it" resolved by the model first), `update_item` (done or snooze, only ids it was shown), `remember` (facts; preferences use `pref_*` keys), `ask_advisor` (the existing Sonnet advice with its reasons), `reply`. At most 5 model calls and 4 writes per message.
- **Cost:** system prompt and tools are fixed and cached (cache reads are 0.1x); usage logging now counts cache reads and writes. Saving usually takes one chat call plus the parser call. Older messages are folded into the summary in batches of 6 by one small call after the reply. The monthly budget cap still stops everything.
- **Prompt injection:** calendar events are the one source of text written by other people. They only reach the model through `get_calendar`, sanitised and marked untrusted. While a turn that read them is in the window, writes become **proposals** with Confirm/Skip, stored in `chat_actions` and claimed atomically on confirm (24 h expiry). The summary never includes replies from such turns. Every write is recorded with an undo (30 minutes; a saved item is dropped, not deleted). `remember` refuses password/PIN/card-like keys and values. Replies are plain text in the app.
- **Smarter elsewhere:** the morning brief reads your `pref_*` preferences (and its cache key includes them); advice is told to respect them; the capture parser already sees all fact keys.
- **Offline:** if the chat can't be reached, the message is queued as a note through the old capture path, as before.
- **Migration 0008** (additive): `chat_messages` (encrypted text and metadata, client_id for idempotency, untrusted and summarized flags) and `chat_actions`. Both are in the weekly backup; the decrypted export includes the conversation and summary. Summarized messages are deleted after 180 days.

## 2026-11-29: notifications as one switch

- **Asked by the user:** "an on or off switch just like every app" instead of subscribing. Settings → Notifications is now one switch per device. On: asks the phone's permission (unavoidable, once), subscribes, saves, sends a test. Off: unsubscribes and remembers it (localStorage), so nothing turns it back on by itself.
- **Self-healing on launch:** when notifications were allowed here and not switched off, but the subscription was dropped (Apple 410, push key changed, server removed it), the app makes a new one without asking. The Today banner only shows what is left after that.
- **Security trade-off:** subscribing still needs a fresh Face ID/password check, but only the first time per browser. That call sets `muninn_push`, an HttpOnly, Secure, SameSite=Strict cookie scoped to `/api/push` (random id + HMAC under DATA_KEY, 400 days). With it, the same browser may subscribe again without the check. A stolen session cookie alone still can't add a new browser.

## 2026-11-29: proactive notifications

- **Why:** the user said Muninn sent no notifications and didn't act like an assistant. The push code worked, but (1) the app never told you when a phone wasn't subscribed, was subscribed with an old key, or had been dropped by Apple, so failures were silent; (2) only dated tasks were ever pushed: the brief was skipped on days with no task even with a birthday coming or meetings booked, suggestions (tips) were only visible in the app, and calendar events never notified.
- **Daily schedule (defaults, all in Settings):** morning brief at 07:00 (tasks, today's events with the first start time, important dates in the next 3 days); reminders as before; one **daily suggestion** at 12:30 (the best tip scoring >= 50 after feedback weighting, each tip pushed at most once, `tips.pushed_at`); a **heads-up 15 minutes before each timed Google Calendar event** (once per start time, `calendar_events.notified_start`; skipped, not delayed, in quiet hours; not counted toward the cap); weekly review Sunday 18:00. Quiet hours 22:00 to 07:00. Daily cap default raised from 3 to 5.
- **Diagnostics:** each push records the device's error in words (`push_subscriptions.last_error`, `fail_count`); a 404/410 removal is kept as a `push_gone` event. `/api/health` checks that VAPID_PRIVATE_KEY belongs to VAPID_PUBLIC_KEY (sign + verify) and reports a failing or removed device. `POST /api/push/check` lets a browser ask whether its own subscription is known (needs its auth secret, read-only, no fresh sign-in), so Today shows a banner with a one-tap fix when this phone isn't getting notifications. Re-enabling replaces a subscription made with an old key. CI warns when a required Worker secret (DATA_KEY, VAPID_PRIVATE_KEY, ANTHROPIC_API_KEY) is missing.
- **Migration 0006** (additive): the columns above. Settings keys `tips_push`, `nudge_time`, `event_lead_min` (0, 5, 10, 15, 30 or 60).

## 2026-11-27: deploy on push to main
- The CI `deploy` job is the normal way to ship: push to `main` → tests → `check:ai` (key from a GitHub secret, still required) → live config check → D1 migrations → `wrangler deploy`. Setup in docs/DEPLOY.md, phone only.
- New `scripts/check-live-config.mjs`: `wrangler deploy` replaces every binding and plain var, so a missing repository variable would silently unbind R2 or change the push key. The job now reads the live Worker's bindings first and stops on a dropped or repointed binding or a VAPID change (override: `ALLOW_CONFIG_DRIFT=true` for one run).
- Actions pinned to commit SHAs; one deploy at a time (`concurrency`); `workflow_dispatch` for a redeploy. Dropped `environment: production`: environments in private repos need a paid GitHub plan, and the secrets are repository secrets.

## 2026-11-26: Google Calendar, read-only

- **Chosen by the user:** Google sign-in, read-only (over two-way sync or pasted secret iCal links). Scopes are `calendar.calendarlist.readonly` + `calendar.events.readonly` + `openid email`, narrower than `calendar.readonly` (no ACLs or settings).
- **OAuth runs in the Worker** (authorization code + PKCE S256, client secret). The session cookie is SameSite=Strict, so it is not sent on Google's cross-site redirect to `/api/google/callback`; instead `POST /api/google/connect` (signed in, Origin-checked) stores a random `state` (hashed key, encrypted verifier, 10 minutes, deleted on first read). A replayed or forged callback finds no state.
- **Migration 0005**: `google_accounts` (account recognised by HMAC of Google's `sub`), `google_calendars` (HMAC of account + calendar id), `calendar_events` (etag per event). Tokens, emails, calendar ids/names, titles and locations are encrypted.
- **Sync writes only changes**: a hash of the calendar's etags skips unchanged calendars entirely; otherwise only new/changed events are upserted and missing ones deleted. This keeps D1 writes far below the free 100k/day. Window: 31 days back, 183 ahead, `singleEvents=true`; cancelled events and ones you declined are dropped. The cron spends at most 8 Google calls per run, oldest calendar first, so subrequests stay within the free plan's 50.
- **`invalid_grant` marks the account revoked** (shown in Settings with "Link again") and it is not retried.
- Backups include accounts and calendars (so a restore keeps the link) but not events; restored calendars are marked unsynced so they refetch.

## 2026-11-26: holidays, daily summary, calendar view

- **Holidays are computed, not fetched** (`worker/core/holidays.ts`): the 11 US federal holidays with the 5 U.S.C. 6103 observed-day rule (Saturday to Friday, Sunday to Monday, so New Year's Day on a Saturday is observed on 31 December), plus notable days (Easter by the Meeus/Jones/Butcher algorithm, Mother's/Father's Day, Halloween, Election Day in even years, Black Friday, Tax Day moved off weekends and Emancipation Day). Clock changes are found by comparing the zone's UTC offset day to day, so they are right for any zone. Setting `holidays`: `all` (default), `federal`, `off`. No network, no list to update each year.
- **The daily summary headline is code, not AI** ("Today is Thursday, November 26. Happy Thanksgiving!"). `GET /api/brief` gains `day`: headline, today's holidays/dates/events, and holidays and important dates in the next 7 days. The AI line is unchanged and its cache key too. The morning brief push uses the holiday greeting as its title.
- **`GET /api/calendar?from&to`** (inclusive, at most 62 days) returns holidays, important dates (birthdays repeat yearly, never before the birth year), dated items (open and done) and, later, linked calendar events. An item with a multi-day window is shown once, on its last day, as "by", not on every day of the range.
- **The Upcoming tab is now Calendar**, with Month and Upcoming (the old list) views; the choice is remembered on the device.

## 2026-11-24: life features, proactive tips, iPhone UI

All 12 roadmap features plus proactive and pattern-based advice. Migration `0002_life.sql` is additive (new columns, indexes, a `tips` table).

- **Code computes, the model only reads language.** Dates, recurrence, money, triggers, streaks, clustering and tip selection are pure functions in `worker/core/` with unit tests. The parser only fills `subtype`, `attrs`, `thing` and `recurrence`; `coerceAttrs` validates every value (http(s) URLs only, phone numbers sanitised, money parsed to minor units).
- **Triggers are the single reminder engine.** Birthdays (-14 days and on the day), anniversaries, document expiries, warranty end, cert expiry (90/30 days), service due, booster due (tetanus +10 years), debt nudges. A conditional `UPDATE` claims each firing so two cron runs cannot fire it twice; missed firings catch up once, and "before" reminders whose date has passed are skipped. `require_open` closes a trigger when its source item is done (a settled debt stops nagging). A newer service record replaces the older one's "service due".
- **Recurring items roll forward on done** (RRULE subset: yearly, monthly, weekly with BYDAY, BYMONTHDAY incl. -1, UNTIL). The 31st clamps to month end, 29 Feb to 28 Feb.
- **Tips are rules, not model output.** 11 rules (upcoming date with gift ideas, stale kid sizes, warranty ending, ageing debt, errand batching, overdue pile, follow-ups, study streak and CPE pace, weather-driven seasonal work, snooze habit). Each tip carries `because` lines built by code from your own data. Feedback uses a Beta prior (acted+2)/(acted+dismissed+3); a rule dismissed 3 times and never acted on is muted. At most 3 tips, shown in Today and the brief, never as extra pushes.
- **Optional AI wording for tips** (`tips_ai`, off by default). The reworded text is accepted only if it keeps every number and name, adds no link and stays under 320 characters; otherwise the code text is used.
- **Weather is opt-in** (Open-Meteo, no key). Only your home coordinates rounded to 2 decimals (about 1 km) leave the Worker, once a day. `Permissions-Policy` now allows `geolocation=(self)` for the "Use my location" button.
- **Ideas digest** clusters ideas by cosine similarity (leader clustering, threshold 0.78) with no model call; pushed Sunday 18:00 within the daily cap and quiet hours.
- **`PATCH /api/life/items/:id` replaces `attrs` whole**, it does not merge. The UI always sends the full form.
- **Tips, triggers and attrs are encrypted** with AES-GCM and AAD `table:id:column`, like the rest. Export is version 2 and includes triggers and tips.
- **iPhone 15 Pro Max UI.** Dark-first design, safe areas (`viewport-fit=cover`), floating glass tab bar and a composer docked above it in thumb reach, bottom sheets instead of dialogs, haptics where supported, custom icon set. New raven-on-moon app icon rendered to every apple-touch size plus startup images (`scripts/render-icons.mjs`).
- **One PR instead of several.** This build could only push to one branch, so the work is one PR in ordered commits (engine, wiring, advice, UI).
- **Tests:** 176, including integration tests running the real migrations on `node:sqlite` (`test/d1-shim.ts`).

## 2026-11-23: v1 first build

- **Username + password instead of a passphrase** (asked by the user). Policy: 8+ characters with an uppercase letter, a lowercase letter, a number and a symbol, plus a built-in blocklist of common passwords and sequences (`worker/core/password.ts`). The verifier is HMAC over username + password. An install set up with the old passphrase is upgraded on first login: the user picks a username and signs in with the old passphrase as the password. Trade-off noted for the user: with a fast (non-PBKDF2) verifier, an 8-character password is guessable offline by someone holding both a D1 export and the Worker secret; online guessing is stopped by the rate limits. Passkeys stay the main login.

Built from the v1 spec (Claude Doc "Muninn v1 Spec"). Decisions made while building, newest first:

- **Advice uses Sonnet 5.5** (`ADVICE_MODEL`), parsing, recall and the brief use Haiku 5.5 (`PARSE_MODEL`). If Sonnet declines, the call retries once on Haiku. Health, finance and legal answers get a fixed disclaimer added by code.
- **AI usage log with cost.** Every model call writes a `model_usage` event with job, model, tokens and estimated USD (prices in `worker/core/costs.ts`). `GET /api/usage?month=YYYY-MM` and the Settings screen show per-feature totals.
- **Schema ready for later features** without table rebuilds: no CHECK on `items.kind`, plus `subtype`, encrypted `attrs`, `things`, `places`, `links`, `triggers`, and dated facts. See ROADMAP.md.
- **Password verifier is HMAC-SHA-256 with a key derived from `DATA_KEY`, not PBKDF2-600k.** The spec asked for PBKDF2 at 600,000 iterations. Workers' WebCrypto refuses PBKDF2 above 100,000 iterations, and the free plan allows about 10 ms of CPU per request, so a slow hash would fail. Compensating controls: the verifier is useless without the Worker secret (a D1 leak alone does not allow offline guessing), and login is limited to 5 attempts per IP and 20 in total per 15 minutes. Passkeys remain the main login.
- **Rate limiting in D1** instead of the rate-limiting binding: the binding only supports 10 or 60 second windows, the spec wants 15 minutes. A global cap was added so rotating IPs does not help.
- **Search falls back to D1.** Vectorize is optional. Vectors are always also stored in D1 (`capture_vectors`), so the index can be rebuilt or switched without re-embedding. Brute-force cosine scans at most the latest 3,000.
- **Three extra tables for auth** (`sessions`, `passkeys`, `auth_attempts`) beside the spec's eight, so auth state is easy to audit.
- **`captures.parse_json` became `parse_enc`.** The model output repeats the note text, so it is encrypted like the rest.
- **One input box for telling and asking.** The parser decides capture, recall or advice in one call.
- **Model failure never loses a capture.** If the parse call fails, the raw note is saved as a `note` with confidence 0, ready to fix.
- **Reminders are grouped.** All reminders due in one cron run go out as one push, and the morning brief absorbs reminders due at the same time, so the daily cap (3) is rarely hit.
- **Push endpoints are allow-listed** (Apple, Google, Mozilla, Microsoft push hosts) so a stored endpoint cannot make the Worker call arbitrary URLs.
- **Linter:** oxlint's React-compiler rules `purity` and `set-state-in-effect` are off: they flag `new Date()` in render and async setState in effects, which this app does on purpose.

### Open questions answered with defaults (change any of them)
| Question | Default in v1 | Where to change |
|---|---|---|
| Capture language | English only (`bge-base-en-v1.5`, `en-US` speech) | `EMBED_MODEL` in wrangler.jsonc + re-embed; `sr.lang` in `app/src/capture.tsx` |
| Vectorize free? | Not assumed; D1 fallback | Uncomment the binding |
| Who can capture | Only you | Later (ROADMAP) |
| Quiet hours | 22:00 to 07:00, max 3 pushes a day | Settings screen |
| Raw note retention | Kept indefinitely | Later: purge job |
| iOS target | 16.4+ (web push needs it, installed app only) | n/a |

### Not done yet in v1
- Restore from a backup is not built (export and the weekly encrypted R2 backup are). The spec wants restore tested before v1 is called done.
- Weekly review: v1.1. (Observed patterns and trigger evaluation shipped 2026-11-24.)
