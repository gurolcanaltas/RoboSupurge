param(
    [string]$ListenHost = "0.0.0.0",
    [int]$Port = 8080,
    [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$addon = Join-Path $PSScriptRoot "tuya_map_capture.py"

if ($OutputDir) {
    $env:TUYA_MAP_CAPTURE_DIR = $OutputDir
}

$mitmdump = Get-Command mitmdump -ErrorAction Stop
Write-Host "Dinleme: http://${ListenHost}:${Port}"
Write-Host "Cikti: $projectRoot\data\map-capture (TUYA_MAP_CAPTURE_DIR ile degisebilir)"
Write-Host "Yalnizca kendi telefonunuzu ve guvendiginiz Wi-Fi aginizi kullanin."
Write-Host "Durdurmak icin Ctrl+C; bitince telefondaki proxy ayarini da kapatin."

# flow-detail=0: imzali URL veya oturum bilgilerini konsola yazdirma.
& $mitmdump.Source `
    --listen-host $ListenHost `
    --listen-port $Port `
    --scripts $addon `
    --flow-detail 0
