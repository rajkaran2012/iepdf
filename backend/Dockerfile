FROM python:3.14-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    SAL_USE_VCLPLUGIN=svp

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       libreoffice-writer \
       bubblewrap \
       util-linux \
       ghostscript \
       poppler-utils \
       fonts-liberation \
       fonts-noto-core \
       fonts-noto-cjk \
       fonts-noto-extra \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt

COPY . .

RUN mkdir -p uploads outputs temp logs

EXPOSE 8000

CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
