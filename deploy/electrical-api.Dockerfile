# Container for the upstream ElectricalAnalysisAPI (the repository ships no Dockerfile).
# Build context: the repository itself, e.g. external/ElectricalAnalysisAPI.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 ELECTRICAL_DATA_DIR=/data
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt gunicorn==23.0.0
COPY . .
RUN useradd --system --uid 10002 api && mkdir -p /data && chown api /data
USER api
VOLUME ["/data"]
EXPOSE 5000
# several workers: the dashboard sends bounded parallel requests (DASHBOARD_API_CONCURRENCY)
CMD ["gunicorn", "--bind", "0.0.0.0:5000", "--workers", "4", "--timeout", "180", "electrical_api.app:create_app()"]
