"""Money Manager (AED <-> INR) - Python web app.

Serves the existing frontend and the single JSON endpoint that app.js calls:
POST /api  {action: register|login|logout|forgot|reset|request_access|approve|get|put|rate, token, ...}
Data is stored in MySQL / MariaDB (local container or Hostinger).
"""
import hashlib
import json
import logging
import os
import re
import secrets
import smtplib
import ssl
import sys
import threading
import time
import urllib.request
from contextlib import contextmanager
from email.message import EmailMessage
from pathlib import Path

import pymysql
from flask import Flask, Response, abort, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

ROOT = Path(__file__).resolve().parent.parent

try:  # lets "python server/app.py" pick up .env without Docker
    from dotenv import load_dotenv

    load_dotenv(ROOT / ".env")
except ImportError:
    pass


def env(name, default=""):
    return os.environ.get(name) or default


DB = dict(
    host=env("DB_HOST", "127.0.0.1"),
    port=int(env("DB_PORT", "3306")),
    user=env("DB_USER", "money"),
    password=env("DB_PASSWORD"),
    database=env("DB_NAME", "money_manager"),
)
ALLOW_REGISTRATION = env("ALLOW_REGISTRATION", "1") == "1"
SESSION_DAYS = int(env("SESSION_DAYS", "90"))
MAX_BODY = 15 * 1024 * 1024

# password-reset mail. APP_URL is fixed configuration: never build links from the Host header
APP_URL = env("APP_URL").rstrip("/")
SMTP_HOST = env("SMTP_HOST")
SMTP_PORT = int(env("SMTP_PORT", "465"))
SMTP_SECURITY = env("SMTP_SECURITY", "ssl")  # ssl | starttls | none
SMTP_USER = env("SMTP_USER")
SMTP_PASSWORD = env("SMTP_PASSWORD")
MAIL_FROM = env("MAIL_FROM") or SMTP_USER
RESET_MINUTES = 60

# account maximum: after this many, new people ask the owner for access
MAX_ACCOUNTS = int(env("MAX_ACCOUNTS", "20"))
ADMIN_EMAIL = env("ADMIN_EMAIL") or MAIL_FROM
APPROVE_DAYS = 7
MAX_PENDING = 100

# Only these files are ever served. Never serve the project root: it holds .env.
PUBLIC_FILES = {"index.html", "app.js", "icons.js", "styles.css", "manifest.webmanifest", "sw.js", "icons/icon.svg"}

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = MAX_BODY
if env("TRUST_PROXY") == "1":
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)
log = logging.getLogger("money")


class ApiError(Exception):
    def __init__(self, status, message, **extra):
        super().__init__(message)
        self.status, self.body = status, {"error": message, **extra}


