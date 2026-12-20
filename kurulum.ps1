# Robot süpürge projesi: yeni Windows bilgisayarda tek seferlik kurulum.
#   PowerShell'de proje klasöründe:  powershell -ExecutionPolicy Bypass -File .\kurulum.ps1
# Yaptıkları: Python ve Node kontrolü, proje içine .venv, paketler, kurulum doğrulaması.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

function Find-Python {
    foreach ($c in @(@('py', '-3'), @('python'), @('python3'))) {
        $exe = Get-Command $c[0] -ErrorAction SilentlyContinue
        if (-not $exe) { continue }
        $args = @($c | Select-Object -Skip 1) + @('-c', 'import sys; print(sys.version_info >= (3, 10))')
        $ok = & $c[0] @args 2>$null
        if ($ok -eq 'True') { return ,$c }
    }
    return $null
}

Write-Host '== 1/4 Python' -ForegroundColor Cyan
$py = Find-Python
if (-not $py) {
    Write-Host 'Python 3.10+ bulunamadı. Kurun: winget install Python.Python.3.12  (ya da python.org, "Add to PATH" işaretli)' -ForegroundColor Red
    exit 1
}
Write-Host ("Bulundu: " + ($py -join ' '))

Write-Host '== 2/4 Node.js (3B maket)' -ForegroundColor Cyan
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host 'Node.js yok. Kurun: winget install OpenJS.NodeJS.LTS  sonra bu betiği yeni bir PowerShell penceresinde tekrar çalıştırın.' -ForegroundColor Yellow
} else { Write-Host ("Node " + (node --version)) }

Write-Host '== 3/4 Sanal ortam ve paketler (.venv)' -ForegroundColor Cyan
if (-not (Test-Path '.venv\Scripts\python.exe')) {
    $a = @($py | Select-Object -Skip 1) + @('-m', 'venv', '.venv')
    & $py[0] @a
}
& '.venv\Scripts\python.exe' -m pip install --upgrade pip --quiet
& '.venv\Scripts\python.exe' -m pip install -r requirements.txt --quiet
if ($LASTEXITCODE -ne 0) { Write-Host 'Paket kurulumu başarısız.' -ForegroundColor Red; exit 1 }

Write-Host '== 4/4 Doğrulama' -ForegroundColor Cyan
if (-not (Test-Path 'config.json')) {
    Write-Host 'config.json yok. Paketteki config.json dosyasını bu klasöre koyun ya da: .venv\Scripts\python.exe -m robo wizard' -ForegroundColor Yellow
}
& '.venv\Scripts\python.exe' tools\check_setup.py
Write-Host ''
Write-Host 'Başlatmak için:  3b-baslat.bat  (3B maket, http://127.0.0.1:8790)   ya da   baslat.bat  (kontrol paneli, http://localhost:8787)' -ForegroundColor Green
