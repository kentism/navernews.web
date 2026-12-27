# 작업 현황 · 2026-12-27

기준 main 55fe05d, 작업 브랜치 kentism/News-Clipping, 운영 디자인 기준 01aaa65. 기존 브랜치의 5a81f37에서 이어서 작업했습니다. Orca run_0cddf192ac53의 서버 작업 35b0e98과 화면 작업 da092ed를 통합했습니다. main 변경, 푸시, 배포는 하지 않았습니다.

## 운영 화면 유지

- 운영 버전 홈 템플릿, 기존 CSS 6개와 아이콘은 그대로 유지했습니다. 새 업무 홈과 별도 대시보드는 제외했습니다.
- 고급 검색에 결과 필터와 API 사용 현황을, 클리핑 편집기 아래에 접힌 보고서 관리를 추가했습니다. 기존 마감 검사, 비교, URL 포함·제외 복사를 유지합니다.
- 서버는 기간 조회와 매체 매핑을 복원했습니다. 외부 기사에서 전체 제목을 확인하는 기능은 미지원 상태이고 외부 AI 비교는 비활성화했습니다.

## 진단과 변경

- P0 기준 main.py 45, 242, 308–310, 321–322, 378–411의 인증 및 임의 기사 프록시 문제를 세션과 전체 경로 검사, 프록시 제거로 수정했습니다. 106–121과 303–304의 HTML 및 오류 노출을 차단했습니다.
- P0 scraper.py 73–82의 고정 정렬과 실패 시 빈 목록 반환을 정책 전환과 오류 코드로 대체했습니다. main.py 150의 30초 폴링을 예산에 연동했습니다.
- P1 main.py 193–201, 336–372의 첫 기사 비교와 연결 정리를 별칭 집합과 재전송 큐로 바꿨습니다. static/js/search_results.js, notifications.js에서 원본 페이지와 필터 결과, 요청 경합, 알림 수신을 관리합니다.
- P1 clipping_service.js 10–17, 225–227의 단일 문자열 덮어쓰기를 날짜별 기사와 편집본 저장으로 바꿨습니다. reports.js에서 날짜별 기사와 기존 Markdown 편집본을 분리합니다.

## 검증

독립 GPT 리뷰 1회 후 여러 페이지 최신순 정렬, 기존 Markdown 표시, 저장 실패 시 재시도와 날짜 보호, 작은 화면의 고급 검색 스크롤을 수정했습니다. Antigravity는 사용하지 않았습니다.

동일한 모의 검색어와 로컬 자산으로 Chrome에서 운영 기준과 작업본의 로그인·홈 PNG를 비교했습니다. 390px와 1440px에서 4개 모두 일치했습니다. 검색 결과와 클리핑은 동작과 가로 넘침을 검사했습니다. 외부 글꼴은 차단했습니다.

| 실행 명령 | 결과 |
|---|---|
| python -B -m unittest discover -s tests | 39 통과 (이미지 검사 추가 전) |
| python -B -m unittest discover -s tests -p test_image.py | 1 통과 |
| python -B -m unittest discover -s tests -p 'frontend*.py' | 4 통과 |
| node --test tests/*.test.js | 127 통과 |
| python -B -m unittest discover -s tests -p chrome_flow.py | 1 통과, 1440px와 390px |
| git diff --check | 통과 |

Docker 복사 목록으로 구성한 임시 디렉터리에서 media_sources 모듈 누락을 재현했습니다. Dockerfile 및 .dockerignore에 media_sources.py와 period_search.py를 추가한 후 격리된 import 검사를 통과했습니다. Docker CLI가 없어 이미지 빌드와 컨테이너 기동은 미검증입니다.

Chrome 통합 테스트는 별도 Playwright와 Chrome, TEST_TOAST_JS 및 TEST_TOAST_CSS로 지정한 로컬 번들로 실행했습니다. 임시 브라우저와 모의 API로 로그인, 다중 탭, 검색, 분류, 삭제 취소, 복사와 편집 후 원문을 확인했습니다. 실기기, OS 알림, 실제 네이버 응답, 한글·Word 붙여넣기와 운영 데이터는 미검증입니다.

## 승인 후 배포 체크리스트

1. kentism/News-Clipping 푸시 후 GitHub Actions의 News clipping release image 성공과 ghcr.io/kentism/navernews-web의 커밋 SHA 태그를 확인합니다. latest 및 다른 브랜치는 변경하지 않습니다.
2. 기존 운영 이미지 태그와 환경변수 이름, 별도 브랜치 전용 기능 및 저장 형식 차이를 확인하고 기존 보고서를 백업합니다. 기존 배포 이미지의 모든 기능을 이 브랜치가 포함한다고 가정하지 마세요.
3. Koyeb의 기존 서비스에서 필수 변수, HTTPS, 포트 8000 또는 PORT, 단일 인스턴스, 홈 디렉터리 쓰기 및 지속성, SSE 버퍼링 해제를 확인합니다. 저장소가 휘발성이면 재배포 후 예산이 초기화됩니다. HTTP 상태 검사는 GET /healthz로 지정합니다. 735e3d7에서 인증 없이 401이 반환되던 문제를 재현하고 전용 경로에서 200을 반환하도록 수정했습니다. 네이버 API 연결은 검사하지 않습니다.
4. 대상 커밋 이미지로 업데이트한 뒤 기동 및 로그인 화면을 확인합니다. 장애 시 이전 정상 이미지로 복귀합니다. 이미지 게시만으로 서비스 교체가 완료되지는 않습니다.

기기 간 동기화와 종료 후 푸시는 미도입입니다. 별도 승인 전에 사용자별 권한, 전송·저장 암호화, 보존·삭제 정책과 상시 워커, 공유 DB, 푸시 비용을 검토해야 합니다.
