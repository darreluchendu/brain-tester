FROM python:3.13-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

# Install only runtime dependencies + uv for package management
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       libpq5 \
       libssl3 \
    && pip install --no-cache-dir uv \
    && rm -rf /var/lib/apt/lists/*

# Copy project files and install dependencies
COPY pyproject.toml uv.lock* ./
RUN uv pip install -e . --system


COPY ./app ./app
# Static validation wordlists + attribution (ADR-0001): baked in, no runtime network.
COPY ./data ./data
COPY NOTICE ./NOTICE

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]
