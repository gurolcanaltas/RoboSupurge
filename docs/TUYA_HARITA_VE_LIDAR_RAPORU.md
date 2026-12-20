# Tuya / HomeDirect Harita ve LIDAR Araştırma Raporu

**Tarih:** 9 Aralık 2026  
**Cihaz:** Arçelik RS 9231 / Tuya  
**İncelenen uygulamalar:** HomeDirect 1.1.0 (`com.arcelik.tud4`), Tuya Smart 7.14.0 (`com.tuya.smart`)  
**Kapsam:** Resmî bulut API'leri, APK statik analizi, harita dosya biçimleri, Tuya LAN DP'leri, ham LIDAR ve 2.5B/3B model olasılıkları

> Bu raporda erişim anahtarları, cihaz `localKey` değeri, oturum tokenları ve imzalı indirme URL'leri bulunmaz. Çıkarımlar, doğrulanmış gözlemlerden ayrıca belirtilmiştir.

## 1. Yönetici özeti

- Tuya'nın anlık harita ucu şu ana kadar boş sonuç döndürdü; ancak **geçmiş harita listesi ve geçmiş harita indirme resmî Open API üzerinden çalışıyor.**
- Hesapta başlatılmış **Sweeping Robot Open Service Trial** yetkisi bulunuyor. Harita API'lerinin çalışması bu yetkiyle ilişkilidir; süresiz veya her hesapta açık bir hizmet olduğu söylenemez.
- İki normal temizlik geçmişi indirilip **Tuya Laser v2 + ham LZ4** biçimi başarıyla çözüldü; oda ve rota verileri web arayüzünde Standart/LIDAR stilleriyle çizildi.
- Kayıtlı “Üst Kat” ve “Alt Kat” haritalarında daha zengin paketler bulundu. Büyük `app_map` dosyaları **gzip + TAR arşivi** ve grid, rota/poz, oda bölümleme, şarj/odometri ile temizlik istatistikleri içeriyor.
- İncelenen bulut ve LAN yollarında **ham LIDAR açı/mesafe/zaman/yoğunluk taraması bulunamadı.**
- Mobil canlı kanal MQTT protokol 601 üzerinden yalnızca `mapPath`, `mapType` ve `devId` taşıyor; uygulamaya ham LIDAR akışı gelmiyor.
- Mevcut verilerle gerçek 3B LIDAR rekonstrüksiyonu değil, **2B haritadan türetilmiş 2.5B model ve nokta bulutu** üretilebilir.
- Engel konumları/şekilleri çıkarılabilir; fakat “kablo, ayakkabı, sandalye” gibi semantik nesne etiketleri mevcut harita verisinde yok.

## 2. Kullanılan yöntemler

1. HomeDirect ve Tuya Smart paketlerinden base APK'lar ayrıldı.
2. REA 7.0.0 ve JADX 0.8.0 ile APK'lar çalıştırılmadan statik olarak incelendi.
3. Resmî Tuya Open API uçları mevcut hesapla çağrıldı.
4. İndirilen gerçek haritalar üzerinde başlık, LZ4, gzip ve TAR analizi yapıldı.
5. Tuya LAN üzerinden `request=get_both` gönderilip DP güncellemeleri dinlendi.
6. FastAPI ve Canvas entegrasyonu gerçek tarayıcıda doğrulandı.
7. Gizli değerler rapor ve olay günlüklerinden çıkarıldı.

### REA kanıt referansları

- HomeDirect paket envanteri: `ev_dff1aa5c5ffa9783defe033254a16ba7ca9426de25666313a6eb7afcc0d695d9`
- Android paket/manifest: `ev_3ca288192ef18058d5ee376b0a091975681fc964ae11d9e1a9a30946cf5112a2`
- `IThingSweeper`: `ev_969f19066da2861e9f8d459783e77cbf37c27e5e88aaa374062859f9bb57b7db`
- HomeDirect base APK SHA-256: `f249e9425998e7547bdea67943dfee5c37acc39c6462bbc7767e135284bf24d8`
- Tuya Smart base APK SHA-256: `a0217820ae1ae4637a0188697e29fdb45a568cc9500eb5ad60c4464285efd460`

Statik APK bulguları çalışma zamanı davranışı olarak değerlendirilmemiş; API ve cihaz deneyleriyle ayrıca sınanmıştır.

