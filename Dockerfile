FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8000
RUN useradd --create-home clippingapp
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py scraper.py media_sources.py period_search.py ./
COPY templates ./templates
COPY static ./static
USER clippingapp
RUN python -c "from pathlib import Path; import tempfile, main; tempfile.TemporaryFile(dir=Path.home()).close()"
EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
