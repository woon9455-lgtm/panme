// 사이트 폴더(저장소 전체)가 그대로 올라가므로, 화면에 필요 없는 원본 파일은 밖에서 못 열게 막음
// (data/ = 과자 원가 같은 내부 자료, functions/ = 서버 코드, schema.sql·README.md)
const HIDE = /^\/(data|functions)(\/|$)|^\/(schema\.sql|README\.md|wrangler\.toml)$/i;
export async function onRequest({ request, next }) {
  if (HIDE.test(decodeURIComponent(new URL(request.url).pathname))) return new Response('Not found', { status: 404 });
  return next();
}
