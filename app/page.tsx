export default function Home() {
  return (
    <main>
      <h1>온비드 공매 MCP</h1>
      <p>한국자산관리공사 온비드 공공데이터를 조회하는 읽기 전용 MCP 서버입니다.</p>
      <p>각 사용자가 자신의 공공데이터포털 서비스 키를 Bearer 토큰으로 제공하며, 서버는 키를 저장하지 않습니다.</p>
      <p><a href="https://github.com/XamTE/onbid_mcp">설치 방법과 소스 보기</a></p>
    </main>
  );
}
