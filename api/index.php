<?php
// Money Manager API: email + password accounts and one saved data blob per user.
// Works on Hostinger shared hosting (PHP + MySQL). SQLite is supported for local testing.
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');

function fail(int $code, string $msg, array $extra = []): void {
    http_response_code($code);
    echo json_encode(['error' => $msg] + $extra);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, 'Use POST.');
$cfgFile = __DIR__ . '/config.php';
if (is_file($cfgFile)) {
    $cfg = require $cfgFile;
} elseif (getenv('MM_DB_NAME')) {   // Docker: settings come from environment variables
    $cfg = ['driver' => 'mysql', 'host' => getenv('MM_DB_HOST') ?: 'db', 'name' => getenv('MM_DB_NAME'), 'user' => getenv('MM_DB_USER'), 'pass' => getenv('MM_DB_PASS')];
} else {
    fail(500, 'Server is not set up yet. Copy api/config.sample.php to api/config.php and fill in your database details.');
}

try {
    if (($cfg['driver'] ?? 'mysql') === 'sqlite') {
        $db = new PDO('sqlite:' . $cfg['sqlite_path']);
        $pk = 'INTEGER PRIMARY KEY AUTOINCREMENT'; $big = 'INTEGER'; $txt = 'TEXT';
    } else {
        $db = new PDO("mysql:host={$cfg['host']};dbname={$cfg['name']};charset=utf8mb4", $cfg['user'], $cfg['pass']);
        $pk = 'INT AUTO_INCREMENT PRIMARY KEY'; $big = 'BIGINT'; $txt = 'LONGTEXT';
    }
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->exec("CREATE TABLE IF NOT EXISTS mm_users (id $pk, email VARCHAR(190) NOT NULL UNIQUE, pass_hash VARCHAR(255) NOT NULL, created_at $big NOT NULL)");
    $db->exec("CREATE TABLE IF NOT EXISTS mm_sessions (token_hash CHAR(64) PRIMARY KEY, user_id INT NOT NULL, expires_at $big NOT NULL)");
    $db->exec("CREATE TABLE IF NOT EXISTS mm_data (user_id INT PRIMARY KEY, data $txt NOT NULL, updated_at $big NOT NULL)");
    $db->exec("CREATE TABLE IF NOT EXISTS mm_cache (k VARCHAR(100) PRIMARY KEY, v $txt NOT NULL, ts $big NOT NULL)");
    $db->exec("CREATE TABLE IF NOT EXISTS mm_attempts (k VARCHAR(255) NOT NULL, ts $big NOT NULL)");
} catch (Throwable $e) {
    fail(500, 'Cannot connect to the database. Check the details in api/config.php.');
}

$in = json_decode((string) file_get_contents('php://input'), true);
if (!is_array($in)) fail(400, 'Bad request.');
$action = (string) ($in['action'] ?? '');
$now = (int) round(microtime(true) * 1000);

function http_get(string $url): ?string {
    $ua = 'Mozilla/5.0 (compatible; MoneyManager)';
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 8, CURLOPT_FOLLOWLOCATION => true, CURLOPT_USERAGENT => $ua, CURLOPT_HTTPHEADER => ['Accept: application/json']]);
        $r = curl_exec($ch); $code = curl_getinfo($ch, CURLINFO_HTTP_CODE); curl_close($ch);
        return ($r !== false && $code === 200) ? (string) $r : null;
    }
    $ctx = stream_context_create(['http' => ['timeout' => 8, 'header' => "Accept: application/json\r\nUser-Agent: $ua\r\n"]]);
    $r = @file_get_contents($url, false, $ctx);
    return $r === false ? null : $r;
}
function q(PDO $db, string $sql, array $p = []): PDOStatement { $s = $db->prepare($sql); $s->execute($p); return $s; }

function newSession(PDO $db, int $uid, int $now): string {
    $token = bin2hex(random_bytes(32));
    q($db, 'INSERT INTO mm_sessions (token_hash, user_id, expires_at) VALUES (?,?,?)', [hash('sha256', $token), $uid, $now + 90 * 86400 * 1000]);
    q($db, 'DELETE FROM mm_sessions WHERE expires_at < ?', [$now]);
    return $token;
}
function authUser(PDO $db, array $in, int $now): int {
    $t = (string) ($in['token'] ?? '');
    if (!preg_match('/^[a-f0-9]{64}$/', $t)) fail(401, 'Please log in.');
    $r = q($db, 'SELECT user_id FROM mm_sessions WHERE token_hash=? AND expires_at>?', [hash('sha256', $t), $now])->fetch(PDO::FETCH_ASSOC);
    if (!$r) fail(401, 'Session expired. Please log in again.');
    return (int) $r['user_id'];
}
function throttle(PDO $db, string $key, int $now, bool $record): void {
    $since = $now - 15 * 60 * 1000;
    q($db, 'DELETE FROM mm_attempts WHERE ts < ?', [$since]);
    $n = (int) q($db, 'SELECT COUNT(*) FROM mm_attempts WHERE k=? AND ts>=?', [$key, $since])->fetchColumn();
    if ($n >= 8) fail(429, 'Too many failed attempts. Try again in 15 minutes.');
    if ($record) q($db, 'INSERT INTO mm_attempts (k, ts) VALUES (?,?)', [$key, $now]);
}

