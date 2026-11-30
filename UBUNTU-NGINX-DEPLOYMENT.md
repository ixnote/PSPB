# Deploy PSPBA on Ubuntu with NGINX

This guide deploys this repository on a single Ubuntu 24.04 LTS server without Docker. NGINX serves the React build and forwards `/api/` requests to the Express API. PostgreSQL runs on the same server, and systemd starts the API after reboots and restarts it after failures.

The backend runs JavaScript directly; it does not need a compilation step. Only the frontend needs building. Run commands in order, using Bash on the Ubuntu server unless a step says otherwise.

## 1. Prepare your server and domain

You need:

- An Ubuntu 24.04 LTS server with SSH access and a user with `sudo` privileges.
- A domain you control and access to its DNS records.
- Access to this Git repository, including your latest local changes committed and pushed.
- Cloudinary credentials for file uploads.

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
sudo apt install -y nginx postgresql postgresql-contrib postgresql-client git curl ca-certificates build-essential ufw snapd cron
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
sudo systemctl enable --now postgresql nginx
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

In your hosting provider's firewall, also allow TCP ports 80 and 443 publicly and your SSH port from your administration IP. Do not open ports 4000 or 5432. The current API listens on all interfaces, so the firewall is needed to prevent direct public access to it.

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

## 5. Create the PostgreSQL database

Generate a database password and save it in a password manager:

```bash
openssl rand -hex 32
sudo -u postgres psql
```

At the PostgreSQL prompt, run:

```sql
CREATE ROLE pspba LOGIN;
\password pspba
CREATE DATABASE pspba OWNER pspba;
\q
```

Enter your generated password at the hidden password prompts. Using hexadecimal avoids URL encoding issues when placing the password in `DATABASE_URL`.

Verify that PostgreSQL is only reachable locally:

```bash
sudo ss -ltnp | grep ':5432'
```

Expect loopback addresses such as `127.0.0.1` and `::1`. If it listens on a public address, set `listen_addresses = 'localhost'` in the active PostgreSQL configuration and restart PostgreSQL before proceeding. Find that configuration with `sudo -u postgres psql -tAc 'SHOW config_file;'`.

## 6. Configure the backend environment and storage

```bash
sudo install -d -o pspba -g pspba -m 700 /var/lib/pspba/uploads /var/lib/pspba/document-backups
sudo install -o pspba -g pspba -m 600 /var/www/pspba/backend/.env.example /var/www/pspba/backend/.env
openssl rand -hex 48
sudo nano /var/www/pspba/backend/.env
```

Use the last generated value for `JWT_SECRET`, and set:

```dotenv
NODE_ENV=production
PORT=4000
DATABASE_URL=postgresql://pspba:YOUR_DATABASE_PASSWORD@127.0.0.1:5432/pspba
JWT_SECRET=YOUR_GENERATED_JWT_SECRET
CORS_ORIGIN=https://example.com
UPLOAD_DIR=/var/lib/pspba/uploads
LOCAL_BACKUP_DIR=/var/lib/pspba/document-backups
CLOUDINARY_CLOUD_NAME=YOUR_CLOUDINARY_CLOUD_NAME
CLOUDINARY_API_KEY=YOUR_CLOUDINARY_API_KEY
CLOUDINARY_API_SECRET=YOUR_CLOUDINARY_API_SECRET
CLOUDINARY_FOLDER=pspba
```

Replace every placeholder. For the backup script in step 12, keep this file compatible with both dotenv and Bash: use literal `KEY=value` assignments, single-quote values containing spaces or shell characters, and avoid shell expressions or variable references. Keep secrets out of Git and out of frontend files.

The backend reads `backend/.env` when started from the backend directory; a root `.env` alone is insufficient. Cloudinary credentials are required for all new uploads, including images, documents, and application attachments. Documents also retain local backup copies. Configure the optional SMTP variables from `backend/.env.example` if you need application emails.