## 3. Bulut API ve Trial yetkisi

### Doğrulanan resmî uçlar

- `GET /v1.0/users/sweepers/file/{device_id}/realtime-map`
- `GET /v1.0/users/sweepers/file/{device_id}/list`
- `GET /v1.0/users/sweepers/file/{device_id}/download?id=...`

### Sonuçlar

| Kontrol | Sonuç |
|---|---|
| Anlık harita | Boş dosya listesi döndü; yetki hatası değil |
| `pic` geçmiş liste | 14 kayıt |
| Geçmiş `app_map` indirme | Başarılı |
| `collect_recode` liste | 2 kayıtlı harita: “Üst Kat” ve “Alt Kat” |
| Kayıtlı harita indirme | `app_map` ve `robot_map` bağlantıları başarılı |

### Trial'ın anlamı

Sweeping Robot Open Service, robot süpürgelere özel bulut API paketidir. Mevcut hesapta Trial başlatılmış olması harita uçlarının neden çalıştığını açıklar.

- Trial bitiş tarihi ve kota bu incelemede kontrol edilmedi.
- Yeni veya yetkisiz bir projede aynı çağrıların çalışacağı iddia edilemez.
- Trial sona ererse buluttan yeni/geçmiş harita indirme yetki hatası verebilir.
- LAN kontrolü ve önceden indirilmiş dosyalar bundan etkilenmez; `localKey` yenileme veya cihazı yeniden eşleştirme senaryoları ayrıca değerlendirilmelidir.

**Yapılacak:** Tuya IoT Platform'daki hizmet sayfasından Trial bitiş tarihi ve kota not edilmeli.

## 4. Normal temizlik geçmişi: Tuya Laser v2

### Gerçek dosyalar

| Kayıt | Boyut | Harita | Odalar | Rota |
|---|---:|---|---|---:|
| `2608511820` | 5.648 bayt | 299×188 | Room1, Room2 | 418 nokta |
| `2569857825` | 3.959 bayt | 299×188 | Room1, Room2 | 16 nokta |

İlk dosya:

`data/maps/history-2608511820-app-map.bin`

İlk dosya SHA-256:

`60579e744eb8536551c3976c12f6d043010f9eb6c6b673dfa10df640b12235c2`

### Doğrulanan biçim

- 24 bayt ana başlık
- Sürüm: v2
- Genişlik/yükseklik: big-endian 16 bit
- Çözünürlük alanı: 5 birim
- Şarj noktası
- Açılmış veri boyutu ve sıkıştırılmış blok boyutu
- Ham LZ4 blok
- Piksel/hücre dizisi
- Oda kayıtları
- 13 bayt rota başlığı
- Big-endian işaretli 16 bit X/Y rota noktaları
- Ek kuyruk verisi

İlk örnekte:

- LZ4 çıktısı: **56.308 bayt**
- Harita alanı: **299×188 = 56.212 bayt**
- Oda bölümü: **96 bayt**
- Rota: **418 nokta**
- Rota sonrası ek veri: **12 bayt**

`extend` alanındaki `3951_1685_12` değerleri dosyadaki bölüm sınırlarıyla uyumludur:

- İlk 3.951 bayt: ana başlık + sıkıştırılmış harita
- 1.685 bayt: 13 bayt rota başlığı + 418×4 bayt nokta
- 12 bayt: ek kuyruk

### Piksel gözlemleri

İlk haritada görülen değerler:

- `224` / `0xE0`: arka plan adayı
- `241` / `0xF1`: duvar adayı
- `15` / `0x0F`: Room1
- `23` / `0x17`: Room2
- `231` / `0xE7`: diğer iç/boş alan

Oda piksellerinde `(roomId << 3) | 0x07` örüntüsü gözlendi. Bu eşleme mevcut renderer'da kullanılıyor; başka modellerde yeniden doğrulanmalıdır.

### Açık noktalar

- 12 bayt kuyruk iki adet 6 baytlık işaret gibi görünse de anlamı doğrulanmadı.
- `path_grid` için X/10, ters Y/10 ve başlık orijinini ekleme dönüşümü gerçek fixture'a göre çıkarıldı; ham rota değerleri de saklanıyor.
- V2 başlıktaki 5 birim ve `Grid.map` içindeki 0.05 değeri büyük olasılıkla 5 cm ölçeğine işaret ediyor; fiziksel ölçümle doğrulanmalı.