# ---------- database ----------
SCHEMA = (
    """CREATE TABLE IF NOT EXISTS mm_users (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(190) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
    """CREATE TABLE IF NOT EXISTS mm_sessions (
        token_hash CHAR(64) PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        expires_at BIGINT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES mm_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
    """CREATE TABLE IF NOT EXISTS mm_data (
        user_id INT UNSIGNED PRIMARY KEY,
        data LONGTEXT NOT NULL,
        version BIGINT NOT NULL,
        saved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES mm_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
    """CREATE TABLE IF NOT EXISTS mm_resets (
        token_hash CHAR(64) PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        expires_at BIGINT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES mm_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
    """CREATE TABLE IF NOT EXISTS mm_access_requests (
        email VARCHAR(190) PRIMARY KEY,
        note VARCHAR(300) NOT NULL DEFAULT '',
        token_hash CHAR(64) NULL,
        expires_at BIGINT NULL,
        approved TINYINT NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""",
)
_schema_ready = False
_schema_lock = threading.Lock()


def connect():
    return pymysql.connect(
        **DB,
        charset="utf8mb4",  # categories are full of emoji
        autocommit=True,
        connect_timeout=10,
        read_timeout=30,
        write_timeout=30,
    )


@contextmanager
def cursor():
    global _schema_ready
    conn = connect()
    try:
        with conn.cursor() as cur:
            if not _schema_ready:
                with _schema_lock:
                    for statement in SCHEMA:
                        cur.execute(statement)
                    _schema_ready = True
            yield cur
    finally:
        conn.close()


# ---------- accounts ----------
_failures = {}  # (ip, email) -> [timestamps]; per process, so run one gunicorn worker
_failures_lock = threading.Lock()
FAIL_LIMIT, FAIL_WINDOW = 8, 15 * 60
DUMMY_HASH = generate_password_hash(secrets.token_hex(16))


def recent_failures(key):
    now = time.time()
    with _failures_lock:
        hits = [t for t in _failures.get(key, []) if now - t < FAIL_WINDOW]
        if hits:
            _failures[key] = hits
        else:
            _failures.pop(key, None)
        return len(hits)


def add_failure(key):
    with _failures_lock:
        _failures.setdefault(key, []).append(time.time())


# sign-up stays open, but one visitor can only create a few accounts per hour
REGISTER_LIMIT, REGISTER_WINDOW = int(env("REGISTER_LIMIT", "5")), 60 * 60
_signups = {}  # ip -> [timestamps]


def take_signup_slot(ip):
    now = time.time()
    with _failures_lock:  # checking and counting together stops parallel requests slipping through
        for key in list(_signups):
            _signups[key] = [t for t in _signups[key] if now - t < REGISTER_WINDOW]
            if not _signups[key]:
                del _signups[key]
        if len(_signups.get(ip, [])) >= REGISTER_LIMIT:
            raise ApiError(429, "Too many new accounts from your network. Try again in an hour.")
        _signups.setdefault(ip, []).append(now)


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


def new_session(cur, user_id):
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    cur.execute("DELETE FROM mm_sessions WHERE expires_at < %s", (now,))
    cur.execute(
        "INSERT INTO mm_sessions (token_hash, user_id, expires_at) VALUES (%s, %s, %s)",
        (hash_token(token), user_id, now + SESSION_DAYS * 86400),
    )
    return token


def require_user(cur, body):
    token = body.get("token")
    if isinstance(token, str) and token:
        cur.execute(
            "SELECT user_id FROM mm_sessions WHERE token_hash = %s AND expires_at > %s",
            (hash_token(token), int(time.time())),
        )
        row = cur.fetchone()
        if row:
            return row[0]
    raise ApiError(401, "Please log in again")


def clean_email(value):
    if not isinstance(value, str):
        raise ApiError(400, "Enter a valid email address")
    email = value.strip().lower()
    if len(email) > 190 or not re.fullmatch(r"[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+", email):
        raise ApiError(400, "Enter a valid email address")
    return email


def check_password(value):
    if not isinstance(value, str) or not value or len(value) > 200:
        raise ApiError(400, "Enter a password (200 characters at most)")
    return value


def check_new_password(value):
    if len(check_password(value)) < 8:
        raise ApiError(400, "Password must be at least 8 characters")
    return value


def credentials(body):
    return clean_email(body.get("email")), check_password(body.get("password"))


_register_lock = threading.Lock()  # one worker, so this stops parallel sign-ups passing the maximum


def is_full(cur):
    cur.execute("SELECT COUNT(*) FROM mm_users")
    return cur.fetchone()[0] >= MAX_ACCOUNTS


def may_register(cur, email):
    cur.execute("SELECT 1 FROM mm_users WHERE email = %s", (email,))
    if cur.fetchone() or not is_full(cur):  # an existing email gets the "already exists" answer
        return True
    cur.execute("SELECT 1 FROM mm_access_requests WHERE email = %s AND approved = 1", (email,))
    return bool(cur.fetchone())


def do_register(body):
    if not ALLOW_REGISTRATION:
        raise ApiError(403, "New accounts are switched off on this server")
    email, password = credentials(body)
    check_new_password(password)
    with _register_lock, cursor() as cur:
        if not may_register(cur, email):
            raise ApiError(403, "All account places are taken. You can request access.", full=True)
        take_signup_slot(request.remote_addr)
        try:
            cur.execute(
                "INSERT INTO mm_users (email, password_hash) VALUES (%s, %s)",
                (email, generate_password_hash(password)),
            )
        except pymysql.err.IntegrityError:
            raise ApiError(400, "An account with this email already exists")
        user_id = cur.lastrowid
        cur.execute("DELETE FROM mm_access_requests WHERE email = %s", (email,))
        return {"token": new_session(cur, user_id), "email": email}


def do_login(body):
    email, password = credentials(body)
    key = (request.remote_addr, email)
    if recent_failures(key) >= FAIL_LIMIT:
        raise ApiError(429, "Too many attempts. Wait 15 minutes and try again.")
    with cursor() as cur:
        cur.execute("SELECT id, password_hash FROM mm_users WHERE email = %s", (email,))
        row = cur.fetchone()
        if not check_password_hash(row[1] if row else DUMMY_HASH, password) or not row:
            add_failure(key)
            raise ApiError(400, "Wrong email or password")
        return {"token": new_session(cur, row[0]), "email": email}


def do_logout(body):
    token = body.get("token")
    if isinstance(token, str) and token:
        with cursor() as cur:
            cur.execute("DELETE FROM mm_sessions WHERE token_hash = %s", (hash_token(token),))
    return {"ok": True}


# ---------- forgotten password ----------
def send_mail(to, subject, text):
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = MAIL_FROM, to, subject
    message.set_content(text)
    if SMTP_SECURITY == "ssl":
        server = smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=20, context=ssl.create_default_context())
    else:
        server = smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=20)
    with server:
        if SMTP_SECURITY == "starttls":
            server.starttls(context=ssl.create_default_context())
        if SMTP_USER:
            server.login(SMTP_USER, SMTP_PASSWORD)
        server.send_message(message)


