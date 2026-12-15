FROM python:3-alpine
RUN apk add --no-cache openssh-client
COPY pull.py /app/pull.py
HEALTHCHECK --interval=60s --timeout=5s --start-period=15s --retries=2 CMD ["python3", "-I", "/app/pull.py", "--health"]
ENTRYPOINT ["python3", "-I", "/app/pull.py"]
