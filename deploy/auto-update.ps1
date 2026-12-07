# Play+ — atualização automática a partir do GitHub (Windows, ambiente local).
# Mesmo comportamento do auto-update.sh: só reconstrói se houver commit novo e volta
# para a versão anterior se o build falhar.
#
# Agendar a cada 5 minutos (PowerShell como administrador):
#   $a = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$PWD\deploy\auto-update.ps1`""
#   $t = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
#   Register-ScheduledTask -TaskName "PlayPlus Update" -Action $a -Trigger $t
param([string]$Branch = "main")
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

git fetch --quiet origin $Branch
$local = (git rev-parse HEAD).Trim()
$remote = (git rev-parse "origin/$Branch").Trim()
if ($local -eq $remote) { exit 0 }

Write-Host "Nova versão: $($local.Substring(0,8)) -> $($remote.Substring(0,8))"
git merge --ff-only --quiet "origin/$Branch"
if ($LASTEXITCODE -ne 0) { Write-Host "Alterações locais impedem a atualização."; exit 1 }

docker compose build app
if ($LASTEXITCODE -ne 0) {
  Write-Host "Build falhou; mantendo versão atual."
  git reset --hard --quiet $local
  exit 1
}
docker compose up -d --remove-orphans
Write-Host "Atualizado."
