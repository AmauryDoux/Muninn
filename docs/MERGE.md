# Merging Smart Household AI into Muninn

Decided 2026-12-14 by the owner: one app, TypeScript on Cloudflare, with Muninn as the base. Smart Household AI's
C# domain logic (inventory ledger, forecasting, freshness, meals, recipes, smart grocery list, spending, Kroger) is
ported into `worker/core/household/` and its routes, with its xUnit tests translated to vitest first so they act as
the spec. Smart Household AI keeps running until the port matches it, then its data is moved and Render and Neon are
shut down.

Why: both frontends are React 19 + Vite PWAs and both follow "code computes, the model reads language". The backends
differ, and Muninn's already has what the household side lacks on a free host: cron (reminders, forecasts, imports),
web push, one origin with HttpOnly cookies and passkeys, field encryption. Keep the C# design ideas: the append-only
inventory ledger, provider interfaces (stores, AI), idempotent orders with an approval trail, and household scoping
resolved from the session, never from the request.

## Phases
| Phase | What | Status |
|---|---|---|
| 0 | This plan in the repo | done |
| 1 | Households: members, invite links, shared lists; members see nothing personal of the owner's | done (migration 0013) |
| 2 | Port the household core, tests first: ledger, forecaster, replenishment, freshness and shelf life, units and ingredient parsing, recipe ranking and health, aisles and suggestions, shopping math, spending, store catalog | |
| 3 | D1 tables and routes in the shape of the SHA API, cron jobs (TheMealDB import, running-low and use-soon pushes), Kroger client with tokens sealed by DATA_KEY | |
| 4 | One frontend: Inventory, Meals, Recipes, Shopping, Spending, Stores screens in this app | |
| 5 | One assistant: SHA's tools added to the chat, writes through confirm and undo | |
| 6 | One-off Postgres to D1 data move, then retire SHA | |

## Postgres to D1 notes
- jsonb and text[] become JSON text columns.
- `xmin` row versions become an explicit `version` column checked in a conditional UPDATE.
- The Postgres advisory lock (`HouseholdLock.cs`) becomes conditional updates or D1 batches, the way triggers are
  claimed here.
- Free plan CPU is 10 ms a request: forecasts and recipe ranking are precomputed by the cron, or the install moves to
  the $5 paid plan.

## Households (phase 1) in short
- The owner stays the install's one account (`settings.username`); `members` are the other people at home.
- A member signs in with a username and password and reaches only an allow-list of routes
  (`worker/core/household.ts`): today, lists marked shared. New routes are owner-only until added there.
- Personal spaces for members (their own notes and reminders) are not planned yet; that would need every personal
  table scoped by user.
