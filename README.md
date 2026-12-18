# 뉴스 클리핑

FastAPI + Jinja2 + vanilla JavaScript 기반의 내부 뉴스 검색/클리핑 도구다.

## 현재 기능

- 검색어별 탭, 포함/제외 검색, 최신순 추가 조회.
- 홈에서 검색어 최대 15개 저장/수정/삭제와 전체 검색. 동시 처리 3개, 진행 상태/실패 재시도와 열린 탭 목록을 제공한다. 접속 시 자동 검색하지 않는다.
- 한국 시간 기준 기간 조회와 검색어별 완료·실패·한도 도달 현황. 홈에서 여러 검색어의 기간을 한 번에 지정할 수 있다. 결과는 100건씩 또는 전체를 펼친다.
- 기사별 분류 지정 클리핑. 동일 URL은 정리하고 서로 다른 기사는 유지한다.
- 모든 뉴스 카드에 수동 제목 확인 버튼 제공. 제목이 잘린 경우 이용하며, 지원 사이트의 확인 제목을 선택한 경우에만 클리핑에 사용한다. 원래 제목은 보존한다.
- 기존 WYSIWYG 편집, 일반 텍스트 복사, URL 제외 복사, TXT 파일 저장.
- 클리핑 마감 검사와 이전 TXT 비교. 브라우저에서 누락 항목과 동일 URL의 반복·제목 변경을 확인한다.
- 선택형 AI 검색식 작성과 제목 대조. 기본값은 꺼짐이며 사용자 동의 후에만 요청한다.
- 브라우저 초안의 탭 간 충돌 감지, 저장 실패 시 TXT 내보내기, 편집기 외부 리소스 실패 시 텍스트 편집 대체.
- 검색어 추적, 토스트/브라우저 알림, 클리핑 탭 내 알림 관리.
- 기존 학습 DB의 읽기 전용 내보내기.

개인화 학습과 자동 후보 선별은 2026-10-23에 종료했다. 클리핑 클릭이나 문서 편집은 서버 학습 데이터를 생성하지 않는다.

## 실행

Python 3.12 환경에서 다음을 실행한다.

```powershell
python -m pip install -r requirements.lock
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

`.env.example`에 설정 이름을 기록했다. 실제 값은 저장소 루트 `.env` 또는 배포 서비스 환경변수에 설정한다. 로그인하려면 `APP_ACCESS_KEY`를 지정해야 한다. 로그인 세션은 12시간 후 또는 앱 재시작 시 만료된다.

## 검증

```powershell
python -m unittest discover -s tests -p "test_*.py"
node --test (Get-ChildItem -LiteralPath tests -Filter '*.test.js').FullName
```

GitHub Actions는 Python/Node 테스트와 JS 문법 검사 통과 후 Docker 이미지를 생성한다.

## 데이터와 문서

작성 중인 클리핑은 현재 브라우저에 저장된다. 브라우저 데이터 삭제나 다른 기기로의 이동에 대비하려면 클리핑 탭의 `파일 저장`을 사용한다. 이전 SQLite와 GitHub 백업은 새로운 학습에 사용하지 않는다.

- [검색과 클리핑](docs/search-and-clipping.md)
- [초안 충돌과 저장 실패](docs/clipping-draft.md)
- [실시간 알림](docs/realtime-alerts.md)
- [대량 기간 조회](docs/period-results.md)
- [검색 현황](docs/workspace-ui.md#열린-탭-조회-현황)
- [클리핑 마감 검사와 이전 파일 비교](docs/clipping-review.md)
- [여러 검색어 기간 조회](docs/workspace-ui.md#여러-검색어-기간-조회)
- [선택형 AI 설정과 전송 범위](docs/assistant-api.md)
- [AI 제목 대조](docs/assistant-compare.md)
- [개선판 검증 결과](docs/upgrade-validation-2026-12-18.md)
- [검색 작업공간과 UI](docs/workspace-ui.md)
- [UI 모션과 로딩 상태](docs/ui-motion.md)
- [구조 개선과 이전 버전 복구](docs/learning-retirement.md)
- [배포 설정](DEPLOYMENT.md)
- [복사 형식](docs/clipping-copy-formats.md)
- [언론사 매칭](docs/media-domain-map.md)
- [뉴스 카드의 수동 제목 확인](docs/article-title-confirmation.md)
- [기사 제목 확인 프로토타입](docs/article-title-prototype.md) (로컬 진단 실행 도구)

## 코드 위치

- `routers/`: 인증, 화면, 검색/알림 API와 읽기 전용 이전 이력 내보내기.
- `services/`: 네이버 검색, 날짜 범위 수집, 모니터링, 언론사 매칭, 이전 DB 읽기.
- `templates/`: 초기 화면 및 기사 목록 HTML.
- `static/js/`: 화면 상태와 작업별 브라우저 동작. 문서 변환과 편집기 연동을 분리한다.
- `static/css/`: 기존 모노톤 스타일과 모바일 레이아웃.
- `utils/`: 검색/템플릿 필터와 URL 정리.
- `tests/`: 외부 통신을 대체한 단위/통합 테스트.
- `docs/`: 기능, 운영, 구조 변경과 복구 절차.
- `data/`: 보관 중인 이전 SQLite. 앱 시작 시 생성하거나 변경하지 않는다.
