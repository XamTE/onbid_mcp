[CmdletBinding()]
param(
  [switch]$Check,
  [switch]$SkipGuide
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

$repositoryUrl = 'https://github.com/XamTE/onbid_mcp'
$rawInstallerUrl = 'https://raw.githubusercontent.com/XamTE/onbid_mcp/main/scripts/install.ps1'
$pluginId = 'onbid-public-auction@xamte-onbid'
$apiServices = @(
  [pscustomobject]@{
    Number = 1
    Name = '차세대 온비드 부동산 물건목록 조회서비스'
    Url = 'https://www.data.go.kr/data/15157207/openapi.do'
  },
  [pscustomobject]@{
    Number = 2
    Name = '차세대 온비드 부동산 물건상세 조회서비스'
    Url = 'https://www.data.go.kr/data/15157247/openapi.do'
  },
  [pscustomobject]@{
    Number = 3
    Name = '차세대 온비드 물건 입찰결과목록 조회서비스'
    Url = 'https://www.data.go.kr/data/15157252/openapi.do'
  }
)

function Assert-Prerequisites {
  if (-not (Get-Command codex -ErrorAction SilentlyContinue)) {
    throw 'Codex CLI를 찾을 수 없습니다. Codex를 설치하거나 최신 버전으로 업데이트한 뒤 다시 실행하세요.'
  }
}

function Show-ApiGuide {
  Write-Host ''
  Write-Host '============================================================' -ForegroundColor Cyan
  Write-Host ' 온비드 공매 MCP - API 신청 및 설치 마법사' -ForegroundColor Cyan
  Write-Host '============================================================' -ForegroundColor Cyan
  Write-Host ''
  Write-Host '공공데이터포털에서 아래 API 3개를 각각 활용신청해야 합니다.'
  Write-Host '세 신청 모두 같은 개인 서비스키 또는 프로젝트 서비스키를 선택하세요.'
  Write-Host ''
  foreach ($service in $apiServices) {
    Write-Host ("{0}. {1}" -f $service.Number, $service.Name) -ForegroundColor Yellow
    Write-Host ("   {0}" -f $service.Url)
  }
  Write-Host ''
  Write-Host '신청 순서:' -ForegroundColor Green
  Write-Host '  1) 각 페이지에서 [활용신청]을 누릅니다.'
  Write-Host '  2) 세 API 모두 동일한 서비스키를 선택합니다.'
  Write-Host '  3) 자동승인 후 마이페이지에서 [일반 인증키]를 복사합니다.'
  Write-Host '  4) 키는 채팅·메모장·GitHub에 올리지 말고 잠시 클립보드에만 보관합니다.'
  Write-Host ''

  $openPages = Read-Host 'API 활용신청 페이지 3개를 지금 브라우저로 열까요? [Y/n]'
  if ($openPages -notmatch '^(?i:n|no)$') {
    foreach ($service in $apiServices) {
      Start-Process $service.Url
    }
    Write-Host '브라우저에 신청 페이지 3개를 열었습니다.' -ForegroundColor Green
  }

  Write-Host ''
  [void](Read-Host '세 API의 활용신청·승인과 일반 인증키 복사를 마쳤으면 Enter를 누르세요')
}

function Resolve-InstallerPath {
  $localInstaller = Join-Path $PSScriptRoot 'install.ps1'
  if (Test-Path -LiteralPath $localInstaller) {
    return [pscustomobject]@{ Path = $localInstaller; Temporary = $false }
  }

  $temporaryInstaller = Join-Path ([System.IO.Path]::GetTempPath()) ("onbid-mcp-install-{0}.ps1" -f [guid]::NewGuid().ToString('N'))
  Write-Host 'GitHub에서 최신 설치 스크립트를 내려받는 중입니다...'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri $rawInstallerUrl -OutFile $temporaryInstaller
  return [pscustomobject]@{ Path = $temporaryInstaller; Temporary = $true }
}

function Confirm-Installation {
  $keyConfigured = -not [string]::IsNullOrWhiteSpace(
    [Environment]::GetEnvironmentVariable('ONBID_SERVICE_KEY', 'User')
  )
  if (-not $keyConfigured) {
    throw 'ONBID_SERVICE_KEY 사용자 환경변수가 등록되지 않았습니다.'
  }

  $pluginList = & codex plugin list --json 2>$null | ConvertFrom-Json
  $plugin = $pluginList.installed | Where-Object { $_.pluginId -eq $pluginId }
  if (-not $plugin -or -not $plugin.installed -or -not $plugin.enabled) {
    throw '온비드 플러그인이 설치·활성 상태로 확인되지 않았습니다.'
  }

  Write-Host ''
  Write-Host '최종 확인 완료' -ForegroundColor Green
  Write-Host ("  플러그인: {0}" -f $pluginId)
  Write-Host ("  버전: {0}" -f $plugin.version)
  Write-Host '  상태: 설치됨 / 활성화됨'
  Write-Host '  API 키: Windows 사용자 환경변수에 등록됨 (값은 표시하지 않음)'
}

try {
  Assert-Prerequisites

  if ($Check) {
    $installer = Resolve-InstallerPath
    try {
      $parseErrors = $null
      [System.Management.Automation.Language.Parser]::ParseFile(
        $installer.Path,
        [ref]$null,
        [ref]$parseErrors
      ) > $null
      if ($parseErrors) {
        throw 'install.ps1 PowerShell 구문 검사에 실패했습니다.'
      }
    } finally {
      if ($installer.Temporary -and (Test-Path -LiteralPath $installer.Path)) {
        Remove-Item -LiteralPath $installer.Path -Force
      }
    }
    Write-Host '설치 마법사 사전 점검을 통과했습니다.' -ForegroundColor Green
    exit 0
  }

  if (-not $SkipGuide) {
    Show-ApiGuide
  }

  $installer = Resolve-InstallerPath
  try {
    & $installer.Path
  } finally {
    if ($installer.Temporary -and (Test-Path -LiteralPath $installer.Path)) {
      Remove-Item -LiteralPath $installer.Path -Force
    }
  }

  Confirm-Installation
  Write-Host ''
  Write-Host '설치가 모두 끝났습니다. Codex 앱을 완전히 종료한 뒤 다시 실행하세요.' -ForegroundColor Green
  Write-Host '새 대화에서 "내 온비드 API 키가 정상인지 확인해줘"라고 요청하면 됩니다.'
  Write-Host ("도움말과 소스: {0}" -f $repositoryUrl)
  exit 0
} catch {
  Write-Host ''
  Write-Host '설치를 완료하지 못했습니다.' -ForegroundColor Red
  Write-Host $_.Exception.Message -ForegroundColor Red
  Write-Host 'API 키는 보내지 말고, 오류 문구만 확인해 주세요.'
  exit 1
}
