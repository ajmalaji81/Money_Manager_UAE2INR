#!/bin/sh
# Run on the live server, from the project folder:   sh deploy.sh
set -eu
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  (umask 077 && cp .env.production.example .env)
  echo "Created .env. Put your Hostinger database details in it (nano .env), then run: sh deploy.sh"
  exit 1
fi

if grep -Eq '^DB_(HOST=srvXXXX|NAME=u123456789|USER=u123456789|PASSWORD=.your-database-password)' .env; then
  echo ".env still has example database values. Edit it (nano .env), then run: sh deploy.sh"
  exit 1
fi

if ! docker compose up -d --build --wait; then
  docker compose logs --tail 30 web
  echo "The app did not become healthy. Check the DB_* values and Remote MySQL in hPanel."
  exit 1
fi
docker compose ps
echo "Now open https://moneymanager.ajmalaji.tech/health"
