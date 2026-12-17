# Deploying Pat Michaels OS — Hostinger VPS + Coolify

This guide takes a fresh Hostinger VPS to a running `https://os.patmichaels.com`. Day-to-day operations
(backups, restores, incidents, secret rotation) are in [`RUNBOOK.md`](RUNBOOK.md).

**There is no separate frontend to build or upload.** This is one Next.js application: pages, API routes and background
jobs run in a single Node.js server, and every screen needs that server (sign-in, permissions, data). Coolify builds it
from GitHub with the repository's `Dockerfile`. Nothing is uploaded by hand, and Coolify has no upload option anyway: its
sources are Git, a container image, or a pasted Dockerfile or Compose file. The browser calls the API on its own address,
so there is no backend URL to configure.

**What runs where**

| Piece | How | Reachable from the internet |
|---|---|---|
| App (UI, API and job workers, plus Chromium for PDFs) | Coolify *Application*, built from this repo's `Dockerfile` | `https://os.patmichaels.com` |
| PostgreSQL 17 | Coolify *Database* | No — internal network only |
| MinIO (S3 storage for uploads and PDFs) | Coolify *Docker Compose* service | API only, at `https://files.patmichaels.com`. The bucket stays private; downloads use 60-second signed links |
| Email | Hostinger mailbox over SMTP (or Resend) — [can wait](#running-without-email) | — |
| ClamAV (optional upload scanning) | Coolify *Service* | No |

On every start the container applies database migrations, runs the idempotent seed (owners, permission
defaults, vault folders, targets) and then starts the server. Neither step deletes data. `/api/health` reports app and
database status. The app keeps nothing on its own disk: all data lives in the Postgres and MinIO volumes.

---

## 1. VPS

Recommended: **Hostinger KVM 2** (2 vCPU, 8 GB RAM, 100 GB NVMe) or larger, **Ubuntu 24.04 LTS**, in the
India location if offered. 4 GB RAM works, but image builds are slow and need the swap below.

Sign in as root with the password from hPanel once, then:

```bash
# A sudo user that signs in with an SSH key
adduser deploy && usermod -aG sudo deploy
mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ 2>/dev/null; nano /home/deploy/.ssh/authorized_keys   # paste your public key
chown -R deploy:deploy /home/deploy/.ssh && chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/authorized_keys

# Keys only, no root password logins (test the deploy login in a second terminal first)
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin prohibit-password/' /etc/ssh/sshd_config
systemctl restart ssh

# 4 GB swap (image builds peak above 4 GB)
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# Firewall: SSH, HTTP, HTTPS (+ the Coolify dashboard until it has its own domain)
ufw default deny incoming && ufw default allow outgoing
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 8000/tcp
ufw enable

# Automatic security updates
apt update && apt install -y unattended-upgrades && dpkg-reconfigure -plow unattended-upgrades
```

> **Docker ignores ufw for published ports.** Never give the database or MinIO a "public port" in Coolify.

## 2. DNS

At the DNS provider for `patmichaels.in`, add **A** records pointing at the VPS IP:

| Name | Purpose |
|---|---|
| `os` | the app |
| `files` | MinIO API (uploads and signed download links) |
| `coolify` | the Coolify dashboard |

Add them before step 5: certificates are issued as soon as a domain is set.

## 3. Coolify

```bash
curl -fsSL https://cdn.coollabs.io/coolify/install.sh | sudo bash
```

1. Open `http://<vps-ip>:8000` **straight away** and create the admin account. The first visitor becomes the admin.
2. Settings → General → **Instance domain** `https://coolify.patmichaels.com`. Coolify requests a certificate.
3. Enable two-factor authentication on the admin account (Profile → Two-factor).
4. Close the temporary port: `sudo ufw delete allow 8000/tcp`.
5. Create a **Project** "Pat Michaels OS" with an environment "production". Everything below goes in it.

Coolify's menus change between versions, so a label may differ slightly from the ones here.

## 4. PostgreSQL

**+ New → Database → PostgreSQL**, version 17. Leave "Make it publicly available" **off**. Start it.

The app connects with two roles:
- **`pm_owner`** owns the schema and runs migrations (`MIGRATION_DATABASE_URL`).
- **`pm_app`** is the runtime role, limited to reading and writing rows (`DATABASE_URL`). It can't drop or
  alter tables. It owns only the `pgboss` schema, where the background job queue keeps and migrates its own tables.

Open the database's **Terminal** in Coolify, run `psql -U postgres`, and paste the SQL below. Replace both passwords with
long random values from `openssl rand -hex 24`. Use hex: `/` or `+` in a password breaks the connection string.

```sql
CREATE ROLE pm_owner LOGIN PASSWORD 'CHANGE_ME_OWNER';
CREATE ROLE pm_app   LOGIN PASSWORD 'CHANGE_ME_APP';
CREATE DATABASE patmichaels OWNER pm_owner;
REVOKE ALL ON DATABASE patmichaels FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE patmichaels TO pm_app;

\c patmichaels
ALTER SCHEMA public OWNER TO pm_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO pm_app;
-- Tables and sequences that migrations create later are readable/writable by the app, nothing more.
ALTER DEFAULT PRIVILEGES FOR ROLE pm_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE pm_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO pm_app;
-- The job queue (pg-boss) creates and upgrades its own tables here.
CREATE SCHEMA pgboss AUTHORIZATION pm_app;
```

If migrations already ran as another role, give the app access to the existing tables too:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO pm_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO pm_app;
```

Note the database's **internal hostname** from its Coolify page (a long id). The connection strings are:

```
DATABASE_URL=postgresql://pm_app:CHANGE_ME_APP@<db-internal-host>:5432/patmichaels
MIGRATION_DATABASE_URL=postgresql://pm_owner:CHANGE_ME_OWNER@<db-internal-host>:5432/patmichaels
```

There is no migration step to run by hand: the app container applies them on every start, as `pm_owner`.

**Backups** (database page → Backups): enable a scheduled backup every day at 02:30 (`30 2 * * *`, server
time), keep 14 locally, and send them to an **S3 destination off the VPS**. Add the destination first under
Coolify → Storages, e.g. Hostinger Object Storage, AWS S3 `ap-south-1` or Backblaze B2. A backup on the same
disk doesn't survive losing the VPS. The restore procedure is in the runbook.

## 5. MinIO

MinIO is no longer in Coolify's one-click list, so it runs from a Compose definition. CI tests the app against this exact
image. MinIO's authors no longer maintain the open-source edition; the app only speaks S3, so moving to another provider
later takes new `S3_*` values and a copy of the bucket, not a code change.

**+ New → Docker Compose Empty**, and paste:

```yaml
services:
  minio:
    image: ghcr.io/coollabsio/minio:RELEASE.2025-10-15T17-29-55Z
    command: server /data --console-address ":9001"
    environment:
      - MINIO_ROOT_USER=${MINIO_ROOT_USER}
      - MINIO_ROOT_PASSWORD=${MINIO_ROOT_PASSWORD}
    volumes:
      - minio-data:/data
    healthcheck:
      test: ["CMD", "mc", "ready", "local"]
      interval: 10s
      timeout: 5s
      retries: 10
    # Routing for the storage domain. Only the S3 API (9000) is published; the console (9001) stays private.
    labels:
      - traefik.enable=true
      - traefik.http.routers.pm-files.entrypoints=https
      - traefik.http.routers.pm-files.rule=Host(`files.patmichaels.com`)
      - traefik.http.routers.pm-files.tls=true
      - traefik.http.routers.pm-files.tls.certresolver=letsencrypt
      - traefik.http.routers.pm-files.service=pm-files
      - traefik.http.services.pm-files.loadbalancer.server.port=9000
```

Then, before starting it:

- **Environment Variables** (on Coolify 4.7, the **MinIO · Admin User** and **Admin Password** boxes under General): set
  `MINIO_ROOT_USER` and `MINIO_ROOT_PASSWORD` (`openssl rand -hex 24`). They are for administration only; the app gets
  its own user below.
- **Domain**: the `labels` above route `files.patmichaels.com` to the S3 port; change the host there if yours differs.
  A domain added in Coolify's **Domains** screen was not applied to this service on Coolify 4.7.5 (the container got no
  routing labels, so the address answered 503), which is why the routing is written into the Compose file. The DNS
  record must be a plain `A` record to the server: a subdomain created under hPanel → Websites points it at Hostinger's
  web hosting instead.
- **Applying changes**: after editing the Compose file, **Stop** the service, then **Deploy**. *Restart current version*
  restarts the old definition and ignores the edit.
- To encrypt uploads at rest, also add `MINIO_KMS_SECRET_KEY=pm-os-key:<base64 of 32 random bytes>`
  (`openssl rand -base64 32`) and pass it through in `environment`. **Store this key in the password manager too.** Without
  it, every stored file becomes unreadable. Then set `S3_SSE=AES256` on the app and add `mc encrypt set sse-s3 pm/pat-michaels-os`
  to the commands below. This is optional for the first deploy.

Start it, open its **Terminal** and create the bucket plus an app user that can touch only that bucket:

```bash
mc alias set pm http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD"
mc mb pm/pat-michaels-os
mc version enable pm/pat-michaels-os          # deleted files stay recoverable
cat > /tmp/pm-app.json <<'EOF'
{ "Version": "2012-10-17", "Statement": [
  { "Effect": "Allow", "Action": ["s3:GetBucketLocation", "s3:ListBucket"], "Resource": ["arn:aws:s3:::pat-michaels-os"] },
  { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], "Resource": ["arn:aws:s3:::pat-michaels-os/*"] }
] }
EOF
mc admin policy create pm pm-app /tmp/pm-app.json
mc admin user add pm pm-app 'CHANGE_ME_STORAGE_SECRET'
mc admin policy attach pm pm-app --user pm-app
```

The app reaches MinIO at its public HTTPS address. Coolify Services are on their own network by default, so this avoids a
shared-network setting and uses the same route as the download links. The bucket has no public policy: a link works for 60
seconds and nothing is listable.

**Off-site copy of files**: Postgres backups don't include uploads. Schedule a nightly mirror of the bucket
to the same off-site S3 provider (Coolify → Scheduled tasks on the MinIO service, or cron on the host):

```bash
mc alias set offsite https://<offsite-endpoint> <key> <secret>
mc mirror --overwrite --remove=false pm/pat-michaels-os offsite/pat-michaels-os-backup
```

## 6. The app

**+ New → Application**, and pick the repository: **Private Repository (GitHub App)** if it's private, which it should be,
or **Public Repository** with its URL. Branch `main`. Then:

| Setting | Value |
|---|---|
| Build pack | **Dockerfile** |
| Base Directory | `/` |
| Dockerfile Location | `/Dockerfile` |
| Ports Exposes | `3000` |
| Domains | `https://os.patmichaels.com` |
| Advanced → Build → Build arguments | **Managed manually in Dockerfile** |
| Healthcheck | Leave it: Coolify uses the image's `HEALTHCHECK`, which calls `/api/health` |
| Resource limits | Memory 2 GB is comfortable (Chromium renders PDFs inside the container) |