def send_reset_link(email):
    # runs in the background, so the reply takes the same time whether or not the account exists
    try:
        with cursor() as cur:
            cur.execute("SELECT id FROM mm_users WHERE email = %s", (email,))
            row = cur.fetchone()
            if not row:
                return
            token = secrets.token_urlsafe(32)
            now = int(time.time())
            cur.execute("DELETE FROM mm_resets WHERE expires_at < %s", (now,))
            cur.execute(
                "INSERT INTO mm_resets (token_hash, user_id, expires_at) VALUES (%s, %s, %s)",
                (hash_token(token), row[0], now + RESET_MINUTES * 60),
            )
        # the token sits after "#", so it never reaches server or proxy logs
        send_mail(
            email,
            "Money Manager: set a new password",
            f"Someone asked to reset the password of your Money Manager account.\n\n"
            f"Open this link within {RESET_MINUTES} minutes to set a new password:\n"
            f"{APP_URL}/#reset={token}\n\n"
            "If it was not you, ignore this email. Your password stays the same.\n",
        )
    except Exception:
        log.exception("Could not send a password reset email")


def do_forgot(body):
    if not (SMTP_HOST and MAIL_FROM and APP_URL):
        raise ApiError(503, "Password reset by email is not set up on this server yet")
    email = clean_email(body.get("email"))
    for key, limit in ((("forgot-ip", request.remote_addr), 10), (("forgot", email), 3)):
        if recent_failures(key) >= limit:
            raise ApiError(429, "Too many requests. Wait 15 minutes and try again.")
        add_failure(key)
    threading.Thread(target=send_reset_link, args=(email,), daemon=True).start()
    return {"ok": True}


