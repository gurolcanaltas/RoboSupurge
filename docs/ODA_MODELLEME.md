# Yeni oda modelleme: yöntem, kurallar ve hazır istem

Amaç: robotun taradığı her odayı, "Ana oda" ile **aynı ayrıntı ve aynı görsel dille** 3B modellemek. Model, robotun LIDAR haritasıyla birebir hizalı olmalı; çünkü kare seçimi, yasak alan ve robotun rotası aynı koordinatları kullanır.

> Fotoğraftan tam otomatik 3B (fotogrametri) bu projede yok. Ayrıntılı model, aşağıdaki istemle bir yapay zekâ ajanının (ör. bu projede çalışan asistan) fotoğraflara bakarak `room.js` yazmasıyla üretilir. Tutarlılığı ortak yapı taşları, ortak malzeme paleti ve doğrulama adımları sağlar.

## 1. Mimari (oda oda ayrım)

| Parça | Yer | Görevi |
|---|---|---|
| Motor | `robo/server/static/menubar/room.js` | Kamera, ışık (gün saati), robot, rota planlama, kare seçimi, yasak alan, engeller; ortak yapı taşları ve malzeme paleti |
| Oda kaydı | `rooms/index.json` | `{ slug, name, lidar }` listesi; `lidar` = LIDAR oda rakamı (`room-map.json`) |
| Oda tanımı | `rooms/<slug>/room.json` | Ad, LIDAR oda no, hizalama (`anchor`), dış hat (`outline`), ışık konumları (`lights`) |
| Oda modülü | `rooms/<slug>/room.js` | `export default function furnish(k)`: zemin, duvarlar, mobilya, istasyon; dönüş `{ DOCK, dockLed, hooks }` |
| Oda özeti | `rooms/<slug>/BRIEF.md` | LIDAR ölçüleri, kapı ve mobilya adayları, fotoğraf listesi (araç üretir) |
| Fotoğraflar | `rooms/<slug>/photos/` | Kullanıcının çektiği görseller |

Modeli olmayan LIDAR odaları otomatik **taslak** olarak gösterilir (zemin, maket yüksekliğinde duvarlar, LIDAR engel kutuları). Panelde ve Harita penceresinde oda seçiciden geçilir; önizleme adresi: `…/menubar/index.html?room=<slug>` ya da `?room=lidar:<rakam>`.

## 2. Adımlar

1. **Tara:** Robot yeni odayı temizlesin; sunucu haritayı yeniden kurar (`room-map.json`). `node tools/new_room.js --list` ile LIDAR oda rakamını bulun.
2. **İskelet:** `node tools/new_room.js <rakam> <slug> "Oda adı"`
   Dış hat, hizalama, kapı ve mobilya adayları, ışık ızgarası, `room.js` iskeleti ve `BRIEF.md` üretilir; oda kayda eklenir.
3. **Fotoğraf:** `BRIEF.md`'deki listeye göre görselleri `rooms/<slug>/photos/` klasörüne koyun ve ölçü notlarını ekleyin.
4. **Modelle:** Aşağıdaki istemi ajana verin.
5. **Doğrula:** Bölüm 5'teki kontroller; dört standart açıdan ekran görüntüsü.

## 3. Tutarlılık kuralları (her oda)

**Koordinat ve ölçek**
- Birim metre. Tasarım çerçevesi: x doğuya, z güneye (sahne z = −harita y). Zemin y = 0.
- Duvar iç yüzleri LIDAR dış hattıyla ±5 cm. Dış hat yalnız fotoğraf ölçüsüyle ve gerekçeyle değiştirilir.
- Kapı yüksekliği 2.05, standart tavan 2.3 (fotoğraf/ölçü farklıysa onu kullan), süpürgelik 0.07, duvar kalınlığı `WT` = 0.12.

**Yapı taşları (yeniden yazma, kullan)**
- Zemin: `floorPoly(outline)`. Parke dokusu dünya koordinatlı, odalar arasında kesintisiz.
- Duvarlar: `wallsFromOutline(outline, { h, openings })` ya da özel duvar için `makeWall` + `zoneWall` (kameraya dönük duvar otomatik alçalır).
- Nişler: `nicheRect`, `lining`. İstasyon: `dockStation(x, z, yön)`.
- Geometri: `zone(x, z, yön)` ile mobilyanın yerel çerçevesine geç; `rb / bx / cy / sp / rod / wire / put` ile modelle; `zone(0, 0, 0)` ile çık.
- Her yer kaplayan mobilya için `block(x0, z0, x1, z1)` (yerel): robot rotası ve temas gölgesi buradan gelir.

**Malzeme paleti (kitten; yeni renk gerekiyorsa `M(renk, pürüzlülük, metallik)` ile türet)**
`WHITE` duvar/beyaz eşya · `BLACK`, `BLACK2` siyah metal/plastik · `STEEL`, `SILV` metal · `WALNUT`, `WALNUT_D`, `OAKB` ahşap · `GLASS` cam · `LIGHTM` ışıklı yüzey (armatür) · `sheer` tül · `ROPE` ip/kumaş.
Desen gerekiyorsa `tex(w, h, çizim)` ile tuval dokusu; gerçek fotoğraf dokusu (halı, poster) yalnız düz yüzeyde, `rooms/<slug>/` altında.

**Ayrıntı seviyesi (Ana oda ölçütü)**
- Büyük mobilya (yatak, masa, dolap, koltuk, raf): gerçek oranlar, ayaklar, kenar pahları, kapak/çekmece çizgileri, kumaş kırışığı ya da dikiş.
- Orta nesneler (monitör, lamba, sandalye, bitki, sepet): tanınır siluet; 20–200 üçgenlik ilkel parçalar.
- Küçük eşya (kitap, şişe, kablo): yalnız sahneyi tanıtıyorsa; kalabalık değil.
- Duvar öğeleri: kapı (pervaz, kol), pencere (çerçeve, cam, jaluzi/perde), priz, radyatör, klima, raf.
- Uydurma yok: fotoğrafta görünmeyen nesne eklenmez; emin olunmayan ölçü BRIEF.md'ye "tahmini" diye yazılır.