**Environment variables**: open Environment Variables → **Developer view** and paste them in this form:

```
# coolify: literal buildtime=false
APP_URL=https://os.patmichaels.com
```

**Set every variable to runtime only** (`buildtime=false`, or "Not available during build" in Normal view). New variables
default to available during the build, where secrets can end up in image metadata. There's no need to set `NODE_ENV`: the
image already runs in production mode.

| Variable | Required | Value |
|---|---|---|
| `APP_URL` | Yes | `https://os.patmichaels.com`. Used in links and cookies |
| `DATABASE_URL` | Yes | `pm_app` connection string from step 4 |
| `MIGRATION_DATABASE_URL` | Yes | `pm_owner` connection string from step 4 |
| `AUTH_SECRET` | Yes | `openssl rand -base64 32` |
| `ENCRYPTION_KEY` | Yes | `openssl rand -base64 32`. Encrypts client contacts: **losing it loses them**, so keep a copy in the password manager |
| `S3_ENDPOINT` | Yes | `https://files.patmichaels.com` |
| `S3_BUCKET` | Yes | `pat-michaels-os` |
| `S3_ACCESS_KEY_ID` | Yes | `pm-app` |
| `S3_SECRET_ACCESS_KEY` | Yes | the secret from step 5 |
| `SMTP_HOST` | Yes | Real host, or `smtp.invalid` [while email waits](#running-without-email) |
| `AUTH_OTP_FOR_ADMINS` | Yes | `false` until email works, or owners and admins can't sign in. Then `true` |
| `COMPANY_BANK_NAME`, `COMPANY_BANK_ACCOUNT_NAME`, `COMPANY_BANK_ACCOUNT_NUMBER`, `COMPANY_BANK_IFSC` | Yes | Printed on invoices. **The app won't start without them** |
| `COMPANY_LEGAL_NAME`, `COMPANY_GSTIN`, `COMPANY_RERA`, `COMPANY_ADDRESS`, `COMPANY_PHONE`, `COMPANY_EMAIL`, `COMPANY_WEBSITE`, `COMPANY_PAN`, `COMPANY_BANK_BRANCH` | Check | Printed on invoices. Without them the app uses the values in `.env.example`, which came from the design prototype: set the real ones before the first invoice |
| `SEED_OWNER_PASSWORD` | First deploy | A temporary password for the owners' first sign-in. Remove it after step 7 |
| `SEED_OWNERS` | First start | The first owner accounts, e.g. `Asha Rao <asha@yourcompany.com>;Ravi Iyer <ravi@yourcompany.com>`. Only used while the database has no owners; after that, people are managed in the app |
| `S3_SSE` | Optional | `AES256` only if MinIO has `MINIO_KMS_SECRET_KEY`; the Vault then shows "encrypted at rest" |
| `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | With email | Hostinger: `smtp.hostinger.com`, `465`, `SMTP_SECURE=true`, mailbox user and password |
| `CLAMAV_HOST` | Optional | The ClamAV service's address, if you add one |
| `SENTRY_DSN` | Optional | Error reporting |

The full list is in [`.env.example`](../.env.example). The app validates all of this at start and stops with a readable list
if something is missing or inconsistent. For example, it refuses an internal `S3_ENDPOINT` without `S3_PUBLIC_ENDPOINT`,
local storage, or file-based mail in production.

## 7. First deploy

1. Press **Deploy** and watch the logs. You should see `[entrypoint] applying database migrations`, then
   `running idempotent seed` with `Created owner …` lines, then `Pat Michaels OS starting` and `job workers started`.
2. Open `https://os.patmichaels.com/api/health`. It should show `{"status":"ok","db":"ok",…}`.
3. Sign in as each owner with the temporary password. The app asks for a new one immediately.
4. Remove `SEED_OWNER_PASSWORD` from the environment and restart. The seed never resets an existing
   password, but the temporary one shouldn't stay stored anywhere.

**After deployment, check:**

- [ ] `https://os.patmichaels.com` shows a valid certificate, and `http://` redirects to `https://`.
- [ ] Every item in the left rail opens without an error, as an owner and as an employee.
- [ ] Settings → Integrations shows document storage as **Connected**.
- [ ] Raise a test proforma, then **Download PDF**: it has the logo and the company's details.
- [ ] Upload a file in the Vault, download it, and delete it.
- [ ] Finance → export both XLSX and PDF.
- [ ] Add a test member and sign in as them (with no email yet, see below).
- [ ] Restart the app in Coolify: your test records and the file are still there.
- [ ] `https://files.patmichaels.com/pat-michaels-os/` from a browser is refused, not a file listing.
- [ ] The database has no public port, and the MinIO console has no domain.
- [ ] Logs show no `"level":50` lines other than expected email failures.
- [ ] The database backup has run once and shows in Coolify.
- [ ] An uptime monitor (e.g. UptimeRobot or Better Stack) watches `/api/health`.

**If it fails:**

| Symptom | Cause |
|---|---|
| Build stops at `next build`, or is killed | Out of memory: check the swap from step 1 |
| Container exits, log says `Invalid environment configuration` | The log lists exactly which variables to fix |
| `permission denied` in the migration step | The SQL in step 4 wasn't run, or the URLs use the wrong role |
| "No available server" | The container is unhealthy or not started: read its logs |
| PDF or upload errors mentioning storage | `files.` domain not resolving yet, or the `S3_*` values don't match step 5 |

## Running without email

The app can go live before email is set up, with these settings:

- `SMTP_HOST=smtp.invalid`. The app requires a mail host at start, and this address can never resolve.
- `AUTH_OTP_FOR_ADMINS=false`. **Required**: with sign-in codes on, owners and admins can't sign in without email.

What changes until email is on:

- Nothing is delivered: invoices and payslips by email, invites, password resets, reminders. In-app notifications and
  PDF downloads still work.
- The app can't tell mail is off, so it still says things like "welcome email sent", Settings still shows email as
  "Connected", and the logs show `job failed` for each attempt. All of that is expected, and the failed mail is never sent later.

**Getting a new member signed in.** Add them in Teams as usual, then read their invite link from the job queue in the
database's Terminal (`psql -U postgres patmichaels`) and send it to them yourself. Password resets work the same way:

```sql
SELECT data->>'to' AS person, data->>'subject' AS subject,
       substring(data->>'text' FROM 'https?://[^[:space:]]+') AS link
FROM pgboss.job
WHERE name = 'email-send' AND data->>'subject' ~* 'invited|reset'
ORDER BY created_on DESC LIMIT 20;
```

**Turning email on later**: set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM`, then
restart. Add the SPF, DKIM and DMARC records that Hostinger Email shows in hPanel → Emails → DNS settings, or invoices
and payslips will land in spam. Once a test invoice email arrives, set `AUTH_OTP_FOR_ADMINS=true` and restart.

## Email from each person's own mailbox (Microsoft 365)

When someone raises an invoice, or converts a proforma into one, the app emails the finance department (`FINANCE_EMAIL`)
with the PDF attached. The email comes **from that person's own Microsoft 365 mailbox**, and a copy lands in their Sent
Items. To do this, the app uses Microsoft Graph with one Entra app registration that an IT admin sets up once. Nobody's
password is stored.

1. **Register the app.** Go to [entra.microsoft.com](https://entra.microsoft.com) → Applications → App registrations →
   New registration.
   - Name: "Pat Michaels OS mail".
   - Supported account types: "this organizational directory only".
   - Redirect URI: none.

   From the overview page, note the **Application (client) ID** and the **Directory (tenant) ID**.
2. **Allow it to send mail.** Go to API permissions → Add a permission → Microsoft Graph → **Application** permissions →
   `Mail.Send`. Then click **Grant admin consent**.
3. **Create a secret.** Go to Certificates & secrets → New client secret. Copy its **Value** (not the Secret ID) straight
   into Coolify; it isn't shown again. Put its expiry date in a calendar: once it expires, mail falls back as described
   below until a new secret is set.
4. **Limit who it can send as.** On its own, step 2 lets the app send as *any* mailbox in the tenant. To restrict it:
   1. In the Exchange admin center, create a mail-enabled security group (e.g. `os-senders@patmichaels.com`).
   2. Add everyone who uses the OS to the group. If `MAIL_DRIVER=graph`, also add the `MAIL_FROM` mailbox.
   3. In Exchange Online PowerShell, create the policy and test it:

      ```powershell
      Connect-ExchangeOnline
      New-ApplicationAccessPolicy -AppId <client-id> -PolicyScopeGroupId os-senders@patmichaels.com `
        -AccessRight RestrictAccess -Description "Pat Michaels OS sends only as staff"
      Test-ApplicationAccessPolicy -Identity someone@patmichaels.com -AppId <client-id>   # AccessCheckResult: Granted
      ```

   The policy can take up to an hour to apply. If your admin prefers RBAC for Applications, they can use it instead:
   assign the "Application Mail.Send" role, scoped to the group, and skip step 2.
5. **Coolify → Environment Variables:**
   - Set `MS_GRAPH_TENANT_ID`, `MS_GRAPH_CLIENT_ID`, `MS_GRAPH_CLIENT_SECRET` and `FINANCE_EMAIL`.
   - If staff mailboxes aren't all on `patmichaels.com`, also set `MAIL_SEND_AS_DOMAINS` (comma-separated).
   - Redeploy.
6. **Teams:** each person's registered email must be their own mailbox on one of those domains.
7. **DNS for `patmichaels.com`:**
   - **SPF:** the domain must have exactly one SPF record. With two, receiving servers reject the SPF check for all of
     the domain's mail. Merge every `include:` into one TXT record, e.g.
     `v=spf1 include:spf.protection.outlook.com include:_spf.mail.hostinger.com ~all`.
   - **DKIM:** turn it on in the Microsoft Defender portal → Email & collaboration → Policies → Email authentication
     settings → DKIM.

How each case is handled:

| Situation | What happens |
|-----------|--------------|
| Person's address is on a `MAIL_SEND_AS_DOMAINS` domain and covered by the policy | Sent from their mailbox and saved to their Sent Items |
| Address on another domain (e.g. Gmail), or the three `MS_GRAPH_*` variables are not set | Sent from `MAIL_FROM` as "Name via Pat Michaels OS", with Reply-To set to the person |
| Microsoft refuses the mailbox (no mailbox or licence, not in the group, expired secret) | Same as the row above, and the log shows `couldn't send from the person's mailbox` |
| Microsoft is unreachable or throttling | The queue retries later (up to 6 times), still from the person's mailbox |

Each send is recorded in the invoice's activity, e.g. "Email “Invoice PM/26-27/0014 raised — …” sent to finance@… from
asha@patmichaels.com".

To check it works, raise a test invoice. The email should appear in the raiser's Sent Items and in the finance inbox.

With `MAIL_DRIVER=graph`, every other email (invites, resets, invoices to clients) also goes out through Microsoft 365,
from the `MAIL_FROM` mailbox, and the `SMTP_*` variables aren't needed.

## Payslips and Finance from TallyPrime

If the accounts and payroll are kept in TallyPrime, the app can read them from there:
- **Payslips** are copied from Tally's payroll instead of being calculated from CTCs. The figures match Tally pay head by
  pay head (Basic, HRA, PF, PT, TDS and so on, named as in Tally). Approving and disbursing still happen in the app,
  which emails the payslip PDFs and shows employees their payslips.
- **The Finance page** shows Tally's books: revenue, expenses, profit, collections, payroll and receivables, and Tally's
  vouchers as the recent entries. Entries are then made in Tally only; Add entry is hidden.

How it works:
- A small PowerShell program, [scripts/tally-sync.ps1](../scripts/tally-sync.ps1), runs every 30 minutes on the Windows
  PC where TallyPrime is open. Each run asks the app which reports are due, asks TallyPrime for them, and uploads each
  report over HTTPS, gzipped, as soon as Tally has answered it.
- The app keeps track of every report in the database (`tally_sync_reports`), so a run that stops part-way (the PC shut
  down, TallyPrime closed, the run's time up) keeps what it finished, and the next run carries on from there.
- Each kind of report has its own schedule:

  | Report | Read |
  | --- | --- |
  | Payroll vouchers (last three months) and the pay head list | Every 30 minutes |
  | This month's Day Book | Every 30 minutes |
  | Last month's Day Book | Daily |
  | Group and ledger lists (with today's balances) | Daily, and soon after a voucher names a new ledger |
  | Earlier months, back to April of last financial year | Once to start with (newest first, up to 12 months a run), then checked weekly |

- A month is replaced as a whole when what Tally sends has changed, so edits, cancellations and deletions in Tally come
  across, including in earlier months at their weekly check. Reading a month twice stores it once.
- A report that fails is asked for again after a pause that grows from 15 minutes to 6 hours. A closed TallyPrime doesn't
  count as a failure: everything stays due for the next run.
- A run starts new reports for up to 25 minutes; whatever is left waits for the next run.
- The PC only makes outgoing connections, and the program refuses anything that isn't a read from Tally.
- Employer contributions (employer PF, admin charges, gratuity) are left out of payslips, as in Tally.
- The Finance page switches to Tally's books once the ledgers and every month of this financial year are in (usually
  the first run). Until then it shows the app's own figures. Last year's months follow, for the year-on-year
  comparisons; a note under the figures says so until they're all in.

What each Finance figure is, from Tally's groups:

| Figure | From |
| --- | --- |
| Revenue | Sales Accounts and Direct Incomes (excl. GST, net of credit notes) |
| Other income | Indirect Incomes |
| Expenses | Direct and Indirect Expenses, Purchase Accounts |
| Profit | Revenue + other income − expenses (before stock) |
| Collections | Money into Bank Accounts and Cash-in-Hand (transfers between them left out) |
| Payroll | Expense ledgers that are pay heads, or named or grouped as salaries or wages |
| Receivables | What Sundry Debtors owe today (balances, so there's no ageing by due date) |

Sub-groups count as the group they sit under, and renamed predefined groups are still recognised.

1. **TallyPrime:** go to Help (F1) → Settings → Connectivity → Client/Server configuration and set "TallyPrime acts
   as" to **Server**, port **9000**. Keep TallyPrime open, with the company loaded, during office hours.
   - **Never** forward port 9000 on the office router. Tally's server has no password.
   - If Windows Firewall asks, allow **Private networks** only.
2. **Coolify → Environment Variables:**
   - Set `TALLY_SYNC_TOKEN` to a new random value (`openssl rand -hex 32`).
   - Only if several companies are open in Tally, set `TALLY_COMPANY` to the company's exact name.
   - Only if salaries use voucher types other than `Payroll`, set `TALLY_PAYROLL_VOUCHER_TYPES` (comma-separated).
   - Redeploy.

   From then on, payslips come from Tally and the app no longer calculates them from CTCs. The Finance page follows once
   this year's books are in.
3. **On the Tally PC** (Windows 10 or 11; the built-in Windows PowerShell 5.1 is enough): copy `tally-sync.ps1` into a
   folder of its own, e.g. `C:\PatMichaelsOS`. Signed in as the Windows user who keeps TallyPrime open, open PowerShell
   there and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\tally-sync.ps1 -Setup
   ```

   - It asks for the app address (it must start with `https://`), TallyPrime's address (`http://localhost:9000`, or a
     PC on the office network) and the token. Paste the token from Coolify; nothing shows as you paste.
   - It schedules itself first: every 30 minutes while that Windows user is signed in, never two runs at once, and up
     to 2 hours for a run before Windows stops it. Then it runs the first sync, showing each report as it goes. If the
     first sync fails (TallyPrime closed, no internet), the schedule tries again.
   - The first sync copies the history a month at a time and can take a while on a large company. TallyPrime can pause
     for a moment while it prepares a large month, so a quiet time of day suits it best. The window can be closed at any
     point; the next scheduled run carries on from where it stopped.
   - The token is stored encrypted for that Windows user only. Run `-Setup` as that user.
   - Activity goes to `tally-sync.log` in the same folder (the previous log is kept as `tally-sync.log.1`). It lists
     each report, its size, how long it took and the app's reply, never the token, salaries or amounts.
   - To see the schedule, the last run and the end of the log: run it with `-Status`.
   - To sync at once, with progress: run it without options.
   - To stop syncing: run it with `-Uninstall`.

   **Updating the program** (for example from version 1.1, whose runs were stopped after 10 minutes): copy the new
   `tally-sync.ps1` over the old one and run `-Setup` again. Press Enter at each question to keep the saved address and
   token. This updates the scheduled task too. Settings → Integrations says when the PC still runs an older version.
   The app and the PC can be updated in either order: version 1.1 keeps working with the new app (it copies the history
   more slowly), and version 2 works with the app as it was before.
4. **In the app, Settings → Integrations:** the **TallyPrime sync** panel shows how the sync is going:
   - whether the Tally PC is in touch (**Connected**, **TallyPrime not answering**, or **No contact** for over an hour,
     when the PC is off or its Windows user isn't signed in), with the PC's name and the program's version;
   - when the payroll and the accounts were last synced, and how fresh each kind of report is;
   - how far the history has been copied (months done of the total), and reports up to date, due and failed;
   - each failed report with its error, and the last error.

   **Sync now** has the payroll, the ledgers, this month and last month read at the PC's next run. **Retry failed** has
   the failed reports read again at the next run, without waiting out their pause. The app can't reach the PC (nothing
   on it listens), so both take effect within 30 minutes.
5. **In the app, Finance page:** once this year's books are in, the page says "From TallyPrime · synced …" and shows
   Tally's figures. Any notes from the sync are listed under it, for example a ledger the app couldn't class.
6. **In the app, Payroll page:**
   - The **TallyPrime payroll** panel shows the last sync.
   - Employees whose name in Tally matches someone on payroll are linked automatically. Link anyone else from the
     list; until they're linked, their payslip isn't made.
   - The next month's run can be started once Tally has that month's payroll.
   - While a run is in review, each sync brings across any change made in Tally. Holds and notes are kept.
   - **Refresh from TallyPrime** does the same at once.

If something's wrong, the panels say what (and `tally-sync.log` on the PC has the detail):
- "TallyPrime wasn't answering": Tally is closed, the company isn't loaded, or step 1 isn't set.
- "No contact": the PC is off or asleep, its Windows user isn't signed in, or the scheduled task is missing. Run
  `-Status` on the PC.
- "took longer than … seconds": TallyPrime was busy with a large month. It is asked for again later; if it keeps
  happening, run the sync outside office hours once (without options) to finish the history.
- "refused the Payroll vouchers": the voucher type name differs (see `TALLY_PAYROLL_VOUCHER_TYPES`).
- "No ledger is under Sales Accounts or Direct Incomes": income is booked under a group the app doesn't recognise as
  revenue. Move those ledgers under Sales Accounts or Direct Incomes in Tally (or a group beneath them).
- A layout the app can't read: the server log lists the reply's layout (tag names only, no amounts), so the reader can
  be adjusted. The requests are sent from the app, so fixing this needs an app deploy, not a reinstall on the Tally PC.

## 8. Continuous deployment

`.github/workflows/ci.yml` runs typecheck, lint, unit tests and a dependency audit on every push. It then builds the same
image Coolify builds and runs the Playwright suite against it, with the restricted database role, MinIO and Mailpit. On
`main` it then calls the Coolify deploy webhook.

- Coolify app → Webhooks: copy the **Deploy webhook** URL, and create an API token (Keys & Tokens) with deploy permission.
- GitHub → Settings → Secrets → Actions: add `COOLIFY_WEBHOOK` and `COOLIFY_TOKEN`.
- Turn **off** Coolify's own auto-deploy on push, so only commits that passed CI go live.

## 9. Updating and rolling back

- **Update**: merge to `main`. CI deploys; the container migrates the database on start. If a migration
  fails, the container exits before serving, and Coolify keeps the previous container.
- **Roll back the app**: Coolify app → Deployments → pick the previous successful deployment → **Redeploy**.
  Migrations only move forward. So far they only add tables and columns, so older code still runs against the
  newer database; check that holds before rolling back past a migration that removes or renames something.
- **Roll back data**: only for a damaged database. Restore last night's backup (runbook → Restore).

## 10. Security checklist

- [ ] SSH keys only; root password login off; ufw on (22, 80, 443).
- [ ] Coolify admin has 2FA; dashboard only at `https://coolify.patmichaels.com`.
- [ ] GitHub repository is private.
- [ ] Postgres and MinIO have no public ports; MinIO console has no domain.
- [ ] App uses `pm_app` (row access only); migrations use `pm_owner`.
- [ ] MinIO app user limited to the one bucket; bucket versioned and private.
- [ ] All secrets only in Coolify and the password manager; `SEED_OWNER_PASSWORD` removed after first sign-in.
- [ ] Every app variable is runtime only.
- [ ] Daily database backup off the VPS, nightly bucket mirror, and a restore tested (runbook).
- [ ] Once email works: `AUTH_OTP_FOR_ADMINS=true`, and SPF/DKIM/DMARC records in place.