def do_reset(body):
    token = body.get("reset_token")
    password = check_new_password(body.get("password"))
    invalid = ApiError(400, "This reset link is invalid or has expired. Ask for a new one.")
    if not isinstance(token, str) or not token:
        raise invalid
    with cursor() as cur:
        cur.execute(
            "SELECT u.id, u.email FROM mm_resets r JOIN mm_users u ON u.id = r.user_id "
            "WHERE r.token_hash = %s AND r.expires_at > %s",
            (hash_token(token), int(time.time())),
        )
        row = cur.fetchone()
        # deleting first means a link can only ever be used once
        if not row or not cur.execute("DELETE FROM mm_resets WHERE token_hash = %s", (hash_token(token),)):
            raise invalid
        user_id, email = row
        cur.execute("UPDATE mm_users SET password_hash = %s WHERE id = %s", (generate_password_hash(password), user_id))
        cur.execute("DELETE FROM mm_resets WHERE user_id = %s", (user_id,))
        cur.execute("DELETE FROM mm_sessions WHERE user_id = %s", (user_id,))  # sign out every device
        with _failures_lock:
            for key in [k for k in _failures if k[1] == email]:
                del _failures[key]
        return {"token": new_session(cur, user_id), "email": email}


# ---------- access requests (when all account places are taken) ----------
def mail_ready():
    return bool(SMTP_HOST and MAIL_FROM and APP_URL)


def send_request_to_owner(email):
    token = secrets.token_urlsafe(32)
    try:
        with cursor() as cur:
            cur.execute("SELECT note FROM mm_access_requests WHERE email = %s AND approved = 0", (email,))
            row = cur.fetchone()
            if not row:
                return
            cur.execute(
                "UPDATE mm_access_requests SET token_hash = %s, expires_at = %s WHERE email = %s",
                (hash_token(token), int(time.time()) + APPROVE_DAYS * 86400, email),
            )
        try:
            send_mail(
                ADMIN_EMAIL,
                "Money Manager: account request",
                f"All {MAX_ACCOUNTS} account places are taken, and someone asks for access.\n\n"
                f"Email: {email}\nNote: {row[0] or '-'}\n\n"
                f"To review it, open this link within {APPROVE_DAYS} days:\n{APP_URL}/#approve={token}\n\n"
                "Nothing happens unless you press Approve. To refuse, ignore this email.\n",
            )
        except Exception:
            with cursor() as cur:  # forget the token, so asking again sends a new email
                cur.execute("UPDATE mm_access_requests SET token_hash = NULL WHERE email = %s", (email,))
            raise
    except Exception:
        log.exception("Could not email an access request")


def send_approval(email):
    try:
        send_mail(
            email,
            "Money Manager: your request was approved",
            f"You can now create your account with this email address:\n{APP_URL}\n",
        )
    except Exception:
        log.exception("Could not send an approval email")


def do_request_access(body):
    email = clean_email(body.get("email"))
    note = " ".join(str(body.get("note") or "").split())[:300]
    for key, limit in ((("request-ip", request.remote_addr), 5), (("request", email), 2)):
        if recent_failures(key) >= limit:
            raise ApiError(429, "Too many requests. Wait 15 minutes and try again.")
        add_failure(key)
    send = False
    with cursor() as cur:
        cur.execute("SELECT 1 FROM mm_users WHERE email = %s", (email,))
        if not cur.fetchone():  # same reply either way, so accounts cannot be probed
            cur.execute("SELECT approved, token_hash, expires_at FROM mm_access_requests WHERE email = %s", (email,))
            row = cur.fetchone()
            if not row:
                cur.execute("SELECT COUNT(*) FROM mm_access_requests WHERE approved = 0")
                if cur.fetchone()[0] < MAX_PENDING:
                    cur.execute("INSERT IGNORE INTO mm_access_requests (email, note) VALUES (%s, %s)", (email, note))
                    send = True
            else:  # ask again only if the owner never got a link that still works
                send = not row[0] and (not row[1] or row[2] < time.time())
    if send and mail_ready() and ADMIN_EMAIL:
        threading.Thread(target=send_request_to_owner, args=(email,), daemon=True).start()
    return {"ok": True}