## 5. Kayıtlı kat haritaları: zengin TAR paketleri

`collect_recode` kayıtları:

| Kayıt | İçerik |
|---|---|
| `1537243150` | “Üst Kat” |
| `1423379041` | “Alt Kat” |

Her ikisinde de `app_map` ve `robot_map` indirme anahtarları bulundu.

### `robot_map` sonuçları

| Kayıt | Boyut | Harita | Oda sayısı | Ek veri |
|---|---:|---|---:|---:|
| Üst Kat | 6.201 bayt | 329×271 | 6 | 12 bayt |
| Alt Kat | 8.546 bayt | 332×341 | 11 | 12 bayt |

Bu dosyalar v2 harita/LZ4 yapısı taşıyor. Normal temizlik geçmişindeki 13 bayt rota başlığı ve nokta dizisi bu dosyalarda bulunmuyor; mevcut `decode_tuya_map` fonksiyonunun bu varyant için ayrıca uyumluluk dalı eklenmeli.

Çıkarılan dosyalar:

- `data/maps/saved-1537243150-robot-map.bin`
- `data/maps/saved-1423379041-robot-map.bin`

### Büyük `app_map` arşivleri

| Kayıt | gzip boyutu | Açılmış TAR boyutu |
|---|---:|---:|
| Üst Kat | 238.065 bayt | 434.176 bayt |
| Alt Kat | 313.327 bayt | 662.528 bayt |

Arşiv üyeleri:

| Dosya | Doğrulanan/olası içerik |
|---|---|
| `AreaSetting` | JSON; oda ID'leri, isimleri ve merkez/konum değerleri |
| `CleanInfo.json` | JSON; toplam ve son temizlik istatistikleri |
| `CleanInfoBak.json` | Önceki istatistik yedeği |
| `Grid.map` | Grid/occupancy verisi adayı; 0.05 çözünürlük değeri gözlendi |
| `path_map` | Rota/harita yardımcı verisi adayı |
| `PathAndPos` | Rota ve poz/odometri kaydı adayı |
| `segMapFram` | Oda bölümleme verisi adayı |
| `Charger` | Şarj konumu/yönü adayı |
| `ChgerOdoPose` | Şarj odometri pozu adayı |
| `StartOdoPose` | Başlangıç odometri pozu adayı |
| `Binary.map` | 12 bayt sıfır veri |
| `ChargerType` | 1 bayt tip |
| `MapLimitionSizeFile` | Harita sınır/çözünürlük verisi adayı |
| `LastCleanInfo` | Son temizlik ikili kaydı |
| `FindChgerEndPose`, `FoundIrSignalPose` | Şarj/IR poz bayrakları |

`Grid.map`, `path_map`, `PathAndPos` ve `segMapFram` için yalnızca başlık ve yapı gözlemi yapıldı; tam decoder henüz yazılmadı. Bu nedenle tablodaki “aday” ifadeleri kesin biçim iddiası değildir.

Çıkarılan üyeler:

- `data/maps/saved-1537243150-files/`
- `data/maps/saved-1423379041-files/`

## 6. Ham LIDAR araştırması

### Mobil uygulama / MQTT

Statik analizde:

- `startConnectSweeperDataChannel`, MQTT retain channel listener kaydediyor.
- `startConnectSweeperByteDataChannel`, aynı kanala byte adaptörü ekliyor.
- MQTT mesajında **protokol 601** koşulu var.
- `SweeperDataBean` alanları yalnızca `mapPath`, `mapType`, `devId`.

**Sonuç:** Uygulamaya gelen canlı mesaj ham LIDAR değil, harita dosyası konumu/bildirimi. Frida ile telefonu dinlemek, uygulamaya hiç gelmeyen ham sensör verisini üretemez.

### Tuya LAN `get_both` deneyi

Cihaza hareket komutu verilmeden `request=get_both` gönderildi ve 12 saniye dinlendi.

Sonuçlar:

- `path_data` alınmadı.
- `command_trans` üzerinden yalnızca birkaç küçük mesaj geldi.
- Base64 çözülen paketler 5, 7 ve 6 bayt uzunluğunda.
- Sürekli veya yüksek hacimli açı/mesafe akışı gözlenmedi.

