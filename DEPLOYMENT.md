# 배포와 운영

## 배포 경로

GitHub Actions가 테스트를 실행한 뒤 `ghcr.io/kentism/navernews-web`에 Docker 이미지를 게시한다. Koyeb은 기존 Docker 이미지 배포 방식을 유지한다. Git 푸시, 이미지 게시, Koyeb의 새 이미지 반영은 별개 단계다.

정확한 버전 추적에는 `latest` 대신 커밋 SHA 태그를 사용할 수 있다. 직전 정상 이미지 태그를 기록해 둔다. Docker와 CI의 의존성 설치 기준은 `requirements.lock`이다. 기본 이미지는 기존 `python:3.12-slim`을 유지한다.

## 사용자가 직접 설정하는 환경변수

설정 위치: Koyeb 해당 서비스의 Settings → Environment variables. 로컬에서는 저장소 루트 `.env`.

| 이름 | 예시 | 영향 |
| --- | --- | --- |
| `APP_ACCESS_KEY` | 본인이 정한 비밀번호 | 필수. 비어 있거나 예시 문자열이면 로그인을 허용하지 않는다. |
| `NAVER_CLIENT_ID` | 네이버 개발자센터 Client ID | 뉴스 검색 인증 |
| `NAVER_CLIENT_SECRET` | 네이버 개발자센터 Client Secret | 뉴스 검색 인증 |
| `PORT` | `8000` | HTTP 수신 포트 |
| `POLLING_INTERVAL_SECONDS` | `30` | 알림 검색 주기 |
| `NEWS_AI_ENABLED` | `0` | 기본은 꺼짐. 아래 두 값까지 설정하고 `1`로 켜면 AI 도구를 표시한다. |
| `OPENAI_API_KEY` | 서버 비밀값 | 선택형 AI 전용. 브라우저에 넣지 않는다. |
| `OPENAI_MODEL` | 프로젝트에서 사용 가능한 모델 ID | Responses API와 구조화 출력을 지원해야 한다. |
| `APP_DATA_DIR` | `/app/data` | 이전 DB 내보내기를 위한 위치. 신규 학습 저장 용도가 아니다. |
| `CLIPPING_DB_PATH` | `/app/data/clipping_prototype.sqlite3` | 이전 DB 경로를 별도로 지정할 때만 설정 |

일반 검색, 여러 검색어 기간 조회, 마감 검사와 TXT 비교는 기존 설정으로 이용할 수 있다. [선택형 AI](docs/assistant-api.md)를 켜면 사용자가 동의한 요청이 OpenAI API로 전송되어 비용이 발생할 수 있다. 활성화 전에 자료 반출 기준, 제공자의 [데이터 처리 설정](https://developers.openai.com/api/docs/guides/your-data)과 사용 예산을 확인한다. 설정을 바꾼 뒤 서버를 다시 시작하고 기존 브라우저 탭도 새로고침한다. `NEWS_AI_ENABLED=0`으로 비활성화해도 일반 기능은 유지된다.

`BACKUP_*` 환경변수는 현재 코드에서 사용하지 않는다. 기존 버전으로 돌아갈 가능성이 있으면 이전 값은 별도로 보관한 후 정리한다.

## 로그인 세션

배포 전 `APP_ACCESS_KEY` 설정을 확인한다. 이전 기본값에 의존한 환경에서는 새 비밀번호를 설정해야 한다. 현재 세션 쿠키에는 서버가 생성한 난수만 들어간다. 서버는 단일 프로세스 메모리에 최대 256개 세션을 유지하며 12시간 후 만료한다. 로그인 갱신과 로그아웃 시 해당 세션을 폐기한다. HTTPS에서는 Secure 쿠키를 설정한다. 로그인 키가 과거에 노출되었을 가능성이 있으면 운영 키를 교체한다.

기존 비밀번호 쿠키는 무효이므로 업데이트 후 한 번 로그인한다. 서버 재시작, 만료, 로그아웃은 브라우저의 클리핑을 지우지 않는다. 만료 안내의 링크로 새 탭에서 로그인한 뒤 원래 화면에서 다시 시도할 수 있다. 공용 브라우저에는 초안이 남으므로 필요한 문서를 파일로 저장한 뒤 직접 비운다.

## 상태 확인

- `GET /healthz`에서 로그인 없이 HTTP 200과 `mode: search_clipping`을 확인한다. `monitoring`은 감시 작업 실행 여부, 조회 진행 여부와 마지막 성공 시각(UTC)을 제공한다. 감시할 키워드가 없을 때는 성공 시각이 비어 있을 수 있다.
- `GET /api/storage/status`: 로그인 후 현재 초안 저장 방식과 이전 DB 존재/건수를 확인한다.
- `GET /api/storage/export`: 로그인 후 남아 있는 이전 SQLite 데이터를 JSON으로 내려받는다. 읽기 전용이다.

학습용 GitHub 자동 백업, 자동 복원, 저장/수정/삭제 API는 종료했다. 앱 시작은 GitHub 토큰이나 이전 DB 유무에 의존하지 않는다. 기존 GitHub 저장소는 자동 변경하거나 삭제하지 않는다.

## 클리핑 보관

- 브라우저 `localStorage`: 작성 중인 문서, 검색어·테마·알림 설정.
- TXT 파일: 사용자가 `파일 저장`으로 보관한 클리핑 문서.
- 기존 서버 DB: 읽기 전용 이전 이력. 재배포/컨테이너 교체로 컨테이너 내부 파일이 보존되는 것은 아니므로 필요하면 먼저 내보낸다.
- 기존 GitHub 백업: 과거 자료. 현재 버전이 자동 동기화하지 않는다.

기존 데이터 위치에 대한 볼륨 설정은 그대로 유지해도 된다. 기존 환경에서 영구 볼륨이 지원되지 않으면 배포 전에 이전 DB를 내보내야 한다.

## 변경 전 복구 자료

이번 작업의 로컬 백업은 `backups/pre-learning-retirement-2026-10-23/`에 있다. ZIP, Git bundle, 로컬 SQLite 사본, 운영 서버 JSON 내보내기, SHA-256 manifest를 포함한다. 실제 `.env` 값과 접근할 수 없었던 과거 GitHub 원격 파일은 포함하지 않는다. 복구 절차는 `docs/learning-retirement.md`에 기록했다.