$email = strtolower(trim((string) ($in['email'] ?? '')));
$pass = (string) ($in['password'] ?? '');

if ($action === 'register') {
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 190) fail(400, 'Enter a valid email address.');
    if (strlen($pass) < 8) fail(400, 'Password must be at least 8 characters.');
    if (strlen($pass) > 200) fail(400, 'Password is too long.');
    if (q($db, 'SELECT id FROM mm_users WHERE email=?', [$email])->fetch()) fail(409, 'This email is already registered. Please log in.');
    q($db, 'INSERT INTO mm_users (email, pass_hash, created_at) VALUES (?,?,?)', [$email, password_hash($pass, PASSWORD_DEFAULT), $now]);
    $uid = (int) $db->lastInsertId();
    echo json_encode(['token' => newSession($db, $uid, $now), 'email' => $email]);
} elseif ($action === 'login') {
    $key = $email . '|' . ($_SERVER['REMOTE_ADDR'] ?? '');
    throttle($db, $key, $now, false);
    $u = q($db, 'SELECT id, pass_hash FROM mm_users WHERE email=?', [$email])->fetch(PDO::FETCH_ASSOC);
    $ok = password_verify($pass, $u['pass_hash'] ?? '$2y$10$usesomesillystringforsalt$' . str_repeat('x', 31)) && $u;
    if (!$ok) { throttle($db, $key, $now, true); fail(401, 'Wrong email or password.'); }
    q($db, 'DELETE FROM mm_attempts WHERE k=?', [$key]);
    echo json_encode(['token' => newSession($db, (int) $u['id'], $now), 'email' => $email]);
} elseif ($action === 'rate') {
    // Live AED -> INR rate from Wise (same number as wise.com/in/currency-converter/aed-to-inr-rate), cached 5 minutes.
    $row = q($db, "SELECT v, ts FROM mm_cache WHERE k='wise_aed_inr'")->fetch(PDO::FETCH_ASSOC);
    if ($row && $now - (int) $row['ts'] < 300000) { echo json_encode(['rate' => (float) $row['v'], 'source' => 'wise', 'time' => (int) $row['ts']]); exit; }
    $raw = http_get($cfg['wise_url'] ?? 'https://wise.com/rates/live?source=AED&target=INR');
    $j = $raw ? json_decode($raw, true) : null;
    $val = is_array($j) ? (float) ($j['value'] ?? $j['rate'] ?? 0) : 0.0;
    if ($val > 5 && $val < 100) {
        if ($row) q($db, "UPDATE mm_cache SET v=?, ts=? WHERE k='wise_aed_inr'", [(string) $val, $now]);
        else q($db, "INSERT INTO mm_cache (k, v, ts) VALUES ('wise_aed_inr', ?, ?)", [(string) $val, $now]);
        echo json_encode(['rate' => $val, 'source' => 'wise', 'time' => $now]); exit;
    }
    if ($row && $now - (int) $row['ts'] < 7200000) { echo json_encode(['rate' => (float) $row['v'], 'source' => 'wise', 'time' => (int) $row['ts'], 'stale' => true]); exit; }
    fail(502, 'Wise rate is not available right now.');
} elseif ($action === 'logout') {
    q($db, 'DELETE FROM mm_sessions WHERE token_hash=?', [hash('sha256', (string) ($in['token'] ?? ''))]);
    echo json_encode(['ok' => true]);
} elseif ($action === 'get') {
    $uid = authUser($db, $in, $now);
    $r = q($db, 'SELECT data, updated_at FROM mm_data WHERE user_id=?', [$uid])->fetch(PDO::FETCH_ASSOC);
    echo json_encode($r ? ['data' => $r['data'], 'updated_at' => (int) $r['updated_at']] : ['data' => null, 'updated_at' => 0]);
} elseif ($action === 'put') {
    $uid = authUser($db, $in, $now);
    $data = $in['data'] ?? null;
    if (!is_string($data) || strlen($data) > 15 * 1024 * 1024) fail(400, 'Data is missing or too large.');
    $obj = json_decode($data, true);
    if (!is_array($obj)) fail(400, 'Data is not valid.');
    $cur = q($db, 'SELECT data, updated_at FROM mm_data WHERE user_id=?', [$uid])->fetch(PDO::FETCH_ASSOC);
    $base = (int) ($in['base'] ?? 0);
    if ($cur && empty($in['force']) && (int) $cur['updated_at'] !== $base)
        fail(409, 'Newer data was saved from another device.', ['updated_at' => (int) $cur['updated_at'], 'data' => $cur['data']]);
    $ts = max($now, $cur ? (int) $cur['updated_at'] + 1 : 0);
    if ($cur) q($db, 'UPDATE mm_data SET data=?, updated_at=? WHERE user_id=?', [$data, $ts, $uid]);
    else q($db, 'INSERT INTO mm_data (user_id, data, updated_at) VALUES (?,?,?)', [$uid, $data, $ts]);
    echo json_encode(['updated_at' => $ts]);
} else {
    fail(400, 'Unknown action.');
}
