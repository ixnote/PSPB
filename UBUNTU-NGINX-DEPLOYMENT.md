# Deploy PSPBA on Ubuntu with NGINX

This guide deploys this repository on an Ubuntu 24.04 LTS server without Docker, using an external Supabase PostgreSQL database. NGINX serves the React build and forwards `/api/` requests to the Express API. systemd starts the API after reboots and restarts it after failures.

The backend runs JavaScript directly; it does not need a compilation step. Only the frontend needs building. Run commands in order, using Bash on the Ubuntu server unless a step says otherwise.

## 1. Prepare your server and domain

You need:

- An Ubuntu 24.04 LTS server with SSH access and a user with `sudo` privileges.
- A domain you control and access to its DNS records.
- Access to this Git repository, including your latest local changes committed and pushed.
- Cloudinary credentials for file uploads.
- A dedicated Supabase project, its PostgreSQL connection URL and database password, and its database CA certificate.

The examples use `example.com`, SSH user `ubuntu`, and application directory `/var/www/pspba`. Replace `example.com`, `YOUR_SERVER_IP`, and `YOUR_REPOSITORY_URL` with your values throughout the guide.

Create DNS `A` records pointing `example.com` and `www.example.com` to your server's public IPv4 address. Only add `AAAA` records if the server has working public IPv6. Both names must resolve correctly before requesting their HTTPS certificate. If you only want one hostname, remove the other from the NGINX and Certbot commands.

From your computer, connect:

```bash
ssh ubuntu@YOUR_SERVER_IP
```

## 2. Install system packages and Node.js

```bash
sudo apt update
sudo apt upgrade -y
sudo apt install -y nginx git curl ca-certificates build-essential ufw snapd
```