Kayıt:

`data/maps/lan-get-both-events.json`

**Üretici notu:** Robot, Shenzhen Free Dynamics Development Co., Ltd. (freedynamics.com) üretimidir. Cihazda yetkili bir müdahale portu yoktur, teknik bir kılavuzda da ham LIDAR arayüzü bulunamadı; ham LIDAR verisi Tuya üzerinden geçiyor ancak uzaktan müdahale edilemiyor; bu yüzden cihaza tam erişim sağlanamadı ve P4'teki donanım yolu denenmedi.

**Sonuç:** İncelenen Tuya bulut ve LAN yollarında ham LIDAR bulunamadı. Bu, cihazın hiçbir özel/dokümante edilmemiş kanalında bulunamayacağını kanıtlamaz; yalnızca mevcut yolların ham tarama sağlamadığını gösterir.

## 7. Engel tanıma ve 3B model değerlendirmesi

### Mevcut veriyle mümkün olanlar

- Occupancy hücrelerinden duvar/engel noktaları
- Oda zeminleri ve oda renkleri
- Robot rotası ve pozları
- Şarj istasyonu konumu
- Duvarları sabit yüksekliğe yükseltilmiş **2.5B mesh**
- Three.js ile döndürme/yakınlaştırma
- OBJ, STL veya glTF/GLB dışa aktarım
- Gerçek tarama yerine haritadan türetilmiş LIDAR benzeri nokta bulutu

### Mevcut veriyle mümkün olmayanlar

- Ham açı/mesafe/zaman/yoğunluk ölçümleri
- Ölçüm doğruluğunda gerçek 3B oda taraması
- Mobilya ve nesnelerin gerçek yükseklikleri
- Engel türünün kesin semantik sınıfı

APK'daki `object_detection_labelmap.txt` genel COCO/kamera etiketleri içeriyor. Bu dosyanın varlığı RS 9231'in kamerayla nesne tanıdığını veya bu etiketleri haritaya yazdığını göstermez. İncelenen harita paketlerinde nesne/engel sınıfı bulunmadı.

Ham 2B LIDAR elde edilse bile beklenen veri çoğunlukla `zaman + açı + mesafe + olası yoğunluk` olacaktır. Bu, nesnenin konumunu ve şeklini iyileştirir; “kablo/ayakkabı/sandalye” etiketi için kamera, başka sensör veya kullanıcı etiketleme gerekir.

## 8. Projeye eklenen çalışan özellikler

### Decoder

`robo/mapdata.py`

- V2 başlık doğrulama
- Güvenli boyut sınırları
- Ham LZ4 çözme
- Oda kayıtları
- Rota ve RLE piksel satırları
- Ham ve normalize rota koordinatları

### API

`robo/server/app.py`

```http
GET /api/map/history/{file_id}/decoded
```

- Resmî API'den `app_map` indirir.
- İmzalı URL'yi istemciye döndürmez.
- Harita, oda ve rota JSON'u üretir.
- Dosyayı `data/maps/` altında saklar.

### Web arayüzü

- Geçmiş kayıt seçme
- Standart ve LIDAR temaları
- Rota açma/kapatma
- Oda ve şarj noktası gösterimi
- Canvas üzerinde gerçek harita çizimi

### Trafik yakalama aracı

- `tools/tuya_map_capture.py`
- `tools/capture-map.ps1`
- `tools/HARITA_YAKALAMA.md`

İmzalı sorguları, Authorization/Cookie başlıklarını ve istek gövdelerini olay günlüğüne yazmaz. Gizli depolama cevapları yalnızca Git dışındaki `data/` altına kaydedilir.

### Doğrulama

- **47 otomatik test geçti.**
- JavaScript sözdizimi kontrolü geçti.
- İki normal temizlik geçmişi gerçek API üzerinden çözüldü.
- Standart ve LIDAR görünümleri tarayıcıda doğrulandı.
- Tarayıcı konsolunda hata görülmedi.

## 9. Öncelikli yapılacaklar

### P0 — Veriyi ve erişimi koru