def do_approve(body):
    token = body.get("approve_token")
    invalid = ApiError(400, "This approval link is invalid, used or expired.")
    if not isinstance(token, str) or not token:
        raise invalid
    with cursor() as cur:
        cur.execute(
            "SELECT email, note FROM mm_access_requests WHERE token_hash = %s AND expires_at > %s",
            (hash_token(token), int(time.time())),
        )
        row = cur.fetchone()
        if not row:
            raise invalid
        if body.get("preview"):
            return {"email": row[0], "note": row[1]}
        if not cur.execute(
            "UPDATE mm_access_requests SET approved = 1, token_hash = NULL WHERE token_hash = %s", (hash_token(token),)
        ):
            raise invalid
    if mail_ready():
        threading.Thread(target=send_approval, args=(row[0],), daemon=True).start()
    return {"email": row[0]}


def command(args):
    """On the server:  python server/app.py requests   |   python server/app.py approve someone@example.com"""
    with cursor() as cur:
        if args == ["requests"]:
            cur.execute("SELECT COUNT(*) FROM mm_users")
            print(f"Accounts: {cur.fetchone()[0]} of {MAX_ACCOUNTS}")
            cur.execute("SELECT email, note, approved, created_at FROM mm_access_requests ORDER BY created_at")
            for email, note, approved, created in cur.fetchall():
                print(f"{created}  {'approved' if approved else 'waiting '}  {email}  {note}")
        elif len(args) == 2 and args[0] == "approve":
            email = args[1].strip().lower()
            cur.execute(
                "INSERT INTO mm_access_requests (email, approved) VALUES (%s, 1) "
                "ON DUPLICATE KEY UPDATE approved = 1, token_hash = NULL",
                (email,),
            )
            if mail_ready():
                send_approval(email)
            print(f"Approved {email}. They can now create an account.")
        else:
            print(command.__doc__)


# ---------- cloud save ----------
def read_data(cur, user_id):
    cur.execute("SELECT data, version FROM mm_data WHERE user_id = %s", (user_id,))
    row = cur.fetchone()
    return {"data": row[0], "updated_at": row[1]} if row else {"data": None, "updated_at": 0}


def do_get(body):
    with cursor() as cur:
        return read_data(cur, require_user(cur, body))


def do_put(body):
    with cursor() as cur:
        user_id = require_user(cur, body)
        data, base = body.get("data"), body.get("base", 0)
        try:
            valid = isinstance(data, str) and isinstance(json.loads(data), dict)
        except ValueError:
            valid = False
        if not valid or not isinstance(base, int):
            raise ApiError(400, "Invalid data")

        current = read_data(cur, user_id)
        version = current["updated_at"] + 1
        if current["data"] is None:
            try:
                cur.execute(
                    "INSERT INTO mm_data (user_id, data, version) VALUES (%s, %s, %s)",
                    (user_id, data, version),
                )
                return {"updated_at": version}
            except pymysql.err.IntegrityError:  # another device saved first
                pass
        elif body.get("force"):
            cur.execute(
                "UPDATE mm_data SET data = %s, version = version + 1 WHERE user_id = %s",
                (data, user_id),
            )
            return {"updated_at": read_data(cur, user_id)["updated_at"]}
        elif cur.execute(
            # the version test inside the UPDATE makes two simultaneous saves safe
            "UPDATE mm_data SET data = %s, version = %s WHERE user_id = %s AND version = %s",
            (data, version, user_id, base),
        ):
            return {"updated_at": version}
        raise ApiError(409, "Your account has newer data", **read_data(cur, user_id))


# ---------- Wise rate ----------
WISE_URL = "https://wise.com/rates/live?source=AED&target=INR"
RATE_TTL = 30 * 60
_rate = {"value": None, "at": 0.0}


def do_rate(body):
    if _rate["value"] and time.time() - _rate["at"] < RATE_TTL:
        return {"rate": _rate["value"]}
    try:
        req = urllib.request.Request(WISE_URL, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=8) as res:
            value = float(json.load(res)["value"])
        if not 1 < value < 1000:
            raise ValueError(f"implausible rate {value}")
    except Exception as exc:  # the app falls back to the market rate
        log.warning("Wise rate unavailable: %s", exc)
        raise ApiError(502, "Wise rate is unavailable")
    _rate.update(value=value, at=time.time())
    return {"rate": value}


