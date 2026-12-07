# 센터 판매현황

센터별 로그인으로 판매현황을 올리고 보는 웹사이트 (Cloudflare Pages + Pages Functions + D1).

- 본사가 센터관리에서 센터(브랜드 > 분류 > 센터명)를 만들면, 센터는 가입 화면에서 그 센터를 골라 가입 신청 → 본사 승인 후 로그인.
- 센터: 자기 센터 상품·판매만 보고 올림. 월마다 판매 파일 1개(다시 올리면 덮어쓰기).
- 본사(아이디 `admin`): 상단에서 센터를 골라야 판매현황조회·상품관리가 보임, 이름 옆 '센터 시점으로 보기', 센터 승인·중지·비밀번호 초기화, 계산 기준, 이미지주소 파일.

## Cloudflare 설정 (한 번만)

1. Workers & Pages > D1 > 데이터베이스 만들기 (이름 예: `wiplecenter`).
2. 그 데이터베이스의 Console에 `schema.sql` 내용을 붙여넣고 실행.
3. Pages 프로젝트 `wiplecenter` > Settings > Bindings > D1 database 추가: 변수 이름 `DB`, 위 데이터베이스 선택.
4. Settings > Variables and Secrets > Secret 추가: 이름 `ADMIN_PASSWORD`, 값은 본사 비밀번호.
5. 다시 배포(Deployments > Retry deployment 또는 새 커밋).

## 구조

- `index.html`: 화면 전체
- `functions/api/[[path]].js`: `/api/*` 서버 (로그인, 세션, 상품, 판매, 센터관리)
- `schema.sql`: D1 테이블
