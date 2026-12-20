FROM denoland/deno:bin AS deno
FROM python:3.12-slim
WORKDIR /app
COPY --from=deno /deno /usr/local/bin/deno
RUN pip install --no-cache-dir "yt-dlp[default]" && useradd -m appuser
COPY server.py cloud.py ./
USER appuser
ENV PORT=10000
EXPOSE 10000
CMD ["python", "cloud.py"]