# every currency against USD, read from Wise (cached for 5 minutes per pair)
RATES_TTL = 5 * 60
_pairs = {}


def _wise(src, dst):
    key = f"{src}>{dst}"
    hit = _pairs.get(key)
    if hit and time.time() - hit[1] < RATES_TTL:
        return hit[0]
    req = urllib.request.Request(
        f"https://wise.com/rates/live?source={src}&target={dst}",
        headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=8) as res:
        value = float(json.load(res)["value"])
    if not value > 0:
        raise ValueError(f"implausible rate {value}")
    _pairs[key] = (value, time.time())
    return value


def do_rates(body):
    import re
    from concurrent.futures import ThreadPoolExecutor

    code = re.compile(r"^[A-Z]{3}$")
    curs = sorted({c for c in (body.get("curs") or []) if isinstance(c, str) and code.match(c)} - {"USD"})[:60]
    pairs = []
    for p in (body.get("pairs") or [])[:20]:
        if isinstance(p, list) and len(p) == 2 and all(isinstance(c, str) and code.match(c) for c in p) and p[0] != p[1]:
            pairs.append((p[0], p[1]))

    def one(job):
        try:
            return job, _wise(*job)
        except Exception as exc:  # the app fills gaps from the market rate
            log.warning("Wise %s>%s unavailable: %s", job[0], job[1], exc)
            return job, None

    jobs = [("USD", c) for c in curs] + pairs
    with ThreadPoolExecutor(8) as pool:
        got = dict(pool.map(one, jobs))
    per = {"USD": 1.0}
    for c in curs:
        if got.get(("USD", c)):
            per[c] = got[("USD", c)]
    if len(per) < 2:
        raise ApiError(502, "Wise rates are unavailable")
    direct = {f"{a}>{b}": got[(a, b)] for a, b in pairs if got.get((a, b))}
    return {"per": per, "direct": direct, "source": "Wise"}


ACTIONS = {
    "register": do_register,
    "login": do_login,
    "logout": do_logout,
    "forgot": do_forgot,
    "reset": do_reset,
    "request_access": do_request_access,
    "approve": do_approve,
    "get": do_get,
    "put": do_put,
    "rate": do_rate,
    "rates": do_rates,
}


# ---------- routes ----------
@app.post("/api")
def api():
    # requiring a JSON content type blocks cross-site form posts
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        raise ApiError(400, "Invalid request")
    action = ACTIONS.get(str(body.get("action")))
    if not action:
        raise ApiError(400, "Unknown action")
    return jsonify(action(body))


@app.get("/health")
def health():
    with cursor() as cur:
        cur.execute("SELECT 1")
    return jsonify(ok=True)


@app.get("/config.js")
def config_js():
    # overrides the static config.js (offline mode) to switch accounts on
    return Response("window.MM_API = '/api';\n", mimetype="application/javascript")


@app.get("/")
@app.get("/<path:name>")
def static_files(name="index.html"):
    if name not in PUBLIC_FILES:
        abort(404)
    return send_from_directory(ROOT, name)


@app.after_request
def headers(res):
    res.headers["X-Content-Type-Options"] = "nosniff"
    res.headers["X-Frame-Options"] = "DENY"
    res.headers["Referrer-Policy"] = "same-origin"
    res.headers["Cache-Control"] = "no-store" if request.path == "/api" else "no-cache"
    return res


@app.errorhandler(ApiError)
def api_error(err):
    return jsonify(err.body), err.status


@app.errorhandler(Exception)
def unexpected(err):
    if isinstance(err, HTTPException):
        message = "Your data is too large to save" if err.code == 413 else err.name
        return jsonify(error=message), err.code
    log.exception("Request failed")
    if isinstance(err, pymysql.err.MySQLError):
        return jsonify(error="The database is not reachable right now"), 503
    return jsonify(error="Something went wrong"), 500


if __name__ == "__main__":
    if sys.argv[1:]:
        command(sys.argv[1:])
        sys.exit()
    app.run(host="127.0.0.1", port=int(env("APP_PORT", "8765")))
