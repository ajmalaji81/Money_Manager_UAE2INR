FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY server/ server/
COPY index.html app.js icons.js styles.css config.js manifest.webmanifest sw.js ./
COPY icons/ icons/

RUN useradd --system --create-home --uid 10001 appuser
USER appuser

EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=15s --start-period=20s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=12)"

# one worker + threads: the login throttle and rate cache live in memory
CMD ["gunicorn", "--bind", "0.0.0.0:8000", "--workers", "1", "--threads", "8", "--timeout", "60", "--chdir", "server", "app:app"]