- [ ] Trial bitiş tarihi ve kotasını not et.
- [ ] İki kayıtlı kat haritasının orijinal `app_map` ve `robot_map` dosyalarını yedekle.
- [ ] `config.json`, imzalı URL'ler ve `data/map-capture/.../private/` içeriğini paylaşma.
- [ ] Gerçek ev haritalarını herkese açık fixture/repository içine koyma; sentetik test fixture'ları kullan.

### P1 — Kayıtlı harita paketlerini entegre et **(önerilen sonraki geliştirme)**

- [ ] `app_map` gzip + TAR okuyucu ve güvenli arşiv üye doğrulaması ekle.
- [ ] `robot_map` varyantında rotasız/12 bayt kuyruklu v2 decoder desteği ekle.
- [ ] `Grid.map` başlık, hücre tipi, boyut ve koordinat sistemini çöz.
- [ ] `path_map` ve `PathAndPos` kayıt yapılarını çöz.
- [ ] `segMapFram` ile oda bölümlemesini ortak modele bağla.
- [ ] `AreaSetting` ve `CleanInfo.json` alanlarını API modeline ekle.
- [ ] İki gerçek arşivden alınan küçük, anonimleştirilmiş sentetik fixture'larla test yaz.
- [ ] Kayıtlı kat haritaları için yeni API ve kullanıcı seçimi ekle.

### P2 — 2.5B görünüm ve dışa aktarım

- [ ] Ortak harita modelinden Three.js sahnesi üret.
- [ ] Oda zeminleri, yükseltilmiş duvarlar, rota ve şarj noktası katmanlarını ayır.
- [ ] Ölçeği doğrulanana kadar fiziksel ölçüleri “yaklaşık” olarak göster.
- [ ] GLB/OBJ dışa aktarım ekle.
- [ ] LIDAR görünümünün gerçek tarama değil, grid türevi olduğunu arayüzde belirt.

### P3 — Anlık harita ve ağ araştırması

- [ ] Aktif temizlik sırasında `py -m robo map --download` komutunu yeniden dene.
- [ ] Anlık dosya yine boşsa telefon trafiğini `tools/capture-map.ps1` ile yakala.
- [ ] Bu kez telefon yerine robotun trafiğini router port mirror/OpenWrt/hotspot ile yakala.
- [ ] Temizlik sırasında sürekli yüksek hacimli UDP/TCP akışı olup olmadığını incele.
- [ ] MQTT/P2P/QUIC akışlarını HTTPS haritalarından ayrı sınıflandır.

### P4 — Gerçek ham 2B LIDAR için donanım yolu

- [ ] LIDAR modülü ve ana kart etiketlerinin net fotoğraflarını al.
- [ ] Modül üretici/modelini ve besleme/sinyal gerilimini doğrula.
- [ ] Önce yalnızca LIDAR TX hattını logic analyzer veya uygun USB-UART ile pasif dinle.
- [ ] Besleme pinine bağlanma; 3.3V/5V doğrulanmadan USB-UART kullanma.
- [ ] Şebeke/şarj bağlantısını ayır ve batarya güvenliğine dikkat et.
- [ ] Baud rate, frame eşleşmesi ve paket yapısını belirle.
- [ ] sigrok/CSV kaydından açı/mesafe decoder'ı yaz.
- [ ] Ana kart debug UART/firmware incelemesini son seçenek olarak değerlendir.

### P5 — Engel sınıflandırması

- [ ] Ham tarama olmadan yalnızca geometrik sınıflandırma yap: duvar, küçük engel kümesi, açık alan.
- [ ] Kesin nesne adı gerekiyorsa kamera/ek sensör veya kullanıcı etiketleme tasarla.
- [ ] APK'daki genel COCO listesini cihaz özelliği olarak sunma.

## 10. Önerilen somut sonraki adım

**Önce P1 yapılmalı:** Kayıtlı kat haritalarının TAR paketlerini okuyup `Grid.map`, `PathAndPos` ve `segMapFram` biçimlerini çözmek. Bunlar şu an elimizdeki en zengin ve en güvenilir veri kaynağı. Ardından aynı ortak modelle Three.js 2.5B görünüm üretilebilir.

Ham LIDAR çalışması paralel bir araştırma olarak kalmalı; mevcut Tuya API'sinden ham tarama beklemeden, önce robotun ağ trafiği ve ardından gerekirse LIDAR modülünün pasif UART kaydı incelenmelidir.
