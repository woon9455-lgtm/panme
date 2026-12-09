# 센터 판매현황

센터별 로그인으로 판매현황을 올리고 보는 웹사이트 (Cloudflare Pages + Pages Functions + D1).

- 처음 접속하면 본사 관리자 계정을 화면에서 만듦 (한 번만).
- 센터는 본사가 먼저 엶 (처음 실행 때 기본 센터 15곳이 열려 있음). 연 센터는 회원이 없어도 본사가 자료를 올리고 볼 수 있음.
- 회원은 아이디·비밀번호·이름으로 가입 → 본사가 센터관리에서 센터를 지정하면 로그인 가능. 한 센터에 회원 여러 명 가능.
- 센터: 자기 센터 상품·판매만 보고 올림. 월마다 판매 파일 1개(다시 올리면 덮어쓰기).
- 본사: 상단에서 센터를 골라야 판매현황조회·상품관리가 보임, 이름 옆 '센터 시점으로 보기', 센터 승인·중지·비밀번호 초기화, 계산 기준, 이미지주소 파일.

## Cloudflare 설정 (한 번만)

1. Workers & Pages > D1 > 데이터베이스 만들기 (이름 예: `wiplecenter`).
2. 그 데이터베이스의 Console에 `schema.sql` 내용을 붙여넣고 실행.
3. Pages 프로젝트 `wiplecenter` > Settings > Bindings > D1 database 추가: 변수 이름 `DB`, 위 데이터베이스 선택.
4. 다시 배포(Deployments > Retry deployment 또는 새 커밋).

## 구조

- `index.html`: 화면 전체
- `functions/api/[[path]].js`: `/api/*` 서버 (로그인, 세션, 상품, 판매, 센터관리). 판매는 처음에 한꺼번에 받지 않고 `/api/sales?center=- `functions/api/[[path]].js`: `/api/*` 서버 (로그인, 세션, 상품, 판매, 센터관리)from=- `functions/api/[[path]].js`: `/api/*` 서버 (로그인, 세션, 상품, 판매, 센터관리)to=` 로 화면에서 고른 기간만 받음
- `schema.sql`: D1 테이블 (members 표는 없으면 서버가 처음 실행될 때 자동으로 만듦)
