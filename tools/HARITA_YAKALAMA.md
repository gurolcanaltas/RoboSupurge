# HomeDirect / Tuya harita trafiğini yakalama

Amaç, kendi süpürgenin harita dosyasını alıp mevcut web uygulamasında çözmek ve
çizmek. İlk tercih her zaman projede zaten bulunan resmî Tuya Open API yoludur:

```powershell
py -m robo map --download
```

Bu yol çalışıyorsa özel mobil API'yi taklit etmek gerekmez. **Anlık harita boş olsa bile
geçmiş kayıtlar çalışabilir:** bu cihazda resmî `map_download` ile iki farklı v2
`app_map` indirilip çözüldü. Web arayüzünde **Harita → Kayıtları getir → Harita** yolu
bu resmî indirmeyi ve Standart/LIDAR çizimini yapar; proxy zorunlu değildir.

Aşağıdaki yakalama, anlık `lay.bin`/`rou.bin` akışı veya mobil SDK davranışı ayrıca
gerektiğinde kullanılmalıdır.

## Statik APK incelemesinde gözlenenler

REA 7.0.0 + JADX 0.8.0 ile HomeDirect 1.1.0 (`com.arcelik.tud4`) incelendi; APK
çalıştırılmadı. Temel REA kanıtları:

- Paket envanteri: `ev_dff1aa5c5ffa9783defe033254a16ba7ca9426de25666313a6eb7afcc0d695d9`
- Android paket/manifest incelemesi: `ev_3ca288192ef18058d5ee376b0a091975681fc964ae11d9e1a9a30946cf5112a2`
- `IThingSweeper` sınıf envanteri: `ev_969f19066da2861e9f8d459783e77cbf37c27e5e88aaa374062859f9bb57b7db`
- HomeDirect base APK SHA-256: `f249e9425998e7547bdea67943dfee5c37acc39c6462bbc7767e135284bf24d8`

Statik olarak gözlenen akış:

1. `thing.m.dev.storage.config.get`, `type=Common` ve `devId` ile bulut depolama
   yapılandırması istiyor.
2. Cevaptaki `endpoint`, `region`, `ak`, `sk`, `token`, `expiration` ve `provider`
   alanları `ThingCloudStorageSignatureTools.generateSignedUrl` ile imzalı URL
   üretmekte kullanılıyor.
3. Anlık harita yolları `/layout/lay.bin` ve `/route/rou.bin`.
4. Geçmiş listesi için `thing.m.dev.common.file.list` bulunuyor.
5. `startConnectSweeperDataChannel` ve `startConnectSweeperByteDataChannel` adlı
   canlı kanallar da var. Bunların gerçek çalışma zamanı taşıyıcısı statik analizle
   kesinleşmedi; MQTT/P2P trafiği HTTP proxy'de görünmeyebilir.
6. İki uygulamadaki `miniapp_SweeperKit.js` dosyasının SHA-256 değeri aynı:
   `e15eed7f6ee921be4858120c8fc879b87314a9189c604b798a6f9abf9cc11bfc`.

Bunlar çalışma zamanı gözlemi değildir. Özellikle cihazının bu SDK yollarının
hangilerini kullandığı yakalama ile doğrulanmalıdır.

## 1. Yakalamayı başlat

Bilgisayar ve Android telefon aynı, güvendiğin Wi-Fi ağında olsun. Telefondaki VPN,
özel DNS ve reklam engelleyiciyi test süresince kapat. Bilgisayarda:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\capture-map.ps1
```

Varsayılan dinleme `0.0.0.0:8080`. Çıktılar `data/map-capture/session-.../` altına
yazılır. `data/` Git'e eklenmez. Farklı dizin için:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\capture-map.ps1 -OutputDir "$env:TEMP\tuya-map"
```

## 2. Telefonu proxy'ye bağla

