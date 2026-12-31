# Same pinned image as the db service in docker-compose.prod.yml, so pg_dump matches the server version.
FROM postgres:19-alpine@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8
RUN apk add --no-cache aws-cli
COPY backup.sh /usr/local/bin/backup.sh
ENTRYPOINT ["backup.sh"]