If you are migrating an existing installation, restore its database and copy its legacy uploads and document backups into these directories, preserving ownership by `pspba`. Do not serve these private storage directories directly through NGINX; existing API routes enforce file access permissions. Remote Cloudinary assets need their own backup strategy.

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
After=network-online.target postgresql.service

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
ProtectSystem=strict
ReadWritePaths=/var/lib/pspba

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

## 12. Set up daily backups

Back up PostgreSQL and `/var/lib/pspba`, which contains legacy uploads and local document copies. The following standalone script stops on pipeline failures and keeps 30 days of local backups. It does not use the repository's backup helper.

```bash
sudo install -d -o pspba -g pspba -m 700 /var/backups/pspba
sudo tee /usr/local/sbin/pspba-backup > /dev/null <<'EOF'
#!/bin/bash
set -euo pipefail
umask 077
set -a
source /var/www/pspba/backend/.env
set +a
stamp=$(date -u +%Y%m%dT%H%M%SZ)
destination=/var/backups/pspba
pg_dump "$DATABASE_URL" | gzip > "$destination/database-$stamp.sql.gz.partial"
gzip -t "$destination/database-$stamp.sql.gz.partial"
mv "$destination/database-$stamp.sql.gz.partial" "$destination/database-$stamp.sql.gz"
tar -czf "$destination/files-$stamp.tar.gz.partial" -C /var/lib pspba
mv "$destination/files-$stamp.tar.gz.partial" "$destination/files-$stamp.tar.gz"
find "$destination" -type f \( -name 'database-*.sql.gz' -o -name 'files-*.tar.gz' \) -mtime +30 -delete
EOF
sudo chmod 755 /usr/local/sbin/pspba-backup
sudo -u pspba /usr/local/sbin/pspba-backup
sudo tee /etc/cron.d/pspba-backup > /dev/null <<'EOF'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
0 2 * * * pspba /usr/local/sbin/pspba-backup
EOF
sudo chmod 644 /etc/cron.d/pspba-backup
sudo systemctl enable --now cron
```

The job runs at 02:00 in the server's timezone; check `timedatectl`, and use `sudo timedatectl set-timezone Africa/Lagos` if you want Nigerian local time.

Monitor job failures through cron mail or your monitoring system, and copy completed backups to encrypted off-server storage. Keep a separate secure copy of `backend/.env` and the NGINX/systemd configurations. Cloudinary files are remote and are not included in these archives. Database and filesystem snapshots are sequential; schedule during quiet periods or pause writes when a strictly consistent snapshot is required.

Test restores regularly into a separate database and temporary directory. The database archive is gzipped plain SQL: restore with `gunzip -c BACKUP.sql.gz | psql YOUR_TEST_DATABASE_URL`, using Bash `set -o pipefail` to catch failures. Do not point a restore test at the live database.

## 13. Deploy future updates

Use a short maintenance window: this procedure restarts the API and replaces the frontend build. Back up first and record the current commit so you can identify the previous release.

```bash
cd /var/www/pspba
sudo -u pspba /usr/local/sbin/pspba-backup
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

| Symptom | What to check |
| --- | --- |
| NGINX returns 502 | `sudo systemctl status pspba-api`; `sudo journalctl -u pspba-api -n 100 --no-pager`; local API health check. |
| Health reports `db: "error"` | PostgreSQL service, database password, `DATABASE_URL`, and local connection access. HTTP 200 alone is insufficient. |
| Frontend returns 403 | Confirm `/var/www/pspba-public/index.html` exists and NGINX can traverse directories and read files. |
| Refreshing `/admin/login` returns 404 | Confirm the active server block has `try_files $uri $uri/ /index.html`. |
| API requests return HTML | Check that `/api/` is proxied in the active NGINX configuration and `proxy_pass` has no trailing slash. |
| Upload returns 413 | Confirm `client_max_body_size 60m` is active and reload NGINX. Application limits still apply. |
| Upload fails with another error | Check Cloudinary credentials, outbound HTTPS connectivity, API logs, and storage permissions. PDFs may require enabling Cloudinary PDF delivery. |
| API cannot write local backups | Check ownership of `/var/lib/pspba` and ensure paths match the service's `ReadWritePaths`. |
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
