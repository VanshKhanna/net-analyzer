ARG WORKER_IMAGE=net-analyzer-worker:gate-base
FROM ${WORKER_IMAGE}

RUN pip install --no-cache-dir 'boto3>=1.40,<2'
COPY gate.py /app/fargate_gate.py
ENTRYPOINT ["python", "-u", "/app/fargate_gate.py"]
