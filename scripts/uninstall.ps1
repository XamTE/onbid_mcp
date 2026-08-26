[CmdletBinding()]
param(
  [switch]$KeepApiKey
)

$ErrorActionPreference = 'Stop'

if (Get-Command codex -ErrorAction SilentlyContinue) {
  & codex plugin remove onbid-public-auction@xamte-onbid
  & codex plugin marketplace remove xamte-onbid
}

if (-not $KeepApiKey) {
  [Environment]::SetEnvironmentVariable('ONBID_SERVICE_KEY', $null, 'User')
  Remove-Item Env:ONBID_SERVICE_KEY -ErrorAction SilentlyContinue
  Write-Host 'ONBID_SERVICE_KEY 사용자 환경변수도 제거했습니다.'
}

Write-Host '온비드 공매 플러그인을 제거했습니다. Codex 앱을 다시 시작하세요.' -ForegroundColor Green
