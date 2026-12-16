# Postgres 18 client tools: they dump and restore every server version we
# run (17 and 18), while older tools refuse newer servers. Plus the AWS CLI.
FROM postgres:18-alpine
RUN apk add --no-cache aws-cli coreutils
COPY --chmod=755 jobs.sh /usr/local/bin/jobs.sh
USER postgres
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/jobs.sh"]
