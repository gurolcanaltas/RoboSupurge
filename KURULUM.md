# Projeyi başka bir bilgisayara taşıma ve kurma

Bu paket, Arçelik RS 9231 (Tuya) robot süpürgeyi HomeDirect olmadan kontrol eden projenin
tamamıdır: kaynak kod, anahtarlar (`config.json`), indirilmiş haritalar (`data/`) ve 3B maket.
Anahtarların değerleri ve nereden geldikleri `ANAHTARLAR.md` dosyasındadır.

> **Bu paket gizli anahtar içerir.** Anahtarlar robotu internetten yönetmeye yeter.
> Paketi yalnız kendi cihazlarınız arasında taşıyın; e-postayla, mesajla ya da herkese açık bir
> bulut klasörüyle paylaşmayın. Taşıdıktan sonra USB'deki ya da indirme klasöründeki zip'i silin.

## Gerekenler

| Yazılım | Sürüm | Ne için |
|---|---|---|
| Python | 3.10 veya üstü (3.12 önerilir) | Robot iletişimi, bulut API, kontrol paneli |
| Node.js | 18 veya üstü (LTS) | 3B maket sunucusu ve harita derleyici |
| İnternet | — | Tuya bulutu; 3B maket three.js'i jsDelivr CDN'den yükler |
| Aynı Wi-Fi (isteğe bağlı) | — | Yerel ağdan doğrudan komut (TCP 6668). 3B maket ve bölge komutları bulutla çalışır |

## Hızlı kurulum: Windows

1. Zip'i bir klasöre açın, örneğin `C:\RoboSupurge`. Yolda Türkçe karakter ya da boşluk
   olması sorun değil.
2. Python ve Node yoksa kurun (PowerShell, her biri ayrı):

```powershell
winget install Python.Python.3.12
```
```powershell
winget install OpenJS.NodeJS.LTS
```

3. **Yeni** bir PowerShell penceresi açın (PATH yenilensin), klasöre girip kurulumu çalıştırın:

```powershell
cd C:\RoboSupurge
```
```powershell
powershell -ExecutionPolicy Bypass -File .\kurulum.ps1
```

Betik proje içine `.venv` sanal ortamı kurar, paketleri yükler ve `tools/check_setup.py` ile
her şeyi dener. Sonda `SONUÇ: her şey hazır.` görmelisiniz. Yerel ağ satırındaki `[UYARI]`
normaldir (aşağıya bakın).

4. Başlatma:

| Dosya | Açılan adres | Ne |
|---|---|---|
| `3b-baslat.bat` | http://127.0.0.1:8790 | 3B maket: blok seçip bölge temizliği, yasak alan, engeller |
| `baslat.bat` | http://localhost:8787 | Web kontrol paneli: başlat/durdur, istasyon, harita, DP listesi |

## Hızlı kurulum: macOS / Linux

```bash
cd ~/RoboSupurge && bash kurulum.sh
```

Başlatma: `node viewer3d/serve.js` (3B maket) ve `.venv/bin/python -m robo serve` (panel).
Sunucu Python'u kendisi bulur: önce `.venv`, sonra `PYTHON` ortam değişkeni, sonra `python3`.

## Elle kurulum (betik kullanmadan)

```powershell
py -3 -m venv .venv
```
```powershell
.venv\Scripts\python.exe -m pip install -r requirements.txt
```
```powershell
.venv\Scripts\python.exe tools\check_setup.py
```

## Komutlar

Windows'ta `python` yerine `.venv\Scripts\python.exe`, macOS/Linux'ta `.venv/bin/python` yazın.

| Komut | Ne yapar |
|---|---|
| `python tools/check_setup.py` | Kurulumu uçtan uca dener; robota komut göndermez |
| `node viewer3d/serve.js` | 3B maket sunucusu (port 8790); her 10 dakikada yeni harita arar |
| `python tools/fetch_live_map.py` | Robotun güncel haritasını buluttan elle indirir |
| `node viewer3d/build_floors.js` | İndirilen haritalardan 3B maketi (`viewer3d/floors.js`) yeniden kurar |
| `python tools/send_zones.py query` | Robottaki yasak alanları okur |
| `python tools/send_zones.py forbidden` | `viewer3d/zones.json`'daki yasak alanları robota yazar (robottakilerin yerine geçer) |
| `python tools/send_zones.py clean` | `viewer3d/zones.json`'daki seçili bölgeleri temizletir (robot hareket eder) |
| `python -m robo serve` | Web kontrol paneli (port 8787) |
| `python -m robo status` | Tüm DP değerleri ve durum |
| `python -m robo cmd start` / `pause` / `resume` / `dock` / `locate` | Temel komutlar |
| `python -m robo discover` | Ağdaki robotu bulur, IP değiştiyse `config.json`'u günceller |
| `python -m robo wizard` | Anahtarları sıfırdan alır (robot yeniden eşleştirildiyse) |
| `python -m unittest discover -s tests -v` | Testler |

