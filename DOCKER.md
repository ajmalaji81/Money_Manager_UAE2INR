# Deploy with Docker (VPS) – https://moneymanager.ajmalaji.tech

Use this if `187.126.126.213` is a **VPS** (a server you control). For normal shared hosting, use `HOSTINGER.md` instead.

One-time on the server (Hostinger VPS: pick the "Ubuntu + Docker" template, or install Docker first), via the browser terminal or `ssh root@187.126.126.213`:

```bash
git clone -b claude/confident-dirac-addggs https://github.com/ajmalaji81/Money_Manager_UAE2INR.git money && cd money
cp .env.example .env
nano .env        # change the two passwords; keep DOMAIN=moneymanager.ajmalaji.tech
docker compose up -d --build
```

Open https://moneymanager.ajmalaji.tech. The first load may take a minute while the HTTPS certificate is issued.

Requirements: the DNS A record for `moneymanager` points to the VPS IP (already set), and ports 80 and 443 are free (stop Apache/Nginx if the VPS template installed one).

Update later: `git pull && docker compose up -d --build`. Your accounts and data live in the `dbdata` Docker volume and survive updates.
Backup: `docker compose exec db sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" money' > backup.sql`