1. Bilgisayarın yerel IP'sini `ipconfig` ile bul.
2. Android → Wi-Fi → mevcut ağ → gelişmiş → proxy → **Manuel**.
3. Sunucu: bilgisayar IP'si, bağlantı noktası: `8080`.
4. Telefon tarayıcısından `http://mitm.it` aç ve Android sertifikasını kur.
5. HomeDirect'i kapatıp yeniden aç; süpürgenin harita ekranına gir. Gerekirse kısa
   bir temizlik başlat/duraklat ve geçmiş haritaları aç.
6. `events.jsonl` ve `maps/*.bin` dosyalarının oluşup oluşmadığını kontrol et.
7. Bitince proxy'yi Ctrl+C ile durdur ve telefondaki proxy ayarını kapat.

`flow-detail=0` kullanılır; imzalı URL'ler konsola yazdırılmaz. Olay günlüğü URL
sorgularını, Authorization/Cookie başlıklarını ve istek gövdelerini içermez.

## Dosyalar

```text
data/map-capture/session-.../
  events.jsonl                       # Maskelenmiş olaylar ve dosya özetleri
  latest-map.json                    # Son yakalanan haritanın özeti
  maps/...-lay.bin                   # Yerleşim/harita verisi
  maps/...-rou.bin                   # Rota verisi
  private/storage-config.private.json # GİZLİ: AK/SK/token içerebilir
  private/file-list.private.json      # Geçmiş API cevabı
```

`private/` altındaki dosyaları paylaşma. Depolama tokenlarının süresi dolar; bunlar
uzun ömürlü entegrasyon anahtarı değildir. Harita analizi için `.bin` ve maskeli
`events.jsonl` yeterlidir.

## Sorun giderme

- **Hiç olay yok:** Telefon proxy'sini, bilgisayar IP'sini ve Windows Güvenlik
  Duvarı'nı kontrol et; HomeDirect'i tamamen kapatıp yeniden aç.
- **Sertifika/bağlantı hatası:** APK özel `networkSecurityConfig` kullanıyor. User-CA
  reddi veya certificate pinning olabilir. Ana telefonu değiştirmek yerine rootlu bir
  test emülatörü/cihazı ve kendi test hesabınla Frida tabanlı çalışma zamanı gözlemi
  gerekir. Bu durum statik analizden kesin olarak bilinmez.
- **Yalnızca bazı istekler görünüyor:** Paketlerde QUIC eklenti bildirimi var; QUIC,
  MQTT ve P2P akışları klasik HTTPS proxy kapsamının dışında kalabilir. UDP/443
  engellenince uygulamanın TCP/TLS'ye düşüp düşmediği ayrıca test edilmelidir.
- **Storage-config var ama `.bin` yok:** Harita ekranını yenile, geçmiş haritayı aç ve
  `events.jsonl` içindeki maskeli sunucu/yol ile HTTP durumunu incele.
- **Bin var ama görüntü yok:** Beklenen sonraki adım budur; gerçek dosyanın başlık,
  sıkıştırma ve piksel/rota yapısı çözülmeden LIDAR stili uygulanamaz.

## Entegrasyon durumu ve sonraki sıra

1. **Tamam:** Gerçek v2 `app_map` için bağımsız decoder ve fixture testleri.
2. **Tamam:** `width`, `height`, `origin`, RLE pikseller, odalar, ham ve grid rota.
3. **Tamam:** `/api/map/history/{id}/decoded` resmî indirme ve normalize JSON.
4. **Tamam:** Canvas renderer; Standart/LIDAR paleti, duvar/oda/rota katmanları.
5. **Sonraki:** Anlık `lay.bin`/`rou.bin`, 12 bayt `path_tail` ve koordinat orijinini
   canlı temizlikte doğrulama. Sürekli veri için önce resmî Open API ve LAN DP'leri
   (`path_data`, `request=get_both`) değerlendirilir. Mobil oturum tokenı veya özel
   uygulama imzasını taklit eden kalıcı istemci son ve kırılgan seçenektir.

Başka bir harita sürümüyle karşılaşılırsa piksel kodlaması, koordinat ölçeği veya rota
paketi varsayılmamalı; o sürüme ait gerçek fixture ayrıca incelenmelidir.