Ayarlanabilir ortam değişkenleri: `MAP_CHECK_MIN` (yeni harita kontrol aralığı, dakika,
varsayılan 10), `VIEWER_PORT` (3B maket portu, varsayılan 8790), `PYTHON` (Python yolu),
`ROBO_CONFIG` (başka bir config.json yolu).

## Bilmeniz gerekenler

- **Robota giden koordinatlar yalnız "Güncel" katta geçerlidir.** Üst Kat / Alt Kat eski
  kayıtlardır; robot o haritaları kullanmıyor ve onlardan gönderim kapalıdır.
- **Yerel ağ:** `config.json`'daki IP (192.168.1.50) eski ağın adresidir. Yeni bilgisayar
  aynı evde, aynı Wi-Fi'daysa `python -m robo discover` IP'yi bulur. Bulamazsa yalnız
  bulut üzerinden çalışılır; 3B maket ve bölge/yasak alan komutları bundan etkilenmez.
- **Yeni harita:** Robot haritayı buluta temizlik bittikten sonra yükler. 3B maket sunucusu
  açıkken bunu kendisi fark eder ve sayfayı yeniler.
- **Seçimleriniz:** 3B maketteki blok seçimleri ve yasak alanlar tarayıcının yerel
  deposunda durur. Yeni bilgisayarda boş başlar. Robotta kayıtlı yasak alanları
  "Robottan oku" ile geri alırsınız; son kaydedilen seçim `viewer3d/zones.json` içindedir.
- **Bulut kotası:** Tuya ücretsiz geliştirici planının aylık çağrı sınırı vardır. Kontrol
  aralığını çok kısaltmayın.

## Sorunlar

| Belirti | Çözüm |
|---|---|
| `py` / `python` bulunamadı | Python'u kurun, PowerShell'i kapatıp yeniden açın |
| `kurulum.ps1 cannot be loaded` | Komutu `powershell -ExecutionPolicy Bypass -File .\kurulum.ps1` biçiminde çalıştırın |
| `bulut çağrısı başarısız` / `token invalid` / `sign invalid` | Bilgisayar saatini otomatik eşitleyin (imzalar zamana bağlı) |
| `permission deny` / `No permissions` | iot.tuya.com → projenin API hizmetlerinin (IoT Core, Smart Home Basic) deneme süresi dolmuş olabilir; **Extend Trial** ile uzatın |
| Cihaz `offline` | Robotun Wi-Fi'ı ve Tuya/Smart Life uygulamasındaki durumu |
| `local_key` çalışmıyor | Robot yeniden eşleştirildiyse anahtar değişir: `python -m robo wizard` |
| 3B maket boş / beyaz | İnternet yok (three.js CDN) ya da sayfayı `file://` ile açtınız; `3b-baslat.bat` kullanın |
| Port dolu | `set VIEWER_PORT=8791` (PowerShell: `$env:VIEWER_PORT=8791`) ile başka port |

## Klasörler

```
config.json          Anahtarlar ve cihaz ayarları (GİZLİ)
ANAHTARLAR.md        Anahtarların açıklaması ve değerleri (GİZLİ; yalnız taşıma paketinde)
KURULUM.md           Bu dosya
kurulum.ps1/.sh      Tek seferlik kurulum
baslat.bat           Web kontrol paneli
3b-baslat.bat        3B maket
requirements.txt     Python paketleri
robo/                Python paketi: yerel protokol, bulut istemcisi, harita çözücü, bölge kodlayıcı, panel
tools/               fetch_live_map, send_zones, check_setup, yakalama araçları
viewer3d/            3B maket: index.html, serve.js, build_floors.js, floors.js, zones.json
data/maps/           İndirilen haritalar (live-*, history-*, saved-* eski kat arşivleri)
data/*-capture/      Komut ve harita yakalama oturumlarının kayıtları
docs/                Harita ve LIDAR araştırma raporu
tests/               Birim testleri
```