Install Node.js 22 through the NodeSource package repository. It is a supported LTS line as of November 2026, with support ending April 30, 2027; plan an upgrade before then. See the [Node.js release schedule](https://github.com/nodejs/Release) and [NodeSource installation documentation](https://github.com/nodesource/distributions).

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/pspba-nodesource-setup.sh
less /tmp/pspba-nodesource-setup.sh
sudo bash /tmp/pspba-nodesource-setup.sh
sudo apt install -y nodejs
node --version
npm --version
command -v node
sudo systemctl enable --now nginx
```

Expect Node `v22.x` at `/usr/bin/node`. The systemd service below uses that path. If a system upgrade requires a reboot, reboot and reconnect before continuing.

## 3. Configure the firewall

Allow SSH before enabling UFW. If your SSH server uses a custom port, allow that port instead of the `OpenSSH` profile.

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw enable
sudo ufw status
```

In your hosting provider's firewall, also allow TCP ports 80 and 443 publicly and your SSH port from your administration IP. Do not open inbound ports 4000 or 5432. Allow outbound database connections to your Supabase endpoint on port 5432, along with DNS and HTTPS. If Supabase network restrictions are enabled, allow the Ubuntu server's outbound public IP. The current API listens on all interfaces, so the firewall is needed to prevent direct public access to it.

## 4. Create the application user and download the code

```bash
sudo adduser --disabled-password --gecos "PSPBA application" pspba
sudo install -d -o pspba -g pspba -m 755 /var/www/pspba
sudo -u pspba git clone YOUR_REPOSITORY_URL /var/www/pspba
cd /var/www/pspba
sudo -u pspba npm ci
```

For a private repository, give the `pspba` user a read-only deploy key or another approved Git authentication method first. Do not put access tokens in the clone URL.

Install from the repository root: this project uses npm workspaces and the root `package-lock.json`. Keep development dependencies available during installation because Vite is required to build the frontend.

## 5. Get the Supabase PostgreSQL connection URL

Open your Supabase project and select **Connect**. Copy the PostgreSQL URI and replace its password placeholder with your database password. Use a dedicated project because this application's migrations create tables in `public`.

Choose a connection method based on the Ubuntu server's network:

| Method | Use when | URL shape before adding TLS options |
| --- | --- | --- |
| Direct connection | The server has working outbound IPv6, or the project has the IPv4 add-on | `postgresql://postgres:ENCODED_PASSWORD@db.PROJECT_REF.supabase.co:5432/postgres` |
| Session pooler | The server needs IPv4 without the add-on | `postgresql://postgres.PROJECT_REF:ENCODED_PASSWORD@YOUR_SESSION_POOLER_HOST:5432/postgres` |

Copy the exact host and username from your dashboard. Use direct or session mode throughout this guide, including migrations; avoid the transaction pooler on port 6543 for this workflow. See [Supabase connection methods](https://supabase.com/docs/guides/database/connecting-to-postgres).

Percent-encode reserved characters in the password component, such as `@`, `:`, `/`, `#`, `%`, and `?`. This must be a database connection URI, not the project's HTTPS API URL or an API key. The backend already uses `pg` with `DATABASE_URL`; no Supabase JavaScript client is needed.

Download the database CA certificate from your project's database SSL settings. Transfer it to the Ubuntu server, for example from your computer:

```bash
scp /path/to/downloaded-supabase-ca.crt ubuntu@YOUR_SERVER_IP:/tmp/pspba-supabase-ca.crt
```

Then install it on the server:

```bash
sudo install -d -o root -g root -m 755 /etc/pspba
sudo install -o root -g root -m 644 /tmp/pspba-supabase-ca.crt /etc/pspba/supabase-ca.crt
```

The connection examples below use `sslmode=verify-full` with this CA to verify the database server's certificate and hostname. Follow the [Supabase TLS connection instructions](https://supabase.com/docs/guides/database/psql). Do not disable certificate verification to resolve a connection error.

Before running migrations, disable the Supabase Data API in this dedicated project's Data API settings. This application enforces permissions in Express, and its SQL migrations do not install Supabase RLS policies. Exposing its `public` tables through a second API could expose private data. Disabling the Data API leaves direct PostgreSQL connections available; see [Supabase Data API security](https://supabase.com/docs/guides/api/securing-your-api). This app continues to use its existing login system and Cloudinary uploads.

## 6. Configure the external database and Cloudinary

```bash
sudo install -o pspba -g pspba -m 600 /var/www/pspba/backend/.env.example /var/www/pspba/backend/.env
openssl rand -hex 48
sudo nano /var/www/pspba/backend/.env
```

Use the last generated value for `JWT_SECRET`, and set:

```dotenv
NODE_ENV=production
PORT=4000
DATABASE_URL='postgresql://postgres.PROJECT_REF:ENCODED_PASSWORD@YOUR_SESSION_POOLER_HOST:5432/postgres?sslmode=verify-full&sslrootcert=/etc/pspba/supabase-ca.crt'
JWT_SECRET=YOUR_GENERATED_JWT_SECRET
CORS_ORIGIN=https://example.com
CLOUDINARY_CLOUD_NAME=YOUR_CLOUDINARY_CLOUD_NAME
CLOUDINARY_API_KEY=YOUR_CLOUDINARY_API_KEY
CLOUDINARY_API_SECRET=YOUR_CLOUDINARY_API_SECRET
CLOUDINARY_FOLDER=pspba
```

Replace every placeholder with the values from your external database provider and Cloudinary account. Keep secrets out of Git and out of frontend files.

The example uses the session pooler. If using a direct connection, substitute its host and username from step 5 while retaining the TLS parameters. If your copied URL already contains query parameters, merge these options using `&` rather than adding a second `?`, and remove conflicting SSL options. Keep the entire URL single-quoted because it contains `&`.

Test the external database connection through the same Node.js pool used by the API:

```bash
cd /var/www/pspba/backend
sudo -u pspba /usr/bin/node --input-type=module <<'NODE'
import 'dotenv/config';
import { pool } from './src/db/index.js';
try {
  await pool.query('SELECT 1');
  console.log('External PostgreSQL connection successful.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
NODE
```

The backend reads `backend/.env` when started from the backend directory; a root `.env` alone is insufficient. Configure the optional SMTP variables from `backend/.env.example` if you need application emails.

All new uploads go through the backend to Cloudinary. Images use public Cloudinary URLs; protected documents and application attachments use authenticated Cloudinary storage and signed download links after the API's access checks. Keep Cloudinary credentials on the backend. NGINX only serves the frontend build and proxies API requests; no upload directory or file-serving alias needs to be configured.

## 7. Apply database migrations

```bash
cd /var/www/pspba
sudo -u pspba npm run db:migrate
```

Stop and resolve any migration error before starting the API. For an existing database, take a backup before running migrations. Do not run `seed:demo` against a production database.

## 8. Create the first administrator securely

The `/api/auth/seed` endpoint is disabled in production. Create the first administrator directly using the existing password hashing library and database schema.

Run this block in Bash. It prompts for an email and a hidden password; choose a unique password of at least 16 characters.

```bash
cd /var/www/pspba/backend
read -r -p "Admin email: " PSPBA_ADMIN_EMAIL
read -r -s -p "Admin password: " PSPBA_ADMIN_PASSWORD
echo
sudo -u pspba env ADMIN_EMAIL="$PSPBA_ADMIN_EMAIL" ADMIN_PASSWORD="$PSPBA_ADMIN_PASSWORD" /usr/bin/node --input-type=module <<'NODE'
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { pool } from './src/db/index.js';

try {
  const email = process.env.ADMIN_EMAIL?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password || password.length < 16) {
    throw new Error('Email and a password of at least 16 characters are required.');
  }
  const hash = await bcrypt.hash(password, 12);
  const result = await pool.query(
    `INSERT INTO users (email, password_hash, full_name, role_id, department)
     SELECT $1, $2, $3, id, $4 FROM roles WHERE name = 'admin'
     RETURNING id, email`,
    [email, hash, 'PSPBA Administrator', 'ict']
  );
  if (result.rowCount !== 1) throw new Error('Admin role missing; check migrations.');
  console.log('Administrator created:', result.rows[0]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
NODE
unset PSPBA_ADMIN_EMAIL PSPBA_ADMIN_PASSWORD
```

An existing email causes an error rather than overwriting an account. Create additional users through the admin interface after signing in.

## 9. Build the frontend and configure the API service

```bash
cd /var/www/pspba
sudo -u pspba npm run build:web
sudo install -d -o root -g root -m 755 /var/www/pspba-public
sudo cp -a frontend/dist/. /var/www/pspba-public/
sudo chown -R root:root /var/www/pspba-public
sudo find /var/www/pspba-public -type d -exec chmod 755 {} +
sudo find /var/www/pspba-public -type f -exec chmod 644 {} +
```

The output is `frontend/dist/`. NGINX will serve a separate copy containing only those public build files. The frontend uses relative `/api` requests, so no frontend API URL variable is needed for this same-origin deployment. Do not run the Vite development or preview server in production. The repository's `build:api` script refers to an absent backend build command; use the direct Node service below.

Create the service:

```bash
sudo tee /etc/systemd/system/pspba-api.service > /dev/null <<'EOF'
[Unit]
Description=PSPBA Express API
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=pspba
Group=pspba
WorkingDirectory=/var/www/pspba/backend
Environment=NODE_ENV=production
ExecStart=/usr/bin/node /var/www/pspba/backend/src/server.js
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now pspba-api
sudo systemctl status pspba-api --no-pager
curl -fsS http://127.0.0.1:4000/api/health
```

Expect `{"status":"ok","db":"ok"}`. The endpoint can return HTTP 200 even when the database is unavailable, so check the `db` field as well. If the service fails, inspect `sudo journalctl -u pspba-api -n 100 --no-pager`.

## 10. Configure NGINX

```bash
sudo nano /etc/nginx/sites-available/pspba
```

Paste this configuration, replacing both domain names:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name example.com www.example.com;

    root /var/www/pspba-public;
    index index.html;
    server_tokens off;

    # Allow the application's 50 MB document limit plus multipart overhead.
    client_max_body_size 60m;

    # Keep browser requests on the canonical hostname, including API requests.
    if ($host = www.example.com) {
        return 301 $scheme://example.com$request_uri;
    }

    location = /api {
        return 308 /api/;
    }

    location /api/ {
        # No trailing slash: preserve /api/ in the upstream request path.
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 10s;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }

    location = /index.html {
        add_header Cache-Control "no-cache" always;
    }

    location /assets/ {
        try_files $uri =404;
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

The SPA fallback allows direct visits to React routes such as `/admin/login`. Preserving the upstream request path is required because the Express routes already start with `/api/`; see the [NGINX proxy documentation](https://nginx.org/en/docs/http/ngx_http_proxy_module.html).

Enable the site:

```bash
sudo ln -s /etc/nginx/sites-available/pspba /etc/nginx/sites-enabled/pspba
sudo nginx -t
sudo systemctl reload nginx
curl -fsS -H 'Host: example.com' http://127.0.0.1/api/health
```

On a fresh server, you can remove `/etc/nginx/sites-enabled/default` if you do not need the welcome site. Preserve any configurations used by other sites. Open `http://example.com` to confirm the frontend loads, but wait for HTTPS before logging in.

## 11. Enable HTTPS with Let's Encrypt

With DNS propagated and port 80 reachable, install Certbot and issue the certificate. These commands follow the [Ubuntu TLS guide](https://ubuntu.com/server/docs/how-to/security/obtain-tls-certificates/) and [Certbot NGINX instructions](https://certbot.eff.org/instructions?os=snap&tab=standard&ws=nginx).

```bash
sudo snap install --classic certbot
sudo /snap/bin/certbot --nginx --redirect -d example.com -d www.example.com
sudo nginx -t
sudo /snap/bin/certbot renew --dry-run
sudo systemctl list-timers --all | grep certbot
```

Follow the prompts to supply your certificate contact email and accept the terms. Certbot edits NGINX to serve HTTPS and redirect HTTP. The snap schedules certificate renewal; the dry run verifies that renewal works.

Verify from your computer:

```bash
curl -I http://example.com
curl -I https://example.com
curl -fsS https://example.com/api/health
curl -I https://example.com/admin/login
```

Confirm that HTTP redirects to HTTPS, the health JSON reports `db: "ok"`, and direct SPA routes load. Visit `https://example.com/admin/login`, sign in, and test a public page, a content update, an upload, and a permitted document download. Confirm `https://www.example.com` redirects to the canonical domain.

The repository's `npm run health-check` script uses Node's HTTP client and cannot directly check an HTTPS URL; use `curl` for the public HTTPS checks above.

## 12. Configure backups with your providers

Use your external database provider's backup and recovery features. For Supabase, review the project's available backup retention and recovery options in the [Supabase backup documentation](https://supabase.com/docs/guides/platform/backups). Confirm that a recoverable backup exists before running production migrations, and test recovery into a separate project.

Manage uploaded asset backups through your Cloudinary account and confirm how you would recover deleted or changed assets. Database backups preserve asset references; they do not contain the Cloudinary files themselves.

Keep a secure copy of `backend/.env` and the NGINX/systemd configurations. This deployment requires no local PostgreSQL installation, local database backup cron job, or manually provisioned upload storage.

## 13. Deploy future updates

Use a short maintenance window: this procedure restarts the API and replaces the frontend build. Confirm a recent backup with your external database provider first, and record the current commit so you can identify the previous release.

```bash
cd /var/www/pspba
sudo -u pspba git rev-parse HEAD
sudo -u pspba git pull --ff-only
sudo -u pspba npm ci
sudo -u pspba npm run build:web
sudo systemctl stop pspba-api
sudo -u pspba npm run db:migrate
```

If installation, building, or migrations fail, stop the deployment and investigate. A migration failure may leave the API stopped, and some schema changes may already have applied; do not assume reverting code also reverts the database.

After successful migrations:

```bash
sudo cp -a frontend/dist/. /var/www/pspba-public/
sudo chown -R root:root /var/www/pspba-public
sudo find /var/www/pspba-public -type d -exec chmod 755 {} +
sudo find /var/www/pspba-public -type f -exec chmod 644 {} +
sudo systemctl start pspba-api
sudo systemctl status pspba-api --no-pager
curl -fsS https://example.com/api/health
```

The copy retains older hashed frontend assets so open browser tabs can still fetch them; periodically remove obsolete assets during a planned maintenance window. A normal application update does not require reloading NGINX. Reload it after changing its configuration, and restart `pspba-api` after changing backend environment values.

For rollback, use a separate checkout of the recorded commit and rebuild with its lockfile. Restore the database only if required for schema compatibility, with the API stopped, understanding that restoring an older backup discards newer writes.

## 14. Troubleshooting

### API exits while creating `./backups`

Older backend code created local upload and backup directories at startup and wrote a local copy of each document. The Cloudinary deployment no longer needs these writes. Deploy the updated `backend/src/server.js` and `backend/src/routes/kms.js` together; changing the guide or environment file alone does not update the running backend.

Remove `LOCAL_BACKUP_DIR` from the server's `backend/.env`. Remove `UPLOAD_DIR` too unless you still serve legacy local files. After deploying the updated backend code, restart the service:

```bash
sudo systemctl reset-failed pspba-api
sudo systemctl restart pspba-api
sudo systemctl status pspba-api --no-pager
sudo journalctl -u pspba-api -n 50 --no-pager
curl -fsS http://127.0.0.1:4000/api/health
```

Expect the service to remain active and the health response to report `db: "ok"`. Existing backup files are left untouched. Cloudinary document uploads still record their initial version in PostgreSQL, without writing a local backup copy.

| Symptom | What to check |
| --- | --- |
| NGINX returns 502 | `sudo systemctl status pspba-api`; `sudo journalctl -u pspba-api -n 100 --no-pager`; local API health check. |
| Health reports `db: "error"` | Supabase project availability, encoded database password, `DATABASE_URL`, outbound port 5432, and Supabase network restrictions. HTTP 200 alone is insufficient. |
| Database connection fails with IPv6/network errors | Use the session pooler if the Ubuntu server cannot reach the direct endpoint over IPv6. Copy its exact host and username. |
| Database TLS verification fails | Check the database CA certificate, its readable path, hostname, and `sslmode=verify-full`; keep certificate verification enabled. |
| Too many database connections | The backend pool allows up to 20 connections per process. Check Supabase limits and other clients before scaling API processes. |
| Frontend returns 403 | Confirm `/var/www/pspba-public/index.html` exists and NGINX can traverse directories and read files. |
| Refreshing `/admin/login` returns 404 | Confirm the active server block has `try_files $uri $uri/ /index.html`. |
| API requests return HTML | Check that `/api/` is proxied in the active NGINX configuration and `proxy_pass` has no trailing slash. |
| Upload returns 413 | Confirm `client_max_body_size 60m` is active and reload NGINX. Application limits still apply. |
| Upload fails with another error | Check Cloudinary credentials, outbound HTTPS connectivity, and API logs. PDFs may require enabling Cloudinary PDF delivery. |
| Certificate issuance or renewal fails | Verify A/AAAA records, port 80 access, NGINX configuration, and the Certbot renewal dry run. |
| Changes do not appear | Rebuild the frontend and copy `frontend/dist/.` into `/var/www/pspba-public/`; restart the API for backend changes. |

Useful logs and checks:

```bash
sudo journalctl -u pspba-api -f
sudo tail -n 100 /var/log/nginx/error.log
sudo nginx -t
sudo ss -ltnp
```

Do not paste environment files, database passwords, JWT secrets, or Cloudinary API secrets into public troubleshooting reports.
