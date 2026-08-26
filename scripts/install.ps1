[CmdletBinding()]
param(
  [switch]$SkipValidation
)

$ErrorActionPreference = 'Stop'
$marketplaceName = 'xamte-onbid'
$pluginName = 'onbid-public-auction@xamte-onbid'
$serviceKey = $null

try {
  if (-not (Get-Command codex -ErrorAction SilentlyContinue)) {
    throw 'Codex CLI를 찾을 수 없습니다. Codex를 설치하거나 최신 버전으로 업데이트한 뒤 다시 실행하세요.'
  }

  $secureKey = Read-Host '공공데이터포털 일반 인증키를 입력하세요 (화면에 표시되지 않음)' -AsSecureString
  $serviceKey = [System.Net.NetworkCredential]::new('', $secureKey).Password.Trim()
  if ([string]::IsNullOrWhiteSpace($serviceKey)) {
    throw '서비스 키가 비어 있습니다.'
  }

  try {
    $serviceKey = [Uri]::UnescapeDataString($serviceKey)
  } catch {
    throw '서비스 키의 URL 인코딩 형식이 올바르지 않습니다.'
  }

  if (-not $SkipValidation) {
    Write-Host '온비드 목록 API 접근 권한을 확인하는 중입니다...'
    $encodedKey = [Uri]::EscapeDataString($serviceKey)
    $validationUri = "https://apis.data.go.kr/B010003/OnbidRlstListSrvc2/getRlstCltrList2?serviceKey=$encodedKey&pageNo=1&numOfRows=1&resultType=json&prptDivCd=0007&pvctTrgtYn=N"
    try {
      $response = Invoke-RestMethod -Uri $validationUri -Method Get -TimeoutSec 20
      $errorHeader = $response.OpenAPI_ServiceResponse.cmmMsgHeader
      if ($errorHeader) {
        throw "[$($errorHeader.returnReasonCode)] $($errorHeader.returnAuthMsg)"
      }
    } catch {
      throw "온비드 목록 API 검증에 실패했습니다. 공공데이터포털 활용신청과 키를 확인하세요. $($_.Exception.Message)"
    }
  }

  [Environment]::SetEnvironmentVariable('ONBID_SERVICE_KEY', $serviceKey, 'User')
  $env:ONBID_SERVICE_KEY = $serviceKey

  $marketplaces = @()
  try {
    $marketplaceResponse = & codex plugin marketplace list --json 2>$null | ConvertFrom-Json
    if ($null -ne $marketplaceResponse.marketplaces) {
      $marketplaces = @($marketplaceResponse.marketplaces)
    } else {
      $marketplaces = @($marketplaceResponse)
    }
  } catch {
    $marketplaces = @()
  }

  if ($marketplaces | Where-Object { $_.name -eq $marketplaceName }) {
    Write-Host '기존 온비드 플러그인 마켓플레이스를 업데이트합니다...'
    & codex plugin marketplace upgrade $marketplaceName
  } else {
    Write-Host 'GitHub에서 온비드 플러그인 마켓플레이스를 추가합니다...'
    & codex plugin marketplace add XamTE/onbid_mcp --ref main
  }
  if ($LASTEXITCODE -ne 0) { throw '플러그인 마켓플레이스 추가 또는 업데이트에 실패했습니다.' }

  & codex plugin add $pluginName
  if ($LASTEXITCODE -ne 0) { throw '온비드 플러그인 설치에 실패했습니다.' }

  Write-Host ''
  Write-Host '설치가 완료되었습니다.' -ForegroundColor Green
  Write-Host 'Codex 앱을 완전히 다시 시작한 뒤 새 대화에서 "내 온비드 API 키가 정상인지 확인해줘"라고 요청하세요.'
  Write-Host 'API 키는 Windows 사용자 환경변수 ONBID_SERVICE_KEY에 저장되며, 원격 MCP 서버에는 저장되지 않습니다.'
} finally {
  $serviceKey = $null
  if (Get-Variable secureKey -ErrorAction SilentlyContinue) { Remove-Variable secureKey -ErrorAction SilentlyContinue }
}
