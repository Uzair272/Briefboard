# Briefboard

A local, multi-user workspace for a small web agency. A request enters a queue, moves through delivery, and contributes to operational metrics when it ships. The client names and initial records are fictional.

[Download the tested v3 source ZIP](https://github.com/Uzair272/Briefboard/raw/refs/heads/main/Briefboard_v3_Direct_Accounts.zip). The ZIP preserves the full source tree and contains no accounts, database, or credentials.

## Run it

Requires Node.js 24 LTS (with the built-in SQLite module). No API key, npm install, paid service, or database setup is needed.

1. Extract the ZIP and open the `Briefboard` folder, the one containing `package.json`.
2. On Windows, press **Alt+D** in that folder's File Explorer address bar, type `powershell`, and press **Enter**.
3. Run these commands one at a time:

```powershell
node --version
node --run test
node --run start
```

Open [http://127.0.0.1:8090](http://127.0.0.1:8090) and leave PowerShell open. `node --run` avoids a Windows PowerShell execution-policy issue that can affect the npm wrapper. Use **Ctrl+C** to stop the app.

At first launch, create your administrator account in the browser with a test email and a unique password of at least 12 characters. There are no default users or passwords. The first run seeds fictional data in `data/briefboard.sqlite` and keeps later changes between runs. To start a separate empty workspace, run:

```powershell
$env:BRIEFBOARD_DB = 'data/empty.sqlite'
$env:BRIEFBOARD_SEED = '0'
node --run start
```

Use a new database filename if you have already run that configuration. These PowerShell variables apply only to that terminal. If 8090 is taken, run `node --run start -- --port 8091` and open [http://127.0.0.1:8091](http://127.0.0.1:8091).

## Admin and client walkthrough

1. Sign in as the administrator. In **Admin → Create account**, enter a name (e.g. Alex Client), a test email (`client@example.test`), and a role (**Client**, **Staff**, or **Administrator**). Enter a temporary password of at least 12 characters or click **Generate password**.
2. Click **Create account**. Share the email and temporary password privately. There is no invitation to accept and nothing is sent by email. The generated password is not kept in the directory or the audit history, and the admin cannot look it up later.
3. In an Incognito or InPrivate window on the same computer, open the regular sign-in page (use the same host and port). Sign in with the new credentials. At first sign-in choose a different, private password before the workspace opens. The temporary password stops working once the new password is saved.
4. As the client, submit a brief and post a message. In the administrator’s window, post a shared reply and a staff-only note. Only the shared conversation appears in the client’s view.
5. In **Admin**, change the test account's role, disable/re-enable it, or create a recovery link if the password was lost. Role changes, disabling and completed resets end the account’s previous sessions. Users can change their own password in **My account**.

| Role | Access |
| --- | --- |
| Administrator | Workspace delivery and analytics, staff notes, CSV export, account creation and management, recovery links, and account audit. |
| Staff | Workspace delivery and analytics, staff notes and CSV export, but no account management. |
| Client | Submit briefs, see and post shared messages on their own briefs only. No delivery changes, staff notes, or workspace export. |

A reset link is separate from onboarding. It is valid once for an hour. Version 2 invitations that were already issued can still be accepted or revoked; new accounts do not use invitations. Briefboard does **not** send email or verify mailbox ownership. The loopback URL is not reachable by another person from a different computer.

To keep your own data from version 2, stop the old server, back up its SQLite file, and copy that file into the new project's `data` folder before starting version 3. Start with `data/briefboard.sqlite` unless you configured a different filename. The first run upgrades the copied database without requiring existing users to change their passwords. If you skip the copy, the new folder starts fresh. Stop the new server before replacing any database file.

## A two-minute delivery walkthrough

1. **New brief**: submit “Build a bilingual landing page” for “Northline Studio”. Give it a measurable outcome such as “Make French and English pages reachable from the navigation on mobile.”
2. Open it from the queue. Move it from **Inbox** to **Planned**, **In progress**, then **Review**. Try **Move to Delivered** before checking anything. The server rejects it and the UI explains why.
3. Check all three review items. Deliver the brief and open **Activity history**. Refresh the browser to check persistence.
4. Open **Insights**. Watch the delivery count and timeline change. Download a CSV to inspect the data behind the metrics.

## How it fits different roles

| Role | Evidence in the project |
| --- | --- |
| Front-end / web | Responsive views, semantic HTML, keyboard-operable controls, queue search and stage filters, and explicit error and empty states. |
| Back end / junior full-stack | Node HTTP API, SQLite, server-side role and ownership checks, transactional history, and version checks for concurrent edits. |
| UI / UX | Separate request and delivery views, focused detail dialogs, visible reasons for blocked actions, and a layout that works on narrow screens. |
| Product / project | Scope stated as an outcome, explicit handoff stages, a definition of done, and a record of what changed. |
| Analytics | Defined date window, denominator, and median; tests for date edges and missing data; CSV export for further analysis. |
| SEO / content | Category-specific review criteria for metadata, structure, and indexing intent. It is not a site crawler, ranking tool, campaign manager, or traffic dashboard. |

The browser layout adapts to phones, but this is not a native mobile app. The analytics are operational reporting, not a predictive model or a data-science case study.

## Architecture

```text
Responsive browser UI  ->  Node HTTP API  ->  workflow rules  ->  SQLite
                                  |                  |
                             CSV export          metric definitions
```

- `public/`: browser app, styles, and artwork. No analytics, third-party scripts, or external fonts.
- `src/server.js`: HTTP, static files and routes.
- `src/store.js`: brief persistence, ownership, comments, transactional history, and synthetic seed data.
- `src/accounts.js`: members, hashed passwords and session tokens, direct provisioning, first-sign-in changes, recovery, roles, and audit events.
- `src/workflow.js`: validation, allowed transitions, operational metrics and export formatting.
- `tests/`: automated API and domain tests, including persistence across server restarts and account isolation.
- `.github/workflows/ci.yml`: a GitHub Actions test workflow ready to run when the repository is published.

| Operation | Endpoint |
| --- | --- |
| Read queue, stage configuration and metrics | `GET /api/workspace` |
| Read session and setup state | `GET /api/auth/session` |
| Admin roster and account activity | `GET /api/admin/directory` |
| Create an account with a temporary password | `POST /api/admin/users` |
| Create administrator on first run | `POST /api/auth/setup` |
| Sign in / sign out | `POST /api/auth/login`, `POST /api/auth/logout` |
| Submit a brief | `POST /api/briefs` |
| Add a shared or staff-only message | `POST /api/briefs/:id/comments` |
| Read brief and history | `GET /api/briefs/:id` |
| Edit, move, or complete a release check | `PATCH /api/briefs/:id` |
| Export all or filter by exact stage | `GET /api/export.csv?stage=Review` |
| Health check | `GET /health` |

## Before any public deployment

The process binds to loopback and rejects non-local Host values. It includes a salted scrypt password hash, expiring HttpOnly SameSite cookies, hashed session and link tokens, basic in-process sign-in throttling, and same-origin/CSRF checks. This is a local portfolio workspace, not a production security certification.

No real client data, multi-workspace tenancy, email provider, mailbox verification, MFA or production recovery service is included. Before hosting, use HTTPS and Secure cookies, require a server-controlled bootstrap procedure and a secure onboarding and recovery channel, review recovery and abuse controls, and add backups, secrets management, monitoring and retention rules. Do not expose this version directly on the Internet.

An existing v1 database is migrated in place when opened; briefs created before accounts remain visible to staff and admins only. Use a fresh database for a clean test. Do not include SQLite files, passwords, or generated invitation links in GitHub uploads.
