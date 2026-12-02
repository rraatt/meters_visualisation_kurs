# Dashboard microservice for ElectricalAnalysisAPI
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DASHBOARD_REGISTRY_FILE=/var/lib/dashboard/registry.json

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY dashboard_service ./dashboard_service
RUN useradd --system --uid 10001 dashboard \
    && mkdir -p /var/lib/dashboard && chown dashboard /var/lib/dashboard
USER dashboard
VOLUME ["/var/lib/dashboard"]

EXPOSE 8050
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD python -c "import urllib.request,sys; sys.exit(urllib.request.urlopen('http://127.0.0.1:8050/healthz', timeout=2).status != 200)"

# --proxy-headers: correct scheme/host behind a reverse proxy or API gateway
CMD ["uvicorn", "dashboard_service.main:app", "--host", "0.0.0.0", "--port", "8050", "--proxy-headers", "--forwarded-allow-ips", "*"]
