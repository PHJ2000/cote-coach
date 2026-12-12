#!/usr/bin/env bash
# Install only the editor bundle and Java judge. Run with ./run.sh --local-only
set -euo pipefail
cd "$(dirname "$0")"
for command_name in python3 node npm docker; do
  command -v "$command_name" >/dev/null || { echo "필요한 도구: $command_name" >&2; exit 1; }
done
python3 -c 'import sys; sys.exit("Python 3.11 이상이 필요합니다.") if sys.version_info < (3,11) else None'
docker info >/dev/null
if ! docker image inspect eclipse-temurin:21-jdk >/dev/null 2>&1; then
  docker pull eclipse-temurin:21-jdk
fi
if [[ ! -x .venv/bin/python ]]; then python3 -m venv --without-pip .venv; fi
npm ci --ignore-scripts --no-fund --no-audit
npm run build
echo '기본 연습 준비 완료. ./run.sh --local-only 로 시작하세요.'
