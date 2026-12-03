#!/bin/sh
# Run on the server to switch on "Forgot password" email:   sh setup-mail.sh
# The mailbox password is typed here and stored only in .env on this server.
set -eu
cd "$(dirname "$0")"
[ -f .env ] || { echo "No .env here. Run sh deploy.sh first."; exit 1; }

printf 'Mailbox address (e.g. noreply@ajmalaji.tech): '; read -r user
printf 'SMTP server [smtp.hostinger.com]: '; read -r host; host=${host:-smtp.hostinger.com}
printf 'SMTP port [465]: '; read -r port; port=${port:-465}
printf 'Mailbox password (nothing is shown while you type): '
stty -echo 2>/dev/null || true; read -r pass; stty echo 2>/dev/null || true; echo
case "$pass" in *"'"*) echo "A password containing ' is not supported. Change it and try again."; exit 1;; esac
[ -n "$user" ] && [ -n "$pass" ] || { echo "Address and password are required."; exit 1; }
printf 'Send account requests to [%s]: ' "$user"; read -r admin; admin=${admin:-$user}
security=ssl; [ "$port" = 587 ] && security=starttls

umask 077
{ grep -Ev '^(SMTP_|MAIL_FROM=|ADMIN_EMAIL=)' .env; printf "SMTP_HOST=%s\nSMTP_PORT=%s\nSMTP_SECURITY=%s\nSMTP_USER=%s\nSMTP_PASSWORD='%s'\nMAIL_FROM=%s\nADMIN_EMAIL=%s\n" "$host" "$port" "$security" "$user" "$pass" "$user" "$admin"; } > .env.new
mv .env.new .env
docker compose up -d --wait web

echo "Sending a test email to $user ..."
if docker compose exec -T web python -c "import sys; sys.path.insert(0,'/app/server'); import app; app.send_mail(app.MAIL_FROM,'Money Manager test','Email is working.')"; then
  echo "Done. Check the inbox of $user."
else
  echo "The test email failed. Check the address, password, server and port, then run this again."
  exit 1
fi
