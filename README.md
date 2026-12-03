# Money Manager AED ⇄ INR

Python (Flask) web app with accounts and cloud save in MySQL, packaged with Docker.
Opening `index.html` directly still works offline, with data kept in the browser only.

## 1. Test on this computer (Docker + local database)

```powershell
copy .env.example .env      # then set DB_PASSWORD
docker compose up -d --build
```

Open http://localhost:8765 and create an account. Stop with `docker compose down`
(data is kept; `docker compose down -v` deletes the local database).

## 2. Use your Hostinger database

1. hPanel → **Databases → Management**: create a database and user. Note the name, user and password.
2. hPanel → **Databases → Remote MySQL**: add the public IP of the machine that runs Docker
   (your PC or your VPS) for that database. Note the MySQL hostname shown there.
3. In `.env`: delete the `COMPOSE_PROFILES=localdb` line and set `DB_HOST`, `DB_NAME`,
   `DB_USER`, `DB_PASSWORD`. `localhost` will not work as `DB_HOST` from a container.
4. If the local test database is running, stop it first (its data is kept):
   `docker compose --profile localdb stop db`. Then run `docker compose up -d --build`.
5. Check http://localhost:8765/health → `{"ok":true}`.

The tables (`mm_users`, `mm_sessions`, `mm_data`) are created automatically.

Notes:
- A home internet IP can change. If `/health` stops working, update it in Remote MySQL.
- The remote MySQL connection is not set up to use TLS. Running the app on a server close to
  the database is safer and faster than connecting from home.

## 3. Put it online (Hostinger VPS)

Docker needs a **VPS**; Hostinger shared/web hosting plans are not meant to run containers.

1. Point a domain or subdomain (DNS A record) at the VPS IP.
2. Copy the project to the VPS (`git clone`), create `.env` with the database values, and add:
   ```
   COMPOSE_PROFILES=https
   DOMAIN=money.example.com
   TRUST_PROXY=1
   ```
   To keep the database in Docker on the VPS instead, use `COMPOSE_PROFILES=https,localdb` and `DB_HOST=db`.
3. Open ports 80 and 443, then run `docker compose up -d --build`.
4. Create your account, set `ALLOW_REGISTRATION=0`, and run `docker compose up -d` again.

Do not log in over plain `http://` on a public address; your password would travel unencrypted.

## Live site: moneymanager.ajmalaji.tech

DNS: `A  moneymanager  187.126.126.213`. That server already runs Traefik, so use
`docker-compose.traefik.yml` (not the Caddy profile above).

In hPanel, create the database and allow `187.126.126.213` under **Remote MySQL**. Then on the server:

```bash
git clone https://github.com/ajmalaji81/Money_Manager_UAE2INR.git /docker/moneymanager
cd /docker/moneymanager
sh deploy.sh      # first run only creates .env
nano .env         # fill in DB_HOST, DB_NAME, DB_USER, DB_PASSWORD
sh deploy.sh
```

Then create your account at https://moneymanager.ajmalaji.tech, set `ALLOW_REGISTRATION=0`
in `.env`, and run `docker compose up -d`.

Update later with `git pull && sh deploy.sh`.

### Database on the server instead

In `.env` use `COMPOSE_PROFILES=localdb`, `DB_HOST=db` and a long random `DB_PASSWORD`.
Back it up regularly and keep a copy off the server:

```bash
cd /docker/moneymanager
docker compose exec -T db sh -c 'mysqldump --no-tablespaces -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' > backup.sql
```

### Sharing the server with other apps

Money Manager has its own folder, Compose project (`moneymanager`), containers, network and
database. The web app is limited to 384 MB memory and half a CPU, a database on the server to
768 MB and three quarters of a CPU, and each keeps at most 30 MB of logs.
Traefik and the server hardware are still shared. Run `docker compose` commands only from
`/docker/moneymanager`, never run `docker system prune` on this server, and never point `DB_*`
at another app's database.

## Accounts, offline use and forgotten passwords

- **Separate data per email.** On the server every account has its own record, and in the browser each
  account has its own copy. When logged out the web app shows only the login screen. Entries made earlier
  without an account stay on the device; after logging in, Settings offers to export or delete them.
- **Offline.** Open the site once while online. After that it loads without a connection, entries are
  saved on the device and sent when the connection returns. Logging in, registering and password
  reset need internet. Offline entries use the last known rate.
- **Sign-up limit.** One network address can create 5 accounts per hour (`REGISTER_LIMIT` in `.env`).
  Restarting the app resets the count.
- **Account maximum.** 20 accounts (`MAX_ACCOUNTS` in `.env`). After that, sign-up offers
  **Request access**. The request is saved and emailed to `ADMIN_EMAIL` (asked by `setup-mail.sh`);
  open the link and press Approve. Without email, on the server:
  `docker compose exec web python server/app.py requests` and
  `docker compose exec web python server/app.py approve someone@example.com`.
- **Forgot password.** Needs a mailbox (hPanel → Emails). On the server run `sh setup-mail.sh`; it asks
  for the mailbox password, stores it only in `.env`, and sends a test email. Links work once, for 1 hour.

## Credit card wallets

Wallets → ＋ → **Credit card**: set the credit limit and any amount already owed. The card shows what is
owed and what is available, turns amber from 80% and red over the limit, and asks before saving an
expense that goes over. **Pay card bill** moves money from a cash or bank wallet to the card; it is not
counted as income or expense.

**Separate balances:** card spending counts as expense but does not reduce the wallets closing balance.
The wallet balance drops when you pay the bill. Transactions and Wallets show the credit card balance on its own.

**Bill generation day:** the bill includes entries dated up to and on that day. The card shows the bill amount,
what is left to pay by the due day, and the unbilled spending for the next bill. With a bill day set, the
reminder shows what is left on the bill.

**Due date reminder:** give a card a payment due day and how many days before to remind. A banner shows on
Transactions and Wallets while money is owed, until a card payment is recorded or you press **Done for this
month**. A missed date stays in red for a week. Reminders appear only when the app is opened.

## Moving your existing data

Offline/browser data is separate from the new address. In the old copy use
**Settings → Backup → Export**, then in the new app log in and use **Import**.

## Run without Docker

```powershell
.\venv\Scripts\python.exe -m pip install -r requirements.txt
.\venv\Scripts\python.exe server\app.py
```
This needs a reachable MySQL database in `.env` (`DB_HOST=db` only works inside Docker).

## Troubleshooting

| Problem | Check |
|---|---|
| "The database is not reachable" | `docker compose logs web`; DB_* values; Remote MySQL IP |
| Live site shows 404 | `docker compose ps`; Traefik skips an unhealthy container, e.g. when the database is down |
| Live site shows 502 or 504 | Traefik may not reach the container: check `docker network ls` and the Traefik container's network |
| Save fails with large imported icons | the database's `max_allowed_packet` limit; remove some images |
| Port 8765 already used | change `APP_PORT` in `.env` |

## API

`POST /api` with JSON `{ "action": "register|login|logout|forgot|reset|get|put|rate", "token": "…" }`.
Saves are versioned: if another device saved first, the server answers 409 and the app asks which copy to keep.
