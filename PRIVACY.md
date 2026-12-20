# Privacy Policy — Tasks

_Last updated: December 20, 2026_

This app is self-hosted: your data lives on the server you (or your
organization) deployed it on. This policy describes what that server can
store, what it sends anywhere, and what you can do about all of it.

## The short version

- **No accounts, no tracking, no analytics.** The app never asks who you
  are, sets no cookies, and collects no usage telemetry.
- **Nothing leaves the server unless you press a button.** There is no
  background reporting, no crash pings, no "anonymous usage data."
- **You own the data.** Export it as JSON at any time; delete it
  permanently with one confirmation.

## What is stored

The server stores only what you create in it:

- Task lists, tasks, subtasks, notes, due dates, priorities, labels, and
  list colors.
- A **display name and an optional photo** for your profile (the chip at
  the bottom of the sidebar). Photos are stored as raw bytes in the same
  database as your tasks, are never sent anywhere, and are deleted along
  with everything else if you wipe the app. Both are optional — the app
  works fully without them.
- The iCal feed (`/calendar.ics`) exposes your dated open tasks to anyone
  who knows the URL. It is read-only and unauthenticated — treat the feed
  URL like a password and don't share it beyond machines you trust.

## What is transmitted, and when

Exactly one feature can transmit anything: **"Report a problem"** in
Settings.

- It does nothing until you fill in the form and press **Send**.
- It sends **only what you type**: the description, optional steps to
  reproduce, and an optional contact email. The server adds a timestamp
  and the browser's user-agent string (which you can inspect in your
  browser's network tools).
- That payload is forwarded to the operator's configured report inbox
  (a webhook URL set at deploy time, not shared with any third party).
  If the operator has not configured delivery, the form tells you so and
  offers an email fallback instead.
- Nothing is stored on the server after you send a report.

There is no diagnostics or analytics code in the app. If an operator
later adds opt-in diagnostics, this policy will be updated first, and the
feature will be off by default.

## Your rights

This app is designed around the rights granted by the GDPR and the
CCPA/CPRA. Because the data is yours and self-hosted, you exercise them
directly in the app:

- **Access / portability (GDPR Art. 15 & 20):** *Settings → Export my
  data* downloads a complete JSON dump — every list, task, label, and
  your profile name and photo.
- **Erasure (GDPR Art. 17):** *Settings → Delete my data* permanently
  erases everything, including your profile name and photo, with no
  recovery path. Type `DELETE` to confirm.
- **Correction (GDPR Art. 16):** edit anything in place; the display name
  and photo are editable under *Settings → Profile*.
- **CCPA/CPRA:** this app does not "sell" or "share" personal information
  (as those terms are defined), and collects none beyond what you
  explicitly create or submit.

Questions or requests the app can't cover: **support@ezefamgroup.com**.

## Changes

Material changes to this policy will be published here (served at
`/privacy`) with an updated date above.
