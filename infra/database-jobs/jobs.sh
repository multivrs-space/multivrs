#!/bin/sh
# Jobs against the shared Postgres server, run as one-off tasks:
#   backup-all  dump every customer database to the backup store
#   restore     load SOURCE_KEY into TARGET_DATABASE, as that database's login
#   archive     dump TARGET_DATABASE to ARCHIVE_KEY, before it leaves the server
#   copy-tables copy SOURCE_DATABASE's tables to TARGET_DATABASE, without rows
#   drill       restore a random database's newest dump into a scratch
#               database, check it, and fail if any dump is stale
#
# Connection: PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE, PGSSLMODE.
# Store: BACKUP_BUCKET, or BACKUP_DIR to use a local folder instead.
set -eu
set -o pipefail

DATABASE_NAME='^db_[0-9a-f]{12}$'
ARCHIVE_KEY_FORM='^paused/db_[0-9a-f]{12}/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.dump$'
DUMP_KEY='^(paused/)?db_[0-9a-f]{12}/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{6}Z\.dump$'
# A newest dump older than this means a nightly run was missed.
STALE_AFTER_SECONDS=$((26 * 3600))
WORK_DIR=${TMPDIR:-/tmp}

log() {
	printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

fail() {
	log "error: $*"
	exit 1
}

matches() {
	printf '%s' "$1" | grep -Eq "$2"
}

admin_sql() {
	psql -X -q -v ON_ERROR_STOP=1 -At "$@"
}

stamp_at() {
	date -u -d "@$1" +%Y-%m-%dT%H%M%SZ
}

store_put() {
	if [ -n "${BACKUP_DIR:-}" ]; then
		mkdir -p "$BACKUP_DIR/$(dirname "$1")"
		cat >"$BACKUP_DIR/$1"
	else
		aws s3 cp - "s3://$BACKUP_BUCKET/$1" --only-show-errors
	fi
}

# Let a nightly dump expire after a week. Sunday's is left unmarked and stays
# four weeks. One that can't be marked only stays longer.
store_mark_daily() {
	[ -z "${BACKUP_DIR:-}" ] || return 0
	aws s3api put-object-tagging --bucket "$BACKUP_BUCKET" --key "$1" \
		--tagging 'TagSet=[{Key=keep,Value=week}]' || log "could not mark $1"
}

# Drop a dump that failed part-way, so it is never listed or restored.
store_delete() {
	if [ -n "${BACKUP_DIR:-}" ]; then
		rm -f "$BACKUP_DIR/$1"
	else
		aws s3 rm "s3://$BACKUP_BUCKET/$1" --only-show-errors || true
	fi
}

store_get() {
	if [ -n "${BACKUP_DIR:-}" ]; then
		cat "$BACKUP_DIR/$1"
	else
		aws s3 cp "s3://$BACKUP_BUCKET/$1" - --only-show-errors
	fi
}

# The newest dump of a database, or nothing.
newest_key() {
	if [ -n "${BACKUP_DIR:-}" ]; then
		[ -d "$BACKUP_DIR/$1" ] || return 0
		name=$(ls "$BACKUP_DIR/$1" | grep -E '\.dump$' | sort | tail -n 1)
		[ -z "$name" ] || printf '%s/%s\n' "$1" "$name"
	else
		key=$(aws s3api list-objects-v2 --bucket "$BACKUP_BUCKET" --prefix "$1/" \
			--query 'sort_by(Contents, &Key)[-1].Key' --output text)
		[ "$key" = "None" ] || printf '%s\n' "$key"
	fi
}

customer_databases() {
	admin_sql -c "SELECT datname FROM pg_database
	               WHERE datname ~ '$DATABASE_NAME' AND datallowconn
	               ORDER BY datname"
}

backup_all() {
	stamp=$(stamp_at "$(date -u +%s)")
	weekday=$(date -u +%u)
	total=0
	failed=0
	for database in $(customer_databases); do
		total=$((total + 1))
		key="$database/$stamp.dump"
		if pg_dump --format=custom --no-owner --no-acl --dbname="$database" | store_put "$key"; then
			log "dumped $database to $key"
			[ "$weekday" -eq 7 ] || store_mark_daily "$key"
		else
			failed=$((failed + 1))
			store_delete "$key"
			log "error: dump of $database failed"
		fi
	done
	[ "$failed" -eq 0 ] || fail "$failed of $total dumps failed"
	log "dumped $total databases"
}

# What search and live updates need belongs to the server's admin and is in every database
# from the start, so it's left out when a dump is loaded as a customer.
load() {
	pg_restore --list "$2" |
		grep -Ev ' (EXTENSION|COMMENT) - (EXTENSION )?(vector|pg_trgm) | (SCHEMA|ACL) - (SCHEMA )?extensions | FUNCTION extensions keep_live| EVENT TRIGGER ' >"$2.list"
	pg_restore --no-owner --no-acl --exit-on-error --use-list="$2.list" \
		--role="$1" --dbname="$1" "$2"
	rm -f "$2.list"
}

restore() {
	source_key=${SOURCE_KEY:-}
	target=${TARGET_DATABASE:-}
	matches "$source_key" "$DUMP_KEY" || fail "not a dump key: $source_key"
	matches "$target" "$DATABASE_NAME" || fail "not a customer database: $target"
	file="$WORK_DIR/restore.dump"
	store_get "$source_key" >"$file"
	# The target's own login owns everything restored, as if it had made it.
	load "$target" "$file"
	rm -f "$file"
	log "restored $source_key into $target"
}

# Stored only after it has been written and read back whole, because the
# database is dropped as soon as the dump appears.
archive() {
	key=${ARCHIVE_KEY:-}
	target=${TARGET_DATABASE:-}
	matches "$key" "$ARCHIVE_KEY_FORM" || fail "not an archive key: $key"
	matches "$target" "$DATABASE_NAME" || fail "not a customer database: $target"
	[ "$(basename "$(dirname "$key")")" = "$target" ] || fail "$key isn't for $target"
	file="$WORK_DIR/archive.dump"
	pg_dump --format=custom --no-owner --no-acl --dbname="$target" --file="$file"
	pg_restore --file=/dev/null "$file"
	store_put "$key" <"$file"
	rm -f "$file"
	log "archived $target to $key"
}

copy_tables() {
	source=${SOURCE_DATABASE:-}
	target=${TARGET_DATABASE:-}
	matches "$source" "$DATABASE_NAME" || fail "not a customer database: $source"
	matches "$target" "$DATABASE_NAME" || fail "not a customer database: $target"
	file="$WORK_DIR/tables.dump"
	pg_dump --format=custom --schema-only --no-owner --no-acl --dbname="$source" --file="$file"
	load "$target" "$file"
	# Which document collections there are, and their rules, are part of the
	# structure too, though they're kept as rows.
	if [ "$(admin_sql --dbname="$source" -c "SELECT to_regclass('_mv.collections') IS NOT NULL")" = t ]; then
		pg_dump --format=custom --data-only --table=_mv.collections --dbname="$source" --file="$file"
		pg_restore --no-owner --exit-on-error --role="$target" --dbname="$target" "$file"
	fi
	rm -f "$file"
	log "copied the tables of $source to $target"
}

drill() {
	now=$(date -u +%s)
	cutoff=$(stamp_at $((now - STALE_AFTER_SECONDS)))
	stale=0
	candidates=""
	for database in $(customer_databases); do
		key=$(newest_key "$database")
		if [ -z "$key" ]; then
			stale=$((stale + 1))
			log "error: $database has no dump"
			continue
		fi
		stamp=$(basename "$key" .dump)
		if [ "$stamp" \< "$cutoff" ]; then
			stale=$((stale + 1))
			log "error: newest dump of $database is $stamp"
		fi
		candidates="$candidates $key"
	done
	[ -n "$candidates" ] || { log "no dumps to drill"; [ "$stale" -eq 0 ] || fail "$stale databases without a fresh dump"; return 0; }

	key=$(printf '%s\n' $candidates | shuf -n 1)
	scratch="drill_$(date -u +%Y%m%d%H%M%S)"
	file="$WORK_DIR/drill.dump"
	store_get "$key" >"$file"
	admin_sql -c "CREATE DATABASE \"$scratch\""
	trap 'admin_sql -c "DROP DATABASE IF EXISTS \"$scratch\" WITH (FORCE)" >/dev/null 2>&1; rm -f "$file"' EXIT

	pg_restore --no-owner --no-acl --exit-on-error --dbname="$scratch" "$file"
	expected=$(pg_restore --list "$file" | grep -c ' TABLE DATA ' || true)
	# Reading every row of every table proves the data came back readable.
	result=$(admin_sql --dbname="$scratch" -F ' ' -c "
	  SELECT count(*),
	         coalesce(sum((xpath('/row/n/text()', query_to_xml(
	           format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname),
	           false, true, '')))[1]::text::bigint), 0)
	    FROM pg_class c
	    JOIN pg_namespace n ON n.oid = c.relnamespace
	   WHERE c.relkind = 'r'
	     AND n.nspname NOT IN ('pg_catalog', 'information_schema')
	     AND n.nspname NOT LIKE 'pg_toast%'")
	tables=${result%% *}
	rows=${result##* }
	[ "$tables" -ge "$expected" ] || fail "drill of $key restored $tables tables, expected $expected"
	log "drill restored $key: $tables tables, $rows rows"
	[ "$stale" -eq 0 ] || fail "$stale databases without a fresh dump"
}

case "${1:-}" in
backup-all) backup_all ;;
restore) restore ;;
archive) archive ;;
copy-tables) copy_tables ;;
drill) drill ;;
*) fail "usage: jobs.sh backup-all|restore|archive|copy-tables|drill" ;;
esac
