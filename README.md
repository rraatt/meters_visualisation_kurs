# Electrical Analysis Dashboard

Мікросервіс-дешборд для [ElectricalAnalysisAPI](https://github.com/EmitRemus/ElectricalAnalysisAPI): 35 графіків у 5 розділах (споживання, якість і пріоритет перевірки, споживачі, обладнання, вартість обслуговування), JSON API з тими самими даними для інших сервісів, health/readiness/metrics, вбудовування в `<iframe>`.


## Локальний запуск (Windows, PowerShell)

Підготовка (один раз):

```powershell
git clone https://github.com/EmitRemus/ElectricalAnalysisAPI external/ElectricalAnalysisAPI
```

```powershell
py -3.12 -m venv .venv
```

```powershell
.\.venv\Scripts\python.exe -m pip install -r external/ElectricalAnalysisAPI/requirements.txt -r requirements.txt pytest
```

Термінал 1 — ElectricalAnalysisAPI на порту 5000:

```powershell
$env:ELECTRICAL_DATA_DIR = "$PWD\data\api-store"; Set-Location external/ElectricalAnalysisAPI; ..\..\.venv\Scripts\python.exe -m flask --app electrical_api.app:create_app run --port 5000
```

Термінал 2 — дешборд на порту 8050:

```powershell
.\.venv\Scripts\python.exe -m uvicorn dashboard_service.main:app --port 8050
```

Відкрийте <http://127.0.0.1:8050/> і натисніть **Демо-набір** — сервіс згенерує синтетичний набір (12 493 записи) і імпортує його в API.

## Docker

```powershell
docker compose up --build
```

Дешборд — <http://localhost:8050/>, API — <http://localhost:5000/docs>. Тека `external/ElectricalAnalysisAPI` має існувати (див. вище). Якщо порти зайняті, задайте інші:

```powershell
$env:API_PORT = "5001"; $env:DASHBOARD_PORT = "8051"; docker compose up --build -d
```

## Вбудовування в систему обробки даних

| Що | Як |
|---|---|
| Адреса API | `ELECTRICAL_API_URL=http://electrical-api:5000` |
| Зареєструвати набір, імпортований іншим сервісом | `POST /api/v1/datasets/register` з `{"dataset_id": "...", "label": "..."}` |
| Отримати дані розділу як JSON | `GET /api/v1/datasets/{id}/panels/{consumption\|quality\|customers\|equipment\|service}` |
| Вбудувати окремі графіки | `<iframe src="http://dashboard:8050/?embed=1&dataset_id=<id>&cards=q-priority-rank,q-silence">`; домен порталу додати в `DASHBOARD_FRAME_ANCESTORS` |
| Проби оркестратора | `GET /healthz` (liveness), `GET /readyz` (API досяжний, інакше 503) |
| Моніторинг | `GET /metrics` (формат Prometheus) |
| Публікація під префіксом | `DASHBOARD_ROOT_PATH=/dashboard` |
| Специфікація | `GET /docs`, `GET /openapi.json` |

Повний перелік змінних середовища — у розділі 4.3 документації.

## Тести

```powershell
.\.venv\Scripts\python.exe -m pytest tests -q
```

Тести імітують API через `httpx.MockTransport` і не потребують запущеного Flask.

## Демо-набір у файл

```powershell
.\.venv\Scripts\python.exe tools/generate_demo_dataset.py data/demo_dataset.ndjson --seed 42
```
