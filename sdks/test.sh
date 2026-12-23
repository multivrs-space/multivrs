#!/bin/bash
# Tests the SDKs against one pretend Multivrs: sdks/test.sh [language …]
# PHP, Java and .NET run in containers, so they don't have to be installed.
set -uo pipefail
cd "$(dirname "$0")/.."
server="bun sdks/conformance/server.ts"
in_docker() {
  local image=$1 folder=$2
  shift 2
  CONFORMANCE_HOST=host.docker.internal $server docker run --rm --env-names \
    --add-host host.docker.internal:host-gateway -v "$PWD/sdks/$folder:/sdk" -v multivrs-sdk-cache:/root -w /sdk "$image" "$@"
}
failed=0
for language in ${@:-python go ruby rust php java csharp}; do
  echo "== $language"
  case $language in
    python) $server "${PYTHON:-python3}" -m pytest -q sdks/python ;;
    go) $server go test -C sdks/go ./... ;;
    ruby) $server ruby -Isdks/ruby/lib sdks/ruby/test/multivrs_test.rb ;;
    rust) $server cargo test -q --manifest-path sdks/rust/Cargo.toml --features axum ;;
    php) in_docker composer:2 php php tests/run.php ;;
    java) in_docker maven:3-eclipse-temurin-21-alpine java mvn -q -B test ;;
    csharp) in_docker mcr.microsoft.com/dotnet/sdk:10.0-alpine csharp dotnet test tests -v q ;;
  esac || failed=1
done
exit $failed