**Işık (room.json `lights`, tasarım çerçevesi)**
- `ceiling`: gerçek tavan armatürlerinin [x, z] konumları; `ceilingY`.
- `windows`: her pencere için [x, y, z (iç yüz), dx, dz (içeri yön)].
- `niches`: aşağı bakan spot [x, y, z, hedefX, hedefZ]; `lamps`: abajur [x, y, z].
- Armatürlerin görünen yüzeyi `LIGHTM` ile yapılır; gün saati denetleyicisi parlaklığını ışıkla birlikte değiştirir.
- Jaluzi malzemesi ve monitör duvar parıltısı varsa modül `hooks: { SHUT, glow, monitor: true }` döndürür.

**Performans**
- Geometriler kit tarafından malzeme başına birleştirilir; yeni malzemeyi gereksiz çoğaltma (`M()` önbelleklidir).
- Yeni ışık ekleme yalnız `room.json` üzerinden; gölgeyi yalnız güneş verir.

## 4. Hazır istem (ajan için)

Aşağıdaki metni `<slug>` ve `<Oda adı>` doldurularak ajana verin:

```text
RoboSupurge projesinde "<Oda adı>" odasını 3B modelleyeceksin. Oda klasörü: robo/server/static/menubar/rooms/<slug>/

Önce oku:
- docs/ODA_MODELLEME.md (bu belge; kurallar bağlayıcı)
- rooms/<slug>/BRIEF.md (LIDAR ölçüleri, kapı ve mobilya adayları), rooms/<slug>/room.json, rooms/<slug>/room.js (iskelet)
- rooms/<slug>/photos/ içindeki tüm görseller
- Ayrıntı ve üslup örneği: rooms/oda-1/room.js (Ana oda). Aynı kit fonksiyonlarını, malzeme paletini ve ayrıntı seviyesini kullan.

Yap:
1. Fotoğraflardan oda planını çıkar: her duvardaki kapı/pencere/niş, her mobilyanın yeri, yönü ve ölçüsü.
   Ölçek için LIDAR dış hattını (outline) ve BRIEF'teki mobilya adaylarını referans al; fotoğraftaki bilinen ölçüleri
   (kapı 2.05 m, priz yüksekliği ~0.3 m, yatak 1.6×2.0 m gibi) kullan. Her mobilya için tahmini ölçüyü ve dayanağını
   BRIEF.md'ye "Model kararları" başlığı altında yaz.
2. room.json: dış hattı yalnız fotoğraf/ölçü gerektiriyorsa düzelt (±5 cm kuralı); lights alanını gerçek armatür,
   pencere, niş ve lambalara göre doldur.
3. room.js: iskeletteki bölümleri doldur. Duvar açıklıkları (OPENINGS), sonra duvar öğeleri, sonra her mobilya
   (zone -> modelle -> block -> zone(0,0,0)). Dosyayı bölümlere ayır ve her bölümün başına kısa Türkçe yorum yaz.
   Fotoğrafta olmayan nesne ekleme.
4. Doğrula (docs/ODA_MODELLEME.md bölüm 5) ve dört standart açıdan ekran görüntüsü al; fotoğraflarla yan yana
   karşılaştır, farkları düzelt (en çok 3 tur).
5. Sonunda: yapılanlar, tahmini ölçüler ve fotoğrafla doğrulanamayan noktaların listesi.

Yapma: motoru (room.js kökü) ya da Ana odayı değiştirme; yeni kütüphane ekleme; rooms/<slug>/ dışına dosya yazma
(yalnız rooms/index.json'daki ad güncellenebilir).
```

## 5. Doğrulama

Tarayıcıda `http://127.0.0.1:8787/menubar/index.html?room=<slug>&selfcheck=1` açılır; konsolda ve sayfada:

| Kontrol | Nasıl | Beklenen |
|---|---|---|
| Hizalama ve dönüşüm | konsolda `[room.selfCheck] OK`; `__room.selfCheck().offset` | `OK`, kayma `[0, 0]` (ya da anchor bilinçli değiştirildiyse küçük) |
| Mobilya zeminde | `__room.debug.audit()` | Boş liste ya da yalnız duvara gömülü kenar payları |
| Robot erişimi | Panelde "Temizliği başlat" benzetimi / `__room.debug.sim(400)` | Robot mobilyaların içinden geçmez, odada gezer |
| Kare seçimi | Harita penceresi → Bölge | Kareler zeminle örtüşür, mobilya altında kare yok |
| Işık | Ayarlar → Oda ışığı: Gündüz / Akşam üstü / Gece | Pencere ışığı, lambalar ve armatür yüzeyleri birlikte değişir |
| Görsel | Dört açı: Eğik (varsayılan), Üstten, kuzeydoğu, güneybatı | Fotoğraflarla aynı yerleşim, oran ve malzeme |
| Konsol | Hata yok | Hata yok |

Ana odanın referans görüntüleri kişisel olduğu için depoya konmadı.

## 6. Bilinen sınırlar

- LIDAR oda rakamları Tuya'nın bölümlemesinden gelir; robot haritayı yeniden bölümlerse rakam değişebilir. `--list` ile kontrol edip `rooms/index.json`'daki `lidar` değerini güncelleyin.
- Panelde tek seferde bir oda gösterilir; robot başka odadaysa konumu tahmini gösterilir (canlı konum bu robotta buluttan gelmiyor).
