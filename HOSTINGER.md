# Put Money Manager on Hostinger (with email + password login)

You need: a Hostinger hosting plan (any plan with PHP and MySQL) and a domain or the free temporary domain.

## 1. Create the database
1. Log in to **hPanel** → **Databases** → **MySQL Databases**.
2. Create a new database. Write down the **database name**, **user name** and **password** you choose.

## 2. Upload the app
1. hPanel → **Files** → **File Manager** → open **public_html**.
2. Upload `hostinger-upload.zip` (from this repo) and click **Extract**. You should now see `index.html`, `app.js`, and an `api` folder directly inside `public_html`.

## 3. Connect the app to your database
1. In File Manager open the `api` folder. Copy `config.sample.php` and name the copy `config.php`.
2. Edit `config.php`: replace the database name, user and password with the ones from step 1. Keep `host` as `localhost`. Save.

## 4. Turn on HTTPS (important: passwords travel over this connection)
hPanel → **Security** → **SSL** → install the free SSL for your domain, and turn on "Force HTTPS".

## 5. Open it
Go to `https://your-domain/` on your phone, tap **Create account**, and start. Use "Add to Home screen" to install it like an app.

## Notes
- Tables are created automatically on first use.
- `api/config.php` holds your database password. Never share it. It is blocked from browser access by `api/.htaccess`.
- To turn accounts off, set `window.MM_API = ''` in `config.js`.
