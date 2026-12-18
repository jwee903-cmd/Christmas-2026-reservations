# Christmas Dinner @ Sea 2026 — Table Reservations

Table reservation tool for Springfield @ Sea Resort & Spa's **Christmas Dinner @ Sea**,
Thursday 24 December 2026 (Santa welcome 17:30, dinner 18:00–22:00, carols 19:00).

Live site: https://jwee903-cmd.github.io/christmas-2026-reservations/
*(Pages takes a minute or two to go live after the first push, then updates automatically on every push to `main`.)*

## What it does

- **Table Plan** — the Christmas Dinner @ Sea floor plan with a clickable hotspot on each of
  the 16 tables (1–8 at the AQUA Bar Terrace, S1–S8 at the Buffet Terrace, 4 seats each).
  Click an open table to reserve it, or a reserved one to view/edit/unassign it.
- **Reservations** — the guest register: Package (Australian Ribeye ฿1,999 / Salmon Steak
  ฿1,599 / Festive Salad Bar ฿999), Adults, Children >5yrs (50% price), Early Bird 15%,
  Discount %, Payment Status, and auto-calculated Gross/Discount/Net/Deposit/Balance THB.
  Search, Export CSV, Print / Save as PDF.
- **Admin** — approve or decline new staff sign-ups, remove staff access (admin accounts only).

Data lives in Firestore and syncs across every device/browser signed in — there is no
separate copy per device. This site is **separate from the claude.ai artifact version** of
the same tool: they use different databases, so bookings made on one do not appear on the
other. Use this GitHub Pages site as the one live copy if you want staff on different
devices to see the same bookings in real time.

## Signing in

- **Staff**: open the site → "Create an account" → enter email + password. Your account
  then needs an admin to approve it ("Waiting for approval" screen, checks automatically).
- **Admin**: signs in directly with the admin email set up below — no approval needed, and
  gets an extra "Admin" tab to approve/decline/remove staff.

## One-time setup (for whoever maintains this repo)

This site needs its own Firebase project (Firestore + Email/Password sign-in) — it is not
shared with any other tool/event, so bookings here never mix with another project's data.

1. **Firebase console** → create a new project (Spark/free plan, no Google Analytics needed).
2. **Firestore Database** → Create database → Production mode → location `asia-southeast1`
   (Singapore, closest to Thailand).
3. **Firestore → Rules** → paste the contents of [`firestore.rules`](./firestore.rules)
   (already has the admin email baked in) → Publish.
4. **Authentication → Sign-in method** → enable **Email/Password**.
5. **Authentication → Users → Add user** → create the admin account with the admin email
   and a password.
6. **Project settings → General → Your apps → Add app (web)** → register the app → copy the
   `apiKey` and `projectId` it gives you.
7. Edit [`firebase-config.js`](./firebase-config.js) in this repo and fill in `projectId` and
   `apiKey` (commit + push).
8. **Settings → Pages** (on GitHub, not Firebase) → Source: Deploy from branch → Branch:
   `main` / `(root)` → Save. The site goes live at the URL above within a couple of minutes.

The Firebase web `apiKey` is not a secret — Firestore's security rules (step 3) are the
real access control, and only the admin email in those rules can approve new staff.

## Files

| File | Purpose |
|---|---|
| `index.html` | The whole page — markup, CSS, floor-plan image (embedded), table/package config |
| `main.js` | All logic: sign-in/sign-up/approval, Firestore reads/writes, rendering, CSV/print |
| `firebase-config.js` | This project's Firebase `projectId`/`apiKey` + the admin email list |
| `firestore.rules` | Security rules to paste into the Firebase console |

To change table positions, seat counts, packages/prices, or styling, edit `index.html`
(the `tableConfig`/`packageConfig` `<script type="text/plain">` blocks and the `<style>`
block) and `main.js`, then commit and push — GitHub Pages redeploys automatically.
