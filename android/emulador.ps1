# Abre o emulador "TV Box" do Play+ (AVD PlayPlus_TVBox), instala/atualiza o APK e abre o player.
#
# Uso (na raiz do projeto):
#   powershell -ExecutionPolicy Bypass -File android\emulador.ps1
#   powershell -ExecutionPolicy Bypass -File android\emulador.ps1 -Apk C:\caminho\playplus.apk
#   powershell -ExecutionPolicy Bypass -File android\emulador.ps1 -Wipe    # zera o emulador (volta à tela de configuração)
param(
    [string]$Apk = "$PSScriptRoot\app\build\outputs\apk\release\app-release.apk",
    [string]$Avd = 'PlayPlus_TVBox',
    [switch]$Wipe
)
$ErrorActionPreference = 'Stop'
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
$adb = "$sdk\platform-tools\adb.exe"
$emu = "$sdk\emulator\emulator.exe"
$pkg = 'com.playplus.player'

if (-not (Test-Path $adb) -or -not (Test-Path $emu)) { throw "Android SDK não encontrado em $sdk" }

$running = (& $adb devices) -match 'emulator-\d+\s+device'
if ($Wipe -and $running) { throw 'Feche o emulador antes de usar -Wipe.' }
if (-not $running) {
    Write-Host "Iniciando o emulador $Avd..."
    $emuArgs = @('-avd', $Avd, '-no-boot-anim', '-no-snapshot-save', '-gpu', 'auto', '-netdelay', 'none', '-netspeed', 'full')
    if ($Wipe) { $emuArgs += '-wipe-data' }
    $log = Join-Path $env:TEMP 'playplus-emulador.log'
    Start-Process -FilePath $emu -ArgumentList $emuArgs -NoNewWindow -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    & $adb wait-for-device
    do { Start-Sleep -Seconds 2 } until ((& $adb shell getprop sys.boot_completed) -match '1')
    Write-Host 'Emulador iniciado.'
}

if (Test-Path $Apk) {
    Write-Host "Instalando $Apk ..."
    & $adb install -r $Apk | Out-Host
} elseif (-not ((& $adb shell pm list packages $pkg) -match $pkg)) {
    throw "APK não encontrado: $Apk  (gere com: cd android; .\gradlew.bat assembleRelease)"
}

# Device Owner = quiosque completo (sem barra/HOME), reinício remoto, MAC real e atualização silenciosa.
if (-not ((& $adb shell dumpsys device_policy) -match [regex]::Escape("package=$pkg"))) {
    Write-Host 'Definindo o Play+ como Device Owner...'
    & $adb shell dpm set-device-owner "$pkg/.system.AdminReceiver" | Out-Host
}

& $adb shell am start -n "$pkg/.ui.MainActivity" | Out-Null
Write-Host ''
Write-Host 'Pronto. Se aparecer um código de pareamento, aprove-o no painel: Dispositivos > Adicionar por código.'
Write-Host 'Dentro do emulador, o seu computador é http://10.0.2.2:8080'
