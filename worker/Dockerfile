FROM python:3.12-slim-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tcpdump \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY worker/requirements.txt /tmp/worker-requirements.txt
RUN pip install --no-cache-dir -r /tmp/worker-requirements.txt
COPY contracts/ contracts/
COPY worker/*.py worker/
COPY controller/*.py controller/

ENTRYPOINT ["python", "-m", "worker"]
