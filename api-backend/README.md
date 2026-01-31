# DefAPI Backend

이 백엔드는 이제 PostgreSQL 같은 외부 DB 없이 로컬 파일 시스템만으로 동작합니다. 모든 엔티티는 `storage/data/<collection>/<id>.json` 형태로 저장되며, 기본적으로 **3일**간 보관되고 전체 용량이 **10GB**를 넘으면 가장 오래된 기록부터 자동 삭제됩니다.

## 실행 방법

```bash
cd api-backend
npm install

# 필요한 경우 .env 작성 (선택 사항)
cat <<'EOF' > .env
PORT=4000
JWT_SECRET=your-secret
REFRESH_TOKEN_SECRET=your-refresh-secret
DATA_RETENTION_DAYS=3          # 기본 3일
DATA_MAX_BYTES=10737418240     # 기본 10GB
EOF

npm run dev   # nodemon
# 또는
npm start
```

### 프로덕션 배포 팁

- 기본 `CLIENT_ORIGINS` 는 `https://defepwn.com` 과 로컬 개발호스트(`http://localhost:5173`)를 허용합니다. 다른 도메인이면 `.env` 의 `CLIENT_ORIGINS` 를 쉼표로 추가하세요.
- 프론트엔드에서 API 호출은 `https://defepwn.com/api` 로 고정되어 있으니, 역방향 프록시(Nginx 등)에서 `/api` 경로를 현재 서버 포트(예: 4000)로 전달하면 바로 사용할 수 있습니다.
- `storage/` 폴더 전체는 쓰기 가능해야 하고, 주기적으로 백업하거나 볼륨 마운트로 관리하면 됩니다.

## 로컬 저장소 구조

- `storage/uploads`: 업로드한 코드 ZIP/파일
- `storage/reports`: 생성된 JSON 리포트 파일
- `storage/data`: 사용자/프로젝트/스캔/리포트/토큰 등 메타데이터

`DATA_DIR`, `DATA_RETENTION_DAYS`, `DATA_MAX_BYTES` 환경 변수를 통해 경로나 보존 기간, 최대 용량을 조정할 수 있습니다.
