# RoboBar özellik envanteri

Amaç: Ana kontrol paneli (A) ve 3B harita görüntüleyici/düzenleyici (B) içindeki her kullanıcı özelliğini,
RoboBar menü çubuğu arayüzüne (`robo/server/static/menubar/`) taşımak ve sonra doğrulamak için listelemek.
Salt okunur inceleme; proje dosyalarında değişiklik yapılmadı. Satır numaraları incelenen sürümdeki dosyalara göredir.

Kısaltmalar: **A** = `robo/server/static/index.html` + `app.js`; **S** = `robo/server/app.py` (FastAPI, port 8787);
**V** = `viewer3d/index.html` (3B); **SV** = `viewer3d/serve.js` (port 8790); **SZ** = `tools/send_zones.py`;
**RB** = RoboBar (`menubar/menubar.js`, `common.js`, `area.js`, `room.js`, `settings.html/js`, `macapp/RoboBar.swift`).

---

## 0. Kaynak haritası

| Dosya | Rol |
|---|---|
| `robo/server/static/index.html` (127 satır), `app.js` (491), `style.css` (256, yalnızca görsel) | Panel A |
| `robo/server/app.py` (823) | Panel A + RB'nin API'si (tüm `/api/*` rotaları, satır 751-813) |
| `robo/model.py` | DP -> durum modeli, eylem -> DP çevirisi (`resolve_action`) |
| `robo/schema.py` | DP şeması, değer doğrulama (`validate`, satır 126) |
| `robo/zones.py` | 0x38/0x39/0x3a bölge/yasak çerçeve kodlayıcı-çözücü (bayt düzeni) |
| `robo/rooms.py` | `room-map.json` -> oda dikdörtgenleri (`MAX_RECTS=6`, `MIN_SIDE_CELLS=3`) |
| `viewer3d/index.html` (959), `serve.js` (81), `build_floors.js` (194), `floors.js` (üretilmiş, ~772 KB), `zones.json` | Panel B |
| `tools/send_zones.py` (116), `tools/fetch_live_map.py` (SV tarafından çağrılır), `tools/build_room.js` (RB oda haritasını üretir) | Bulut köprüsü ve veri üretimi |
| `menubar/index.html`, `menubar.js` (198), `common.js` (100), `area.js` (137), `room.js` (985), `settings.html` (94), `settings.js` (153), `room-map.json` | RB web arayüzü |
| `macapp/RoboBar.swift` | RB'nin yerel kabuğu (menü çubuğu, popover, ayarlar penceresi, sunucu başlatma) |

Ortak sözleşme: tüm yazma işlemleri `POST` ile JSON gövdesi taşır; hata yanıtları `{"error": "..."}` biçimindedir
(`app.py:815-817`). Yerel ağ (LAN, Tuya 3.3) önce denenir, olmazsa bulut (Tuya Cloud) yedeğine düşülür.

---

## 1. Panel A: Ana kontrol paneli (`http://127.0.0.1:8787/`)

Sekmeler: **Kontrol**, **Harita**, **Veri** (alt çubuk: `index.html:117-121`, geçiş `app.js:309-313`). Klavye kısayolu yok.
Onay penceresi yok. Eşzamanlılık: `run()` içinde `state.busy` kilidi; kilit açıkken gelen tıklamalar sessizce yok sayılır (`app.js:77-90`).

### 1.1 Kontrol sekmesi

**A1. Başlık ve bağlantı rozeti** (cihaz adı + "Kurulum gerekli" / "Bulut üzerinden bağlı" / "Yerel ağda bağlı" / "Bağlanıyor")
- Ne: cihaz adını ve bağlantı yolunu gösterir. Kurulum yoksa kırmızı "Kurulum gerekli".
- Kontrol: yok (salt gösterim).
- Okur: SSE durumu `state.device.name`, `configured`, `connected`, `via` (`app.js:96-107`). Ad yoksa "Robot süpürge".
- Yazar: yok.
- Konum: `index.html:16-20`; `app.js:96-107`.
- Akış kopunca: "Bağlantı koptu, yenileniyor" (`app.js:485-489`).

**A2. Yenile** (`⟳`, aria "Yenile")
- Ne: sunucudan anlık durumu zorla alır.
- Yazar: `POST /api/refresh` (gövde `{}`). Sunucu LAN'da bağlanır ve `status` ister; hata olursa buluta düşer (`app.py:334-350`).
- Konum: `index.html:21`; `app.js:259`; `app.py:756-758`.

**A3. Hero kartı: aktivite, pil halkası, istatistikler**
- Aktivite metni (`#activity`): `ACTIVITY_LABELS` -> Boşta / Temizliyor / Duraklatıldı / İstasyona dönüyor / Şarj oluyor / İstasyonda / Hata (`model.py:165-173`). Durum türetmesi `model.py:140-159`.
- Alt satır (`#heroSub`): hata metni varsa o; yoksa "Canlı bağlantı" (son güncelleme varsa) ya da "Durum bekleniyor" (`app.js:111`).
- Pil: yüzde metni `%N` (yoksa `--`) + halka. Halka çevresi: `strokeDashoffset = 119.4·(1 − pil/100)`. Renk: pil ≤20 kırmızı, ≤50 sarı, diğer yeşil (`app.js:113-119`). DP: `battery` / `electricity_left` / `battery_level` (`model.py:25`).
- İstatistik "dakika": `fmtDuration`: 60 dk ve üzeri "X sa Y dk", altında yalnızca sayı (`app.js:34-38`). DP: `clean_time`/`cleaning_time` (`model.py:27`).
- İstatistik "m²": DP `clean_area`/`cleaning_area` değeri **÷10** (`model.py:96`).
- İstatistik "durum": `status` etiketi, `nice()` ile (alt çizgiler boşluk, her kelime büyük harf) (`app.js:123`).
- Konum: `index.html:27-45`; `app.js:110-123`.

**A4. Ana düğme** (`Başlat` / `Duraklat` / `Devam et`)
- Ne: aktiviteye göre tek düğmenin etiketi ve eylemi değişir (`app.js:19-27`):
  - idle, charging, docked, error -> "Başlat" -> `start`
  - cleaning, returning -> "Duraklat" -> `pause`
  - paused -> "Devam et" -> `resume`
- Yazar: `POST /api/command {"action": "start"|"pause"|"resume"}` (`app.js:256`).
- Sunucu çevirisi (`model.py:224-245`): `start` -> güç DP'si (`switch`/`power`/`power_go`) = true; duraklatılmışsa önce `pause=false`. `pause` -> `pause=true`. `resume` -> `pause=false`.
- Pasif olma: yapılandırılmamışken (`app.js:128`).
- Konum: `index.html:47`; `app.js:125-129`, `256`.

**A5. İstasyona gönder** ("⤓ İstasyona gönder")
- Yazar: `POST /api/command {"action":"dock"}` -> `return_to_dock` DP'si (`switch_charge`/`return_home`/`charge_go`/`recharge`) = true (`model.py:181`, `32`).
- Konum: `index.html:49`; `app.js:257`.

**A6. Cihazı bul** ("🔊 Cihazı bul")
- Yazar: `POST /api/command {"action":"locate"}` -> `seek`/`find_me`/`location` = true (`model.py:182`, `34`).
- Konum: `index.html:50`; `app.js:258`.

**A7. Arıza uyarısı** (`#faultAlert`)
- Ne: `fault` DP'si doluysa kırmızı kutu: "Cihaz hata bildiriyor (kod: N). Süpürgenin sensörlerini ve tekerleklerini kontrol edin."
- DP: `fault`/`error_code`/`fault_code` (`model.py:26`). Hata durumunda aktivite de "Hata" olur (`model.py:142-143`).
- Konum: `index.html:53`; `app.js:132-138`.

**A8. Temizlik ayarları** (`#settingsCard`, başlık "Temizlik ayarları")
- Ne: üç ayar, sırasıyla, yalnızca cihaz şemasında o DP varsa görünür (`app.js:145-177`):
  - "Temizlik modu" (`mode`; aday DP: `mode`/`clean_mode`/`sweep_mode`)
  - "Emiş gücü" (`suction`; `suction`/`fan_speed`/`speed`)
  - "Su seviyesi" (`water`; `cistern`/`water_level`/`mop_level`)
  (aday listeleri `app.js:9-14`, ayar sırası `app.js:17`.)
- Seçenekler: cihaz şemasındaki enum değerleri (`enumRange`, `app.js:49-54`), etiket `nice()`. Seçili olan çip vurgulanır.
- Yazar: `POST /api/command {"action": "mode"|"suction"|"water", "value": <seçenek>}` (`app.js:170-171`, `ACTION_FOR_FIELD` `app.js:15`). Sunucu: `_SETTING_ACTIONS` (`model.py:186-192`) + değer doğrulama (`schema.py:126`, enum eşleşmesi büyük/küçük harf duyarsız).
- Kısıt: yapılandırılmamışken çipler pasif.
- Konum: `index.html:56-59`; `app.js:145-177`.

**A9. Manuel kontrol** (`#padCard`, "Manuel kontrol")
- Görünürlük: `direction_control`/`direction` DP'si şemada varsa (`app.js:179-183`).
- Düğmeler (`index.html:64-70`): ▲ `forward` (İleri), ◀ `turn_left` (Sola dön), ■ `stop` (Dur), ▶ `turn_right` (Sağa dön), ▼ `backward` (Geri).
- Basılı tutma davranışı (`app.js:263-307`):
  - `pointerdown`: hemen `POST /api/move {"direction": d}`, sonra her **300 ms** tekrar (`MOVE_REPEAT_MS`).
  - `pointerup` / `pointercancel` / `lostpointercapture`: zamanlayıcı durur ve `stop` gönderilir.
  - ■ tıklanınca: hemen `stop`.
  - Sekme gizlenirse (`visibilitychange`) ya da pencere odağı kaybolursa (`blur`): `stop` gönderilir.
  - Sağ tık menüsü engellenir.
  - Hata olursa tek toast: "Manuel kontrol başarısız: …".
- Sunucu (`app.py:360-394`): yerel ağda `direction` DP'si ack beklemeden yazılır; buluta düşülürse aynı yön 1 sn içinde tekrarlanmaz ("stop" her zaman gider).
- Yön değeri: `forward` yazımı şemada `foward` olabilir; sunucu uyarlar (`model.py:258-264`).
- Konum: `index.html:61-71`; `app.js:263-307`; `app.py:360-394`.

**A10. Kurulum ipucu** (`#setupHint`): kurulum yoksa "Yerel kontrol için kurulum tamamlanmadı… `py -m robo wizard`" (`index.html:73-75`, `app.js:109`).

### 1.2 Harita sekmesi

**A11. "Anlık haritayı getir"** (`#mapBtn`)
- Ne: buluttaki anlık harita dosyalarını indirir ve listeler. Dosya adları: `layout` (0), `route` (1), `route-incremental` (2), `planning` (3), diğerleri `unknown` (`app.py:39`).
- Okur: `GET /api/map/realtime` -> bulut `realtime_map` (`app.py:660-685`, rota `796-798`). Bulut kimlikleri gerekir (yoksa 400).
- Yazar (sunucu tarafı): her dosyayı `data/maps/realtime-<ad>.bin` olarak yazar. İstemci yalnızca meta bilgiyi gösterir.
- Gösterim: `<ad> (map_type N)`, boyut, sha256 (ilk 16 hex), ilk 24 bayt hex, "İndir" bağlantısı (`/api/map/file/<ad>`). Dosya linki yoksa "Bağlantı yok". Hiç dosya yoksa "Anlık harita dosyası yok…".
- Hata: toast "Harita alınamadı: …" (`app.js:427-452`).
- Not: bu liste **haritayı çizmez**; çizim yalnızca geçmiş kayıt yüklemesinde yapılır (A13).

**A12. Harita görünümü** (`#mapViewer`, yalnızca bir geçmiş kayıt açılınca görünür)
- Stil seçimi (`#mapTheme`): "Standart" (`classic`) / "LIDAR" (`lidar`). Değişince yeniden çizer, sunucuya gitmez.
- Rota onay kutusu (`#mapPathToggle`, varsayılan işaretli): rota çizgisini açar/kapatır.
- Tuval (`#mapCanvas`): piksel başına 3 tuval birimi ölçekli (`app.js:341`).
- Piksel renk kuralı (`app.js:328-335`): 224 dış/arka plan, 241 duvar, 231 zemin (oda atanmamış), `(id<<3)|7` oda zemini (oda renk paleti). Diğerleri zemin rengi.
- Tema değerleri (`app.js:317-326`):
  - Standart: arka plan `#202733`, zemin `#697386`, duvar `#f4f7fb`, rota `#ffcf40`, şarj `#42e896`.
  - LIDAR: arka plan `#05090d`, zemin `#123a42`, duvar `#55f6ff` (noktalı çizim), rota `#ff4fd8`, şarj `#9dff70`, 10 hücrede bir ızgara çizgisi.
- Rota: `path_grid` noktalarından poligon çizgisi (1.4 birim). Şarj: yeşil daire + artı işareti (`map.pile`).
- Meta satırı (`#mapMeta`): `W×H hücre · oda adları · N rota noktası · S bayt`.
- Konum: `index.html:86-98`; `app.js:315-402`, `424-425`.

**A13. Geçmiş kayıtlar** ("Kayıtları getir", `#historyList`)
- Okur: `GET /api/map/history` -> bulut `map_file_list` (`app.py:687-698`). Her satır: yerel tarih/saat (tr-TR) + "#<id> Harita" düğmesi. Kayıt yoksa "Kayıt yok."
- Düğme -> `GET /api/map/history/{id}/decoded` (`app.py:700-730`): bulut `map_download` ile `app_map` URL'sini alır, indirir, `data/maps/history-<id>-app-map.bin` olarak yazar, `robo/mapdata.py` ile v2 olarak çözer, JSON döndürür.
- Hata kodları: 404 (app_map yok), 422 (biçim çözülemedi), 502 (indirme/ağ hatası; imzalı URL'yi sızdırmaz).
- İstemci: düğmede "Yükleniyor…", başarıda haritayı çizer ve `mapViewer`'ı açar; hata toast'ı "Harita çözülemedi: …".
- Konum: `index.html:100-104`; `app.js:404-422`, `454-478`; `app.py:687-730`, `800-806`.

### 1.3 Veri sekmesi

**A14. Veri noktaları (DP)** (`#dpList`, "Veri noktaları (DP)")
- Ne: cihazın bildirdiği tüm DP'ler, kodlarıyla. Sıralama: önce kod uzunluğu, sonra alfabe (`app.js:188`).
- Her satır: kod, meta satırı `<tip> · <ad>` (şema `functions` + `status`'tan) ya da "şemada yok".
- Yazılabilirlik: kod şemanın `functions` listesindeyse düzenlenebilir, değilse salt okunur (JSON metni ya da düz değer) (`app.js:196-206`).
- Düzenleyiciler (`app.js:212-250`):
  - Boolean -> onay kutusu; değişince gönderir.
  - Enum -> açılır liste (şema aralığı); değişince gönderir.
  - Diğer -> metin kutusu (tip Integer ise sayı) + **"Gönder"** düğmesi. `true`/`false` metni boolean'a, sayı alanı `Number`'a çevrilir.
- Yazar: `POST /api/dps {"code": "<kod>", "value": <değer>}` (`app.js:214`). Sunucu: `set_dp` -> `schema.validate` (`app.py:396-402`, `schema.py:126`); geçersiz değer 400.
- Doğrulama kuralları (`schema.py:126-`): boolean (true/false/1/0/on/off kabul), Integer min-max aralığı, Enum listesi, Bitmap sayı.
- Onay yok. Panel A üzerinden `reset_map`, sayaç sıfırlama ve ses/rahatsız etme gibi DP'ler **onaysız** yazılabilir (şemada yazılabilirse).
- Boş durum: "Henüz veri yok." (`app.js:189-191`).
- Konum: `index.html:108-114`; `app.js:185-250`.

### 1.4 Canlı akış ve genel davranış (A)

**A15. Canlı durum akışı (SSE)**
- Okur: `GET /api/events` (`text/event-stream`), her yayında tam `state` JSON'u; abone olunca ilk durum hemen gönderilir (`app.py:299-310`, `788-794`). Kuyruk 64.
- Durum alanları (`app.py:258-286`): `device`, `configured`, `lan_ready`, `cloud_ready`, `connected`, `via`, `error`, `last_update`, `activity`, `activity_label`, `battery`, `fault`, `status`, `mode`, `suction`, `water_level`, `clean_time_min`, `clean_area_m2`, `charging`, `paused`, `volume`, `dps`, `schema`.
- Konum: `app.js:481-491`.

**A16. Genel geri bildirim**
- Toast: 3,2 sn; hata kırmızı (`app.js:56-64`). Düğme meşgul durumu: `is-busy` sınıfı (`app.js:80`).
- Tüm eylem hata metinleri: `<etiket> başarısız: <mesaj>` (`app.js:85`).

**A17. Panel A'da UI'si OLMAYAN ama API'de bulunan özellikler** (RB ya da V'de kullanılabilir)
- Durdur (`stop`): API var (`model.py:180`), Panel A'da düğme yok.
- Ses seviyesi (`volume`), rahatsız etme (`switch_disturb`), sarf sayaçları (`edge_brush`/`roll_brush`/`filter`), harita isteği (`request`), harita sıfırlama (`reset_map`): yalnızca Veri sekmesindeki ham DP düzenleyicisi üzerinden ulaşılabilir.
- Canlı konum: `GET /api/live/pose` (`app.py:784-786`) — Panel A kullanmaz; yalnızca RB kullanır.
- Bölge/oda temizliği: `/api/clean/rooms`, `/api/clean/room`, `/api/clean/zones` (`app.py:772-782`) — Panel A kullanmaz; yalnızca RB kullanır.
- Sunucu tarafı isteğe bağlı `get_path` yazımı: `config server.live_request` açıksa, robot temizlerken en çok 30 sn'de bir `request=get_path` yazılır (`app.py:615-628`, döngü `605-613`).

---

## 2. Panel B: 3B harita görüntüleyici/düzenleyici (`http://127.0.0.1:8790/`)

Çalıştırma: `node viewer3d/serve.js` (port `VIEWER_PORT`, varsayılan 8790; yalnızca `127.0.0.1`). Python: `.venv` varsa o; yoksa `PYTHON` ortam değişkeni; Windows'ta `py`, diğerlerinde `python3` (`serve.js:8-11`).
Dış bağımlılıklar: three.js 0.170 (jsDelivr CDN, `index.html:142`) ve Geist yazı tipi (Google Fonts, `index.html:14`). CDN erişimi olmazsa sahne açılmaz.
Yerel sunucu olmadan sayfa açılabilir ama **kaydetme, robota gönderme ve canlı takip çalışmaz** (`index.html:846`, `949`).

### 2.1 Üst bilgi (HUD) ve canlı takip

**B1. Başlık ve sayılar** (`#title`, `#sub`, `#nums`, `#note`) — sol üst kart
- Başlık: "Güncel harita" / "Üst Kat (eski kayıt)" / "Alt Kat (eski kayıt)" / "İki kat üst üste (eski kayıt)" (`index.html:425`).
- Sayılar: oda sayısı; "ölçülen zemin m²" (ızgara hücrelerinin toplamı); "temizlik" sayısı (`index.html:426-431`). "İki kat" modunda toplamlar iki kat için birlikte.
- Not satırı (`index.html:433-439`):
  - Güncel: kayıt kimliği ve tarih; "Seçimler robotla aynı koordinatta gönderilir."
  - Eski kat: son rota nokta sayısı ve tarih; son temizlik m² ve toplam çalışma saat (`stats.last.CleanArea`, `stats.time`).
  - Güncel katta son temizlik m² değeri `?` (`build_floors.js:189`).
- Veri: `floors.js` içindeki `stats`, `rooms`, `pathTime`, `record`.

**B2. Yeni harita takibi** (`#liveTxt`, "Şimdi kontrol et" `#liveChk`)
- Ne: sunucu, bulutta yeni temizlik kaydı olup olmadığına bakar; yeni harita kurulursa sayfa kendini yeniler (sürükleme ya da düzenleme meşgulse yenilemez).
- Okur: `GET api/live` her 60 sn (`index.html:955`).
- "Şimdi kontrol et": `POST api/live` ile hemen kontrol; 3 sn aralıkla kontrol bitene kadar yoklar (`index.html:951-954`).
- Sunucu (`serve.js:21-43`): `tools/fetch_live_map.py` çalıştırır (180 sn zaman aşımı), `live-meta.json`'daki `mapRecord/pathRecord` anahtarı önceki sürümle farklıysa `build_floors.js` çalıştırır (120 sn), `data/maps/live-built.txt` damgasını yazar. Kontrol aralığı `MAP_CHECK_MIN` (varsayılan 10 dk), ilk kontrol açılışta.
- Yazar: `viewer3d/floors.js` (build_floors.js üzerinden), `data/maps/live-built.txt`, `live-map.bin`, `live-path.bin`, `live-meta.json`, `history-*`, `realtime-*` (fetch_live_map.py).
- Durum metinleri (`index.html:941-949`): "aranıyor…", "Son kontrol HH:MM: <hata>", "Yeni harita her N dakikada bir aranır · son kontrol HH:MM", "Yeni harita geldi; 3B model yeniden yükleniyor…".
- Not: `build_room.js` bu akışta çalışmaz (bkz. §5 bulgu 8).

### 2.2 Kat seçimi ve kamera

**B3. Kat seçimi** (`#f-live` "Güncel", `#f-ust` "Üst kat", `#f-alt` "Alt kat", `#f-both` "İki kat")
- Ne (`index.html:125-128`, `402-412`):
  - Güncel: robotun şu anki haritası (`live`, `floors.js` ilk kat).
  - Üst kat / Alt kat: eski kayıtlar (`saved-1537243150-files`, `saved-1423379041-files`, `build_floors.js:6-7`).
  - İki kat: üst kat yukarı kaydırılır (`STACK_GAP=7`, `index.html:408`); yalnızca eski katlar gösterilir; düzenleme kapanır ve "Gez" moduna geçilir (`index.html:410`).
- Her kat değişiminde kamera "Eğik" konuma döner (`index.html:411`).
- Konum: `index.html:125-128`; `index.html:399-412`.

**B4. Kamera** ("Eğik" `#v-iso`, "Üstten" `#v-top`)
- Eğik: çapraz üstten bakış; "İki kat"ta farklı açı (`index.html:442-453`). Üstten: tepeden bakış.
- Mesafe görüş alanına göre hesaplanır (`index.html:443-447`).
- Denetim sınırları (`index.html:169`): en yakın 3, en uzak 80; dikey açı en fazla 0,49π; sönümleme açık.
- Fare (gez modu, `index.html:647`): sol döndür, orta yakınlaştır, sağ kaydır. Düzenleme modlarında sol tuş seçim için boşaltılır, sağ döndürür.
- Dokunma: tek parmak döndür, iki parmak yakınlaştır/kaydır (düzenlemede iki parmak yakınlaştır/döndür) (`index.html:648`).
- Otomatik dönüş (`autoSpin`, `index.html:919-924`): 0,06 rad/sn. Kapalı olduğu durumlar: kullanıcı sürüklediğinde, düzenleme modunda, `prefers-reduced-motion` açıksa.
- Klavye kısayolu yok.

### 2.3 Görünüm denetimleri (alt çubuk)

**B5. Duvar yüksekliği** (`#wall`, "Duvar", aralık 0,10–2,60 m, adım 0,05, varsayılan 0,8 m)
- Ne: tüm duvar bloklarının yüksekliğini ölçekler (`index.html:419`). Yalnızca görsel; veri göndermez.
- Konum: `index.html:137`, `419`, `902`.

**B6. Rota göster** (`#t-path`, varsayılan açık): rota çizgisini gösterir/gizler (`index.html:134`, `417`).

**B7. Kapsama ısı haritası** (`#t-heat`, varsayılan kapalı): `path_map` kapsama değerlerini zemin üstüne bindirir. Değer >60 kırmızı (`#d7301f`), diğer turuncu (`#fdae61`); yoğunluğa göre karıştırılır (`index.html:212`, `903`).
- Sınır: "Güncel" katta kapsama verisi yok (`build_floors.js:185`, sıfır dizi). Kapsama yalnızca eski katlarda anlamlıdır.

**B8. Odalar** (`#t-lbl`, varsayılan açık): oda adı (`Room1` -> "Oda 1") ve m² etiketi (`index.html:136`, `379-390`, `418`). Etiket konumu odanın içindeki merkezdir.

**B9. Rota oynatma** (`#play` ▶/❚❚, `#scrub` kaydırıcı 0–1000)
- Oynatma süresi: `clamp(rota_noktası_sayısı / 80, 20, 90)` sn; hız buna göre belirlenir (`index.html:923`). Bitince durur; sona gelmişse baştan başlar (`index.html:908`).
- Kaydırıcı: elle konum seçer ve oynatmayı durdurur (`index.html:904`). Konum `setProgress` ile çizgi aralığını ve robot konumunu/yönünü günceller (`index.html:454-464`).
- Yalnızca etkin katta en az 10 rota noktası varsa aktif (`index.html:440`).
- Veri: `floors.js` `path` dizisi ve `pose`.
- Yoksa: "Bu katın arşivinde rota kaydı yok." (`index.html:439`).

### 2.4 Düzenleme paneli ("Bölge temizliği ve yasak alan", `#ed`)

Varsayılan açık; 760 px altında kapalı (`index.html:71`, `896`). Kart "Düzenleme modu" düğmeleriyle başlar.

**B10. Düzenleme modları** (`#m-gez` "Gez", `#m-blok` "Blok seç", `#m-yasak` "Yasak alan", `#m-engel` "Engeller")
- Gez: yalnızca döndür/yakınlaştır; seçim yok.
- Her modun ipucu metni `index.html:637-642`'de. Düzenleme modları sağ tuşla döndürür (`index.html:647`).
- "İki kat" ve kat seçilmemişken düzenleme düğmeleri pasiftir (`index.html:658`).

**B11. Blok boyu** (`#bsize`: 25 cm / **50 cm** (varsayılan) / 1 m)
- Ne: ızgarayı B×B karelere böler. Her kare, **yalnızca tek bir odaya ait** zemin hücrelerini içerir; kare iki odaya taşıyorsa iki blok olur (`index.html:489-510`). Blok, zemini birebir izler.
- Değişince o katın blok seçimi sıfırlanır; yasak alanlar ve engeller korunur. Onay yok. Mesaj: "Blok boyu değişti; blok seçimi sıfırlandı…" (`index.html:804-809`).
- Kaydedilir (`saveEd`).

**B12. Blok seçme** (modu "Blok seç")
- Tıkla veya basılı tutup sür. Boş bloktan başlarsan seçer; seçili bloktan başlarsan siler (`index.html:739-743`).
- Sürükleme ara noktaları örnekler (hızlı sürüklemede kaçan bloklar yakalanır) (`index.html:762-769`).
- Bir yasak alanın içindeki bloklar seçilmez (`index.html:723`).
- Üzerine gelinen blok camgöbeği vurgulanır; blok sınırları kaplamada çizilir (`index.html:512-541`). Seçili bloklar 3B dolgu olarak gösterilir (`index.html:543-556`).

**B13. Odayı seç** (`#roomSel` açılır liste + "Odayı seç", `#roomAdd`)
- Seçili odanın tüm bloklarını ekler; yasak alan içindekiler hariç (`index.html:811-816`).
- Liste: katta bloğu olan odalar (`floors.js` `rooms`); oda 0 ise "Odasız alan (gri)" (`index.html:670-672`).
- Oda adları `Room<N>` -> "Oda N" (`index.html:152`).

**B14. Seçim özeti** (`#sum`): "N blok · X m² zemin · K bölge · M yasak · E engel" (`index.html:667`). Bölge sayısı, seçimin dikdörtgenlere dönüşmüş sayısıdır (B19).

**B15. Yasak alan** (modu "Yasak alan")
- Çizim: zemine basılı tutup sürükle (dikdörtgen). Minimum **0,20 m** her kenar; daha küçükse atılır (`index.html:786`).
- Otomatik ad "Yasak N" (kullanılmayan en küçük N); listede düzenlenebilir ad (`maxLength 24`, robot için UTF-8 19 bayta kırpılır: `index.html:475`, `675`, `676`).
- Liste satırı: ad, "W×H m" boyutu, "Sil" (`index.html:673-681`).
- Yeni yasak alan, içindeki seçili blokları kaldırır (`index.html:790`).
- 3B: kırmızı yarı saydam kutu (`index.html:557-575`).
- Veri: `zones` listesi; kaydedilince `forbidden` dizisi (mm). Robota gönderimde ad `encode_forbidden` içinde 19 bayta kırpılır (`robo/zones.py:63-66`).

**B16. Engeller** (modu "Engeller")
- Otomatik tespit, sayfa açılışında 3B tarafında çalışır (`index.html:234-276`; `build_floors.js` içinde değil):
  - "engel" (mobilya/ayak): 8 bağlantılı, 3–3000 hücrelik dolu küme; çevresindeki bilinen (boş + bilinmeyen) hücrelerin en az %85'i boş zemin. Varsayılan yükseklik **0,45 m** (`index.html:267`).
  - "Girilmeyen alan" (`boşluk`): zeminle çevrili, robotun giremediği, 12–1600 hücrelik kapalı boşluk; çevresinde boş ≥ dolu. Varsayılan **0,60 m**.
- Tıklayınca seçilir; panelde boyut ve alan bilgisi: "Engel N · a × b m · c m²" (`index.html:687`).
- Ad: en çok 24 karakter; yer tutucu "Engel N (ör. masa)" (`index.html:689`).
- Yükseklik kaydırıcısı: 0,05–2,00 m, adım 0,05 (`index.html:105`). "Varsayılan yükseklik" düğmesi kaldırır (`index.html:823`).
- Yalnızca 3B kütleyi ölçekler ve `zones.json`'a yazılır. **Robota gönderilmez** (`send_zones.py` yalnızca `forbidden` ve `zoneClean` okur).

**B17. Seçimi temizle** (`#clear`): bloklarını boşaltır (geri alınabilir). `index.html:831`.

**B18. Geri al** (`#undo` ve Ctrl/Cmd+Z)
- Ne: seçim, yasak alanlar ve engel durumunu geri alır (blok boyu ve kat geri alınmaz). Son 60 adım (`index.html:597`, `824-829`).
- Kısayol: Ctrl+Z / Cmd+Z; odak bir girdi/seçim/metin alanındaysa devreye girmez (`index.html:830`). **Viewer'daki tek klavye kısayolu.**

**B19. Bölgeleri hesapla** (dahili; `selRects`, `index.html:602-625`)
- Seçili blokları dikdörtgenlere birleştirir (açgözlü), her dikdörtgeni içindeki gerçek zemin hücrelerinin sınırına daraltır. Sonuç mm cinsinden.
- Bu dikdörtgenler "Bölge temizliği"nde robota gider. Sayı ≤6 olmalı (B25).

**B20. Komutu kopyala** (`#copy`)
- Seçili katın JSON'unu (`commandJson`, `index.html:626-635`) gösterir (salt okunur metin alanı `#out`) ve panoya kopyalar; pano yoksa metni seçer.
- JSON alanları: `floor`, `mapId`, `units: "mm"`, `frame`, `forbidden[]` (x1,y1,x2,y2,name mm), `zoneClean {suction, passes, blockSize, zones[] mm}`, `obstacles[]` (n, kind, name, heightM, sizeM, center mm), `savedAt`.

**B21. Kaydet** (`#save`, birincil)
- Yazar: `POST api/zones` (`index.html:839-847`) -> `serve.js` `POST /api/zones` gövdesi (üç katın tamamı, `{"floors":[...]}`) **`viewer3d/zones.json` dosyasının üzerine yazılır** (`serve.js:47-58`). Gövde en çok 512 KB; geçersiz JSON 400.
- Başarı: "Kaydedildi: viewer3d/zones.json (saat)". Hata: "Dosyaya yazılamadı (yerel sunucu yok); seçim yine de bu tarayıcıda saklı."
- Tarayıcı yerel saklama: `localStorage` anahtarı `robomap3d:v2:<kat>` (`index.html:467`, `477-483`): `{B, sel, zones, obs, suction, passes}`.

### 2.5 Robota gönderme (yalnızca "Güncel" katta etkin)

Düğmeler `#robotActs` içinde. "Güncel" dışında pasif; ipucu: "Robota yalnız Güncel harita üzerinden gönderilir" (`index.html:660`).

**B22. Robottan oku** (`#r-read`)
- Yazar: yok (kaydetmez). `POST api/robot/query` -> `send_zones.py query`.
- Sonuç: yerel yasak alan listesi, robottakilerle değiştirilir (noktalardan sınır kutusu; adlar robottan). Mesaj: "Robotta N yasak alan var; maket robottakiyle eşitlendi." (`index.html:867-876`).
- Onay yok.

**B23. Yasak alanları gönder** (`#r-ban`)
- Yerel kontrol: >6 yasak alan ise "En fazla 6 yasak alan gönderilebilir." (`index.html:879`).
- Akış: önce `saveAll` (tüm katlar kaydedilir), sonra `POST api/robot/forbidden` -> `send_zones.py forbidden`. Robotun listesini **tamamen değiştirir**.
- Mesaj: "Gönderildi; robot N yasak alanı kaydettiğini bildirdi." Onay yok.

**B24. Bölgeyi temizlet** (`#r-clean`, birincil)
- Ön koşul: en az bir seçili blok (`index.html:885`).
- Sınır: en fazla **6** dikdörtgen (`index.html:886`, `MAX_AREAS=6`, `index.html:850`).
- **İki adımlı onay**: ilk tıklama 6 sn boyunca "Robot hareket edecek: onayla" yazar; ikinci tıklama 6 sn içinde gönderir (`index.html:887-892`).
- Akış: `saveAll` -> `POST api/robot/clean` -> `send_zones.py clean`. Sonuç: "Gönderildi (N bölge, <yöntem>). Robot durumu: <durum>, mod: <mod>."
- Bu yol sunucunun `/api/clean/zones` doğrulamasını **kullanmaz** (bkz. §5 bulgu 6).

**B25. Eşzamanlılık** (`busy`, `index.html:851-866`): robot işlemleri birer birer çalışır; sırada iken düğmeler pasif. Mesaj: "… (bulut üzerinden, birkaç saniye sürer)".

### 2.6 Sunucu rotaları (SV, `viewer3d/serve.js`)

| Yöntem ve yol | Ne yapar | Yazar / okur | Konum |
|---|---|---|---|
| `GET /…` (herhangi bir dosya) | `viewer3d/` altındaki dosyaları verir; varsayılan `index.html`; dizin için `index.html`; `Cache-Control: no-store`; `..` ile kaçışı engeller (403). | okur: viewer3d dosyaları | `serve.js:74-80` |
| `POST /api/zones` | Gövdeyi JSON olarak doğrular (512 KB üst sınır), **ham gövdeyi `viewer3d/zones.json` dosyasına yazar** (şema denetimi yok). Yanıt `{ok, file}`. | yazar: `zones.json` | `serve.js:47-58` |
| `GET /api/live` | `{version (floors.js mtime), record, checkedAt, checking, error, built, everyMin}` döndürür. | okur: `live-meta.json`, `floors.js` | `serve.js:59-63` |
| `POST /api/live` | `checkMap()` başlatır (beklemez; aşağıya bkz.) ve o anki durumu döndürür. | yazar: bkz. checkMap | `serve.js:59-63` |
| `POST /api/robot/query` | `send_zones.py query` çalıştırır (90 sn zaman aşımı); stdout (tek satır JSON) döner. | okur: bulut | `serve.js:64-73` |
| `POST /api/robot/forbidden` | `send_zones.py forbidden` (kaydedilmiş `zones.json` kullanılır). | bulut | aynı |
| `POST /api/robot/clean` | `send_zones.py clean` (aynı). | bulut | aynı |

- `checkMap` (`serve.js:21-41`): `fetch_live_map.py` (180 sn) -> anahtar değişirse `build_floors.js` (120 sn) -> `live-built.txt`. Açılışta ve her `MAP_CHECK_MIN` dakikada (varsayılan 10) bir. Hata `live.error` olarak saklanır.
- Robot rotaları, yanıtı her zaman HTTP 200 olarak döner; hata bilgisi `send_zones.py`'nin stdout JSON'undadır (`serve.js:68-70`).
- Sunucu 127.0.0.1'e bağlıdır; kimlik doğrulama yok.

### 2.7 `floors.js` ve `build_floors.js` (veri üretimi)

- `build_floors.js` (`viewer3d/build_floors.js`): `data/maps/saved-1537243150-files` (Üst Kat), `saved-1423379041-files` (Alt Kat) dosyalarından Grid.map (LZ4), segMapFram (oda kimlikleri), path_map (kapsama), PathAndPos (rota), AreaSetting (oda adları/konumları), CleanInfo.json (istatistikler), Charger (şarj) çıkarır (`build_floors.js:26-104`).
- Güncel kat: `live-map.bin` (v2 harita), `live-path.bin`, `live-meta.json` (`build_floors.js:132-191`). Ham birim 5 mm; piksel 5 cm (`res=0.05`).
- Çıktı: `window.FLOORS = [...]`, `viewer3d/floors.js` (`build_floors.js:193`). Kat kimlikleri: `live`, `ust`, `alt`.
- `zones.json` ayrıdır; `floors.js` yeniden üretilince bölgeler silinmez.

### 2.8 `zones.json` şeması (yazan: V / SV; okuyan: SZ)

```
{ "floors": [
  { "floor": "Güncel harita", "mapId": "live", "units": "mm",
    "frame": "robotun güncel harita koordinatı",
    "forbidden":  [ {"x1","y1","x2","y2" (mm), "name"} ],
    "zoneClean":  { "suction": "gentle|normal|strong", "passes": 1|2|3,
                    "blockSize": 0.25|0.5|1, "zones": [ {"x1","y1","x2","y2" (mm)} ] },
    "obstacles":  [ {"n","kind":"engel|boşluk","name","heightM","sizeM":[w,h],"center":[x,y] (mm)} ],
    "savedAt": "…" },
  { "floor": "Üst Kat", "mapId": "1537243150", "frame": "eski kayıt (robota gönderilmez)", … },
  { "floor": "Alt Kat", "mapId": "1423379041", … }
]}
```
- SZ yalnızca `mapId == "live"` olan katı okur (`send_zones.py:62-66`). Diğer katlar ve `obstacles`, `blockSize`, `savedAt` yok sayılır.

---

## 3. Araç: `tools/send_zones.py` (SZ)

Kullanım: `py tools/send_zones.py query | forbidden [json] | clean [json]` (varsayılan dosya `viewer3d/zones.json`). Çıktı tek satır JSON; istisna durumunda `{ok:false,error}` ve çıkış kodu 1 (`send_zones.py:112-116`).
Taşıma: yalnızca bulut (`TuyaCloudClient`); DP `command_trans` (base64 çerçeve), `suction`, `mode`. Yerel LAN kullanılmaz.

| İşlem | Adımlar (sıra) | Güvenlik kontrolleri | Çıktı | Konum |
|---|---|---|---|---|
| `query` | 0x39 istek çerçevesi gönderilir; `command_trans` durumunda cmd=0x39 görülene kadar en çok 10 kez, her 1,5 sn yoklanır; `decode_areas` ile okunur. | Yanıt yoksa "Robot yasak alan listesini bildirmedi". | `{ok, action, version, areas[{mode, points (m), name}]}` | `send_zones.py:55-60`, `72-73` |
| `forbidden` | Kaydedilmiş `forbidden` -> 0x38 çerçevesi (mod 0 = tümü, adlar); yanıt beklenmez; 2 sn beklenir; `query` ile geri okunur. | En çok **6** alan (`MAX_AREAS`, `send_zones.py:31`, `78-79`). Geri okunan sayı ile eşleşme `ok` belirler. Boyut kontrolü **yok**. Robotun listesi **yerine** geçer. | `{ok, action, sent, areas}` | `send_zones.py:76-83` |
| `clean` | 1) `suction` DP'si (yalnızca gentle/normal/strong ise; yoksa normal). 2) 0x3a çerçevesi: `[1][passes][n]` + her bölge `Bolge i` adıyla. 3) 5 sn bekle. 4) Taze durum oku. 5) Durum `charge_done`/`standby`/`charging`/`sleep` ise `mode=zone` gönder, 5 sn bekle, tekrar oku. | En çok **6** bölge (`send_zones.py:89-90`); boş ise "Seçili blok yok". **Passes (1–3) ve bölge boyutu (≥30 cm) denetlenmez.** Başladığı **doğrulanmaz** (`ok:true` durum okunamasa da döner). | `{ok, action, zones, suction, started_with, status, mode}` | `send_zones.py:84-105` |

Çerçeve kodlayıcı (`robo/zones.py`):
- Çerçeve: `AA 00 uzunluk komut veri toplam` (`frame`, `zones.py:36-40`); 255 bayttan büyükse hata.
- Koordinat: metre × 200 (5 mm birim), işaretli 16 bit, büyük uç (`_coord`, `zones.py:56-60`). Aralık ±163,8 m.
- Ad: en çok 19 bayt, UTF-8 karakter bölünmeden (`_name`, `zones.py:63-66`).
- Yasak (0x38, `encode_forbidden`, `zones.py:79-86`): `[1][alan sayısı]`, her alan `[mod][köşe sayısı][x y…][ad]`.
- Bölge (0x3a, `encode_zone_clean`, `zones.py:89-96`): `[1][temizlik sayısı][bölge sayısı]`, her bölge `[köşe sayısı][x y…][ad "Bolge i"]`. Kullanıcı adları kullanılmaz.
- Okuma (0x39, `decode_areas`, `zones.py:107-120`).

Sunucu yolu (`app.py:492-567`), aynı çerçeveyi kullanır ama daha sıkı denetler: bölge sayısı 1–6 (`app.py:500-501`); `passes` 1–3 (`:502-503`); `suction` üç değerden biri (`:504-506`); koordinatlar sonlu (`:511-512`); harita sınırına kırpılır ve **en az 300 mm** (`:514-517`); aynı anda tek iş (409, `:523-524`); komuttan sonra `zone_settle=5` sn (`:90`, `554`); `mode=zone` yalnızca durum okunabilirse gönderilir (`:556-563`); okunamazsa `confirmed:false` ve uyarı.

---

## 4. RoboBar (menü çubuğu) — mevcut özellikler

Popover (`menubar/index.html`): başlık, 3B oda sahnesi, hızlı panel, alt çubuk (Ayarlar, Tam panel).
Ayarlar penceresi (`settings.html`): 8 bölüm.
Kabuk (`macapp/RoboBar.swift`): menü çubuğu simgesi, popover (WKWebView `/menubar/`), ayarlar penceresi, sağ tık menüsü.

### 4.1 Popover

**R1. Başlık** (`index.html:12-19`, `menubar.js:14-39`)
- Logo 🤖; cihaz adı alanı `#name` **hiç güncellenmez** (`menubar.js`'te `#name` kullanılmıyor), yani sabit "Robot süpürge" görünür.
- Alt satır: "Süre N dk · Alan N m²" (`clean_time_min`, `clean_area_m2`, `menubar.js:31`).
- Bağlantı rozeti: "Çevrimdışı" / "Bulut" / "LAN" (`menubar.js:27-30`).
- Aktivite hapı: renkli (Temizliyor yeşil, Duraklatıldı sarı, İstasyona dönüyor mavi, Şarj/İstasyonda mor, Hata kırmızı, Beklemede gri) (`menubar.js:4-8`, `21`).
- Pil çubuğu + "%N": <20 kırmızı, <40 sarı, diğer yeşil (`menubar.js:22-26`).

**R2. Hata şeridi** (`#errBanner`): `state.error` varsa "⚠ …" (`menubar.js:32-35`).

**R3. Çevrimdışı durumu**: "Sunucu yok" hapı, "Çevrimdışı" rozeti (`menubar.js:41-48`).
- Canlı akış: SSE `/api/events`, kopunca 3 sn sonra yeniden bağlanır; ayrıca 5 sn yoklama `/api/state` (`common.js:77-100`). Popover açılınca yenilenir (`robobar-show`).

**R4. Hızlı panel** (`#quick`, `menubar.js:54-121`; tanımlar `common.js:43-56`)
- Öğeler ve varsayılan sıra: **Başlat/Devam** (`start`; duraklatılmışsa `resume`; temizlik sürerken pasif), **Duraklat** (`pause`; yalnızca temizlik sürerken), **Durdur (duraklatır)** (`stop`; varsayılan kapalı; `confirm()` onayı), **İstasyona dön** (`dock`), **Bul** (`locate`), **Alan temizliği** (R5), **Emiş gücü** (Sessiz/Normal/Güçlü), **Su seviyesi** (Düşük/Orta/Yüksek), **Temizlik modu** (Akıllı/Bölge/Nokta/Kısmi/Şarja git), **Rahatsız etme** (anahtar, `switch_disturb`), **Ses seviyesi** (kaydırıcı 0–100, adım 5, bırakınca gönderir).
- Varsayılan görünür set: başlat, duraklat, dock, locate, area, suction, water (`common.js:56`). Diğerleri ayarlardan eklenir.
- Seçenek listeleri **sabit kodlu** (`common.js:68-70`), cihaz şemasından okunmaz.
- Yazar: `POST /api/command` (`start`, `pause`, `resume`, `dock`, `locate`, `stop`, `suction`, `water`, `mode`, `volume`); `POST /api/dps` (`switch_disturb`). Her işlemden sonra durum yenilenir.
- Tercihler: `localStorage["robobar.prefs"]` (`common.js:57-66`); eski kurulumda "Alan temizliği" bir kez otomatik eklenir (`common.js:62-63`).

**R5. Alan temizliği** (`area.js`, kart `#area`, daraltılabilir; başlık özeti)
- Kipler (`area.js:14`): **Tüm ev** (`all`), **Oda** (`room`), **Bölge çiz** (`zone`).
- Oda kipi: `GET /api/clean/rooms` ile oda çipleri; her çipte kapsama yüzdesi ipucu, m² ve dikdörtgen sayısı; hata olursa "Tekrar dene" (`area.js:32-38`, `56-59`). Oda adları: 1 "Ana oda", 2 "Yatak bölümü", 0 "Alt alan", diğerleri "Oda N" (`area.js:5-6`).
- Bölge kipi: 3B sahnede sürükleyerek dikdörtgen çizilir; en çok **5** (`room.js:810`, `area.js:64`); en az **30 cm** kenar (`room.js:810`, `908`), koordinatlar 5 cm'ye yuvarlanır (`room.js:908`). Kipten çıkınca çizilmiş bölgeler silinir ve "N çizili bölge silindi" (`area.js:78`).
- Geçiş: **1 ve 2** (`area.js:18`); tüm ev kipinde soluk gösterilir (`area.js:53`) ve o kipte gönderilmez.
- Emiş: Sessiz/Normal/Güçlü; varsayılan mevcut emiş (`area.js:7`, `51`).
- Onay: "Seçili alanı temizle" -> onay paneli (alan, m², geçiş, emiş, "Robot hareket edecek") -> Vazgeç / Başlat (`area.js:70-71`, `121-123`).
- Gönderim:
  - Tüm ev: emiş farklıysa `suction`, sonra `start` (`area.js:88-91`); geçiş ve bölge gönderilmez.
  - Oda: `POST /api/clean/room {room_id, suction, passes}` (`area.js:93`).
  - Bölge: `POST /api/clean/zones {zones (mm), suction, passes}` (`area.js:96-97`).
- Düğme yalnızca seçim varken ve çevrimiçiyken etkin (`area.js:66-69`).

**R6. 3B oda sahnesi** (`room.js`, `room-map.json` üzerinden; `#stage`)
- Kaynak: `room-map.json` (0,1 m ızgara, `cell 0.1`, 140×84, iki oda: 1 "Room1" ve 2 "Room2"). Oda haritası `tools/build_room.js` ile üretilir; statik (bkz. §5 bulgu 8).
- Çizilenler: zemin (parke dokusu), duvarlar (kuzey kenarlar alçak), mobilya ve bibloları (masa, koltuk, yatak, dolap, buzdolabı, halı…), şarj istasyonu, robot (dönen LIDAR kulesi ve fırça).
- Robot durumu (`setActivity`, `room.js:694-714`): temizlik -> oda ızgarasından boustrophedon rota (`buildCleanRoute`, `room.js:658-672`), ara geçişler A* ile (`astar`, `630-656`); dönüş -> istasyona yol; duraklatma/hata -> bekleme; boşta/çevrimdışı -> istasyonda.
- Işık göstergesi rengi etkinliğe göre (`colors`, `room.js:719`; `updateLed`, `768-776`).
- İz: temizlik sırasında kırmızı iz (son 360 nokta, `room.js:681-686`).
- Canlı konum varsa (`setLive`, `room.js:787-806`) robot o konuma yumuşakça gider; kırmızı iz gerçek rotadır.
- Oda vurgusu (`highlightRooms`, `room.js:818-826`): seçilen odanın hücreleri mercan rengiyle (`#ff5a5f`, yarı saydam) boyanır.
- Görünüm: "⟲ Görünümü sıfırla" düğmesi (`index.html:24`, `menubar.js:139`, `room.js:978`). Bölge kipinde kamera üstten bakışa geçer (`room.js:877`).
- Otomatik dönüş: ayarda açıksa, 12 sn etkileşim yoksa ve bölge çizilmiyorsa (`room.js:965`). Ayar: "Boştayken otomatik döndür" (varsayılan açık, `common.js:64`).
- Sayfa gizliyken render durur (`room.js:956`, `971`).
- Geliştirici: `?selfcheck` ile dönüşüm denetimi (`menubar.js:136`, `room.js:915-940`); kullanıcıya görünmez.
- Kullanılan API: yalnızca `GET /api/live/pose` (`menubar.js:177`).

**R7. Canlı konum rozeti** (`#liveBadge`, `menubar.js:154-191`)
- Etkin durumda (temizlik/dönüş) 8 sn, diğerlerinde 15 sn aralıkla `/api/live/pose`.
- Metinler: "● Canlı · N sn önce" / "Canlı konum yok — tahmini" (temizlik/dönüş/duraklatma sürerken uyarı kipi).
- Popover gizliyken ya da sekme gizliyken zamanlayıcı durur; geri gelince yeniden başlar.
- Aktivite değişince hemen yenilenir (`menubar.js:38`).
- Sunucu verisi: `age_s`, `stale` (45 sn'den eski ise canlı sayılmaz) (`app.py:583-603`).

**R8. Alt çubuk** (`index.html:29-30`, `menubar.js:126-127`, `common.js:72-74`)
- "⚙︎ Ayarlar": yerel köprü `openSettings`, yoksa `settings.html` yeni sekme.
- "↗ Tam panel": `openPanel` (köprü) ya da yeni sekmede `/`.

**R9. Sağ tık menüsü** (popover): kapalı (`menubar.js:193`).

### 4.2 Ayarlar penceresi (`settings.html`, `settings.js`)

Sol gezinti (`settings.html:11-21`); her bölüm ayrı kart.

**R10. Hızlı panel düzeni** (`settings.js:25-61`)
- Tüm 11 seçenek için onay kutusu; işaretli olanlar sıralıdır. Sürükle-bırak ile sıralama (`dragstart`/`drop`) ve ↑/↓ okları. "Varsayılana dön" (`settings.js:61`).
- "3B oda: Boştayken otomatik döndür" anahtarı (`settings.js:59-60`).

**R11. Temizlik** (`settings.js:63-74`)
- Üç seçici: **Mod** (5 seçenek), **Emiş gücü** (3), **Su seviyesi** (3); her seçim `command(action, value)`.
- Düğmeler: **Başlat** (`start`), **Duraklat** (`pause`), **Devam** (`resume`), **Durdur (duraklatır)** (`stop`, onay penceresi: "Temizlik duraklatılsın mı?").

**R12. Manuel kontrol** (`settings.js:76-92`, `settings.html:43-50`)
- 3×3 yön tuşu: ▲ ileri, ◀ sola, DUR, ▶ sağa, ▼ geri.
- Basılı tutma: ilk komut hemen, sonra her 300 ms; bırakma / pointerleave / pointercancel / pencere bulanıklığı durdurur (`stop` gönderir); DUR tıklaması hemen durdurur.
- Not: ana panelle farkları — sekme gizleme koruması yok; yalnızca odak kaybı ve pointerleave; sağ tık koruması yok.
- Uyarı metni: "Komutlar gerçek robota gider."

**R13. Ses ve rahatsız etme** (`settings.js:94-98`)
- Ses seviyesi kaydırıcısı (0–100, adım 5); bırakınca `volume` gönderir.
- Rahatsız etme anahtarı (`switch_disturb`).
- "Bul" (`locate`).

**R14. Bakım** (`settings.js:100-113`)
- Üç sayaç: **Yan fırça** (`edge_brush`, en çok 12000), **Ana fırça** (`roll_brush`, 18000), **Filtre** (`filter`, 9000). Kullanılan değer üzerinden yüzde: `100·(1 − kullanılan/en çok)`; "N sa kaldı" = `(en çok − kullanılan)/60`.
- Renk: <%15 kırmızı, <%40 sarı, diğer yeşil.
- "Sıfırla": onay penceresi ("…sayacı sıfırlansın mı?") -> `setDp reset_edge_brush|reset_roll_brush|reset_filter = true`.
- Sınır: en çok değerler kodda sabit; birim dakika varsayılmış.

**R15. Harita** (`settings.js:115-126`, `settings.html:66-73`)
- "Harita" / "Rota" / "İkisi": `setDp("request", "get_map"|"get_path"|"get_both")`.
- "3B görüntüleyiciyi aç": `http://127.0.0.1:8790/` (ipucu: `node viewer3d/serve.js` çalıştırın).
- "Haritayı sıfırla…": iki aşamalı onay: (1) "Haritayı sıfırlamak istiyor musunuz?" (2) yazılı onay, "SIFIRLA" yazılmalı. Sonra `setDp reset_map = true` (robottaki TÜM harita, oda ve yasak bölge silinir).

**R16. Cihaz** (`settings.js:129-141`)
- Salt okunur durum tablosu: Durum, Bağlantı, Yol (Bulut/LAN), Pil, Mod, Hata, Arıza (fault).
- Ham DP tablosu (salt okunur): tüm `dps` çiftleri.
- "↗ Tam paneli aç".

**R17. Uygulama** (`settings.html:82-89`, `settings.js:139-140`)
- Sunucu adresi (`location.origin`), günlük yolu `~/Library/Logs/RoboBar.log`, tercih anahtarı `robobar.prefs`.
- "Pencereyi kapat" (köprü `closeSettings`), "RoboBar'dan çık" (onay: "RoboBar kapatılsın mı?", köprü `quit`).

### 4.3 Yerel kabuk (`macapp/RoboBar.swift`)
- Menü çubuğu simgesi (şablon simge) ve popover (`RoboBar.swift:77-96`, `227`).
- Sağ tık menüsü (`243-248`): **Ayarlar…** (⌘,), **Tam paneli tarayıcıda aç**, **Sunucuyu yeniden başlat**, **Çık** (⌘Q).
- Sunucu başlatma: `python -m robo serve` (`170-173`); sağlık yoklaması en çok 60 deneme (`213-214`); eksik paket varsa "pip install -r requirements.txt" ipucu (`208`).
- Yeniden başlatma: `robo serve` süreçlerini öldürür ve yeniden başlatır (`266-280`).
- Köprü mesajları (`RoboBar.swift:25-29`): `openSettings`, `openPanel`, `close`, `closeSettings`, `quit`.

---

## 5. Eşleştirme tablosu: Web panelleri -> RoboBar

Durum: **var** = eşdeğeri RoboBar'da var; **kısmi** = var ama kapsam/değer/konum farklı; **yok** = RoboBar'da yok.
Konumlar: A = `index.html`/`app.js`; V = `viewer3d/index.html`; SV = `serve.js`; RB = menubar dosyaları.

| # | Özellik | Web panel konumu | RoboBar durumu | Notlar |
|---|---|---|---|---|
| 1 | Cihaz adı | A `index.html:18`, `app.js:98` | **var** | Başlık gerçek cihaz adını gösterir (`menubar.js`). |
| 2 | Bağlantı rozeti | A `app.js:100-107` | **var** | "Kurulum gerekli" rozeti ve ipucu bandı eklendi. |
| 3 | Yenile düğmesi | A `index.html:21`, `app.js:259` | **var** | Başlıkta ⟳ düğmesi, `POST /api/refresh`. |
| 4 | Aktivite etiketi ve renkler | A `app.js:110` | **var** | `menubar.js:4-8`. |
| 5 | Pil yüzdesi | A `app.js:113-119` | **var** | Eşikler A ile aynı (≤20 kırmızı, ≤50 sarı); halka yerine çubuk (işlevsel eşdeğer). |
| 6 | Süre ve alan | A `app.js:121-122` | **var** | RB "Süre X sa Y dk · Alan N m²" (`fmtDuration`, `menubar.js`). |
| 7 | Durum metni (`status`) | A `app.js:123` | **var** | Başlıkta Türkçe durum metni. |
| 8 | Arıza kodu uyarısı | A `app.js:132-138` | **var** | Ana ekranda arıza bandı (kod ile). |
| 9 | Ana düğme (Başlat/Duraklat/Devam) | A `app.js:19-27,256` | **var** | RB Hızlı panel; RB'de Başlat temizlik sürerken pasif, A'da değil. |
| 10 | İstasyona gönder | A `index.html:49` | **var** | RB "İstasyona dön". |
| 11 | Cihazı bul | A `index.html:50` | **var** | RB "Bul" + Ayarlar > Ses. |
| 12 | Temizlik modu seçimi | A `app.js:9-14,145-177` | **var** | Seçenekler cihaz şemasından (`fieldOptions`, `common.js`), Türkçe etiketler; şemada olmayan ayar gizlenir (popover ve Ayarlar). |
| 13 | Emiş gücü seçimi | A `app.js:145-177` | **var** | Aynı: şemadan okunur, yoksa Sessiz/Normal/Güçlü yedeği. |
| 14 | Su seviyesi seçimi | A `app.js:145-177` | **var** | Aynı: şemadan okunur, yoksa Düşük/Orta/Yüksek yedeği. |
| 15 | Manuel kontrol (basılı tut) | A `index.html:61-71`, `app.js:263-307` | **var** | Hızlı öğe "Manuel kontrol" (varsayılan kapalı) + Ayarlar; sekme gizleme/odak kaybında stop, bağlam menüsü engelli. |
| 16 | Manuel "DUR" düğmesi | A `index.html:67` | **var** | RB Ayarlar'da. |
| 17 | Anlık harita indirme (bulut) | A `index.html:84-85`, `app.js:427-452` | **var** | Ayarlar > Harita > "Anlık haritayı getir" (boyut/sha/hex/İndir). |
| 18 | Harita isteme (get_map/get_path/get_both) | A: yalnızca ham DP düzenleyicisi (şemada `request` yazılabilirse) | **var** | RB Ayarlar > Harita (`settings.html:69`). |
| 19 | Geçmiş kayıtlar listesi | A `index.html:101-103`, `app.js:454-478` | **var** | Ayarlar > Harita > "Kayıtları getir". |
| 20 | Geçmiş kaydı çözüp çizme | A `app.js:404-422`, `315-402` | **var** | Kayıt çözülüp 2B tuvalde çizilir (`mapcloud.js`). |
| 21 | 2B harita (Standart/LIDAR, rota, şarj) | A `index.html:88-97`, `app.js:317-402` | **var** | Standart/LIDAR, rota, şarj işareti, meta satırı. |
| 22 | DP listesi (tümü) | A `app.js:185-210` | **var** | Ayarlar > Cihaz: tüm DP listesi. |
| 23 | DP düzenleme (bool/enum/sayı) | A `app.js:212-250` | **var** | bool/enum/sayı/metin + Gönder; yıkıcı kodlarda onay; reset_map için SIFIRLA. |
| 24 | Canlı durum akışı (SSE) | A `app.js:481-491`; `app.py:788-794` | **var** | `common.js:77-100` (SSE + yedek yoklama). |
| 25 | Hata/bağlantı mesajları (toast) | A `app.js:56-64` | **var** | `common.js:18-35`. |
| 26 | Sekmeli gezinme (Kontrol/Harita/Veri) | A `index.html:117-121` | **var** | Popover + Ayarlar + ayrı Harita penceresi (işlevsel eşdeğer). |
| 27 | 3B oda: kat seçimi (Güncel/Üst/Alt/İki kat) | V `index.html:125-128`, `402-412` | **var** | Harita penceresi: Güncel/Üst/Alt/İki kat. |
| 28 | Kamera: Eğik | V `index.html:131`, `442-453` | **var** | Popover'da "Eğik" düğmesi. |
| 29 | Kamera: Üstten | V `index.html:132` | **var** | Popover'da "Üstten" düğmesi. |
| 30 | Görünümü sıfırla | — | **var** | Popover 3B görünümünde "⟲ Görünümü sıfırla" düğmesi (`room.resetView`); V'de yok, RB'ye özgü. |
| 31 | Otomatik döndürme | V `index.html:919-924` | **var** | RB ayarı "Boştayken otomatik döndür" (`settings.html:27`). |
| 32 | Duvar yüksekliği kaydırıcısı | V `index.html:137`, `419` | **var** | Harita penceresinde duvar yüksekliği kaydırıcısı. |
| 33 | Rota çizgisi göster/gizle | V `index.html:134` | **var** | "Rota" onay kutusu. |
| 34 | Rota oynatma (play/scrub) | V `index.html:138-139`, `904-925` | **var** | Harita penceresinde oynat/kaydır. |
| 35 | Kapsama ısı haritası | V `index.html:135`, `212`, `903` | **var** | Harita penceresinde "Kapsama" (güncel katta veri yok notu ile). |
| 36 | Oda etiketleri ve m² | V `index.html:136`, `379-390` | **var** | Sahnede oda etiketleri ve m² ("Odalar" onay kutusu). |
| 37 | İstatistik özeti (oda, m², temizlik sayısı, son temizlik, toplam çalışma) | V `index.html:79-83`, `428-440` | **var** | Popover sahnesinde oda sayısı, ölçülen zemin m², toplam temizlik sayısı, son temizlik m² ve toplam çalışma saati (`showStats`). |
| 38 | Lejant | — | **yok** | V'de lejant de yok (`grep` ile doğrulandı). |
| 39 | Blok seçimi (25/50/100 cm) | V `index.html:96,489-556,727-801` | **var** | Popover "Kare seç" ve Harita penceresi: 25/50/100 cm. |
| 40 | Oda seçimi ("Odayı seç") | V `index.html:100,811-816` | **var** | "Odayı seç" gerçek hücrelerden oda bloklarını seçer. |
| 41 | Dikdörtgen bölge temizliği | V `index.html:883-895` (blok->dikdörtgen); API `app.py:492-567` | **var** | Popover "Kare seç" (25/50/100 cm blok, en çok 6 dikdörtgen, <30 cm bölgeler sunucu kapsamında genişletilir) ve Harita penceresi; `/api/clean/zones`. |
| 42 | Bölge sayısı sınırı | V `index.html:850`; SZ `send_zones.py:31`; `app.py:52` | **var** | Her yerde 6. |
| 43 | Geçiş sayısı (1/2/3) | V `index.html:98`; `app.py:502` | **var** | 1/2/3 geçiş. |
| 44 | Emiş gücü (bölge temizliği için) | V `index.html:97` | **var** | RB `area.js:19`. |
| 45 | Geri al (Ctrl/Cmd+Z, 60 adım) | V `index.html:110`, `824-830` | **var** | Harita penceresinde Ctrl/Cmd+Z; popover'da blok seçimi için Ctrl/Cmd+Z ve "Geri al" (60 adım). Uygulama menüsü Düzen > Geri Al da çalışır. |
| 46 | Seçimi temizle | V `index.html:111`, `831` | **var** | "Temizle" düğmesi. |
| 47 | Komutu kopyala (JSON) | V `index.html:112`, `832-838` | **var** | Harita penceresinde. |
| 48 | Kaydet (zones.json) | V `index.html:113`, `839-847`; SV `47-58` | **var** | Harita penceresi `POST /api/mapedit/zones` (doğrulamalı). |
| 49 | Yasak alan çizme | V `index.html:91,640,784-792` | **var** | Harita penceresinde yasak alan çizimi. |
| 50 | Yasak alan adı düzenleme/silme | V `index.html:673-681` | **var** | Harita penceresinde. |
| 51 | Robottan yasak alanları oku | V `index.html:116,867-876`; SZ query | **var** | `POST /api/mapedit/robot/query` (0x39). |
| 52 | Yasak alanları robota gönder | V `index.html:117,877-882`; SZ forbidden | **var** | `POST /api/mapedit/robot/forbidden` (0x38), sunucuda doğrulama ve kilit. |
| 53 | Bölgeyi robota gönder (iki adımlı onay) | V `index.html:118,883-895` | **var** | Harita penceresi: `/api/clean/zones`, 6 sn içinde ikinci tıklama onayı; <300 mm bölgeler genişletilir. |
| 54 | Engeller (algılama, ad, yükseklik) | V `index.html:92,102-107,234-276,576-583` | **var** | Harita penceresinde. |
| 55 | Yeni harita takibi / yenileme | V `index.html:84,934-955`; SV `59-63`, `21-43` | **var** | Sunucuda `/api/mapedit/live` + 10 dk periyodik kontrol. |
| 56 | Robot canlı konumu | Panel A ve V kullanmaz; API `app.py:583-603` | **var** | RB `menubar.js:154-191`. |
| 57 | Canlı konum rozeti ("Canlı · N sn önce") | — | **var** | RB'ye özgü. |
| 58 | Durdur (stop) | API `model.py:180`; A'da düğme yok | **var** | RB Hızlı panel ve Ayarlar (onaylı). A'da yok. |
| 59 | Ses seviyesi | A (DP editörü); API `volume` | **var** | RB Hızlı panel + Ayarlar. |
| 60 | Rahatsız etme | A (DP editörü) | **var** | RB Hızlı panel + Ayarlar. |
| 61 | Sarf sayaçları ve sıfırlama | A (DP editörü, şemada yazılabilirse, onaysız) | **var** | RB Ayarlar > Bakım (onaylı). |
| 62 | Harita sıfırlama | A (DP editörü, şemada yazılabilirse, onaysız) | **var** | RB onayı iki aşamalı (SIFIRLA). |
| 63 | Sunucu başlatma/yeniden başlatma | — | **var** | RB'ye özgü (`RoboBar.swift`). |
| 64 | Klavye kısayolları | V: Ctrl/Cmd+Z; A: yok | **var** | Ana menü: ⌘, Ayarlar, ⌘M Harita düzenleyici, ⌘Q Çık, ⌘W Kapat, ⌘Z/⇧⌘Z/⌘X/⌘C/⌘V/⌘A (web görünümlerinde); RoboBar menü çubuğu uygulaması etkin olduğunda geçerli. |
| 65 | Hata ve durum metinleri | A `app.js:85,417`; V `index.html:846,949` | **var** | RB `common.js` toast ve hata şeridi. |

---

## 6. Doğrulama kontrol listesi (port sonrası)

- [ ] Bağlantı rozeti: LAN / Bulut / Kurulum gerekli / Çevrimdışı durumlarını elle tetikle.
- [ ] Hızlı panel ve Ayarlar > Temizlik seçimleri, cihaz şemasındaki seçeneklerle eşleşiyor mu (RB sabit listeler).
- [ ] Manuel kontrol: basılı tut (300 ms), bırak (stop), pencere odağını kaybet (stop), sekme gizle (A'da stop, RB'de yok).
- [ ] Alan temizliği: Tüm ev / Oda / Bölge; geçiş 3 (sunucu 1–3 kabul eder; RB 1–2).
- [ ] Bölge sınırı 5 mi 6 mı (RB 5, sunucu 6).
- [ ] 3B: kat seçimi, kapsama, rota oynatma, duvar kaydırıcısı, blok/yasak/engel, geri al (Ctrl/Cmd+Z), kopyala, kaydet (zones.json), robota gönder (Güncel dışında pasif).
- [ ] `zones.json` şeması ve `send_zones.py clean` ile sunucu `/api/clean/zones` arasında 300 mm alt sınırı ve passes 1–3 farkı.
- [ ] Yeni harita takibi: `floors.js` yenilenince sayfa yeniden yükleniyor; RB `room-map.json` ayrıca yenileniyor mu.
- [ ] Anlık harita dosyaları indirme ve geçmiş kayıt çözme (A) — RB'de yok.
- [ ] DP editörü: bool/enum/sayı/metin ve hatalı değer (400).

---

## 7. Bulgular (portta dikkat edilecekler)

1. **RB cihaz adı sabit.** `menubar/index.html:15` `#name` alanı `menubar.js` tarafından güncellenmiyor; her zaman "Robot süpürge" gösterir.
2. **Bölge sınırı uyumsuz.** RB `room.js:810` 5; sunucu `app.py:52` ve `rooms.py:15` 6; V `index.html:850` 6.
3. **Geçiş uyumsuz.** RB `area.js:18` 1–2; V `index.html:98` ve sunucu `app.py:502` 1–3.
4. **V'de yorum-kod uyumsuzluğu.** `index.html:849` "yalnız Üst Kat" diyor; kod `index.html:660` ve `:849` yalnız **Güncel** kat için etkinleştiriyor.
5. **Kapsama haritası Güncel katta boş.** `build_floors.js:185` ısı dizisini sıfırlar; "Kapsama" yalnızca eski katlarda anlamlı.
6. **Sunucu doğrulaması robot yolunda atlanıyor.** V'nin "Bölgeyi temizlet" düğmesi `serve.js` -> `send_zones.py clean` yolunu kullanır; bu yol `app.py:514-517`'deki en az 300 mm denetimini, `app.py:502-503` passes denetimini ve `app.py:523` eşzamanlılık kilidini **uygulamaz**. Ayrıca 25 cm blok seçilirse tek blok dikdörtgeni 250 mm olur ve robota gönderilir (sunucu yolu reddederdi). Port edilirken RB'nin `/api/clean/zones` yolunu kullanması bu açığı kapatır.
7. **Yasak alan boyutu hiçbir yerde sunucuda denetlenmiyor.** V `index.html:786` 0,20 m; `send_zones.py forbidden` boyut denetimi yapmaz.
8. **RB oda haritası otomatik güncellenmiyor.** `room-map.json` `tools/build_room.js` ile elle üretilir (`build_room.js:1-3`); `serve.js` yalnızca `floors.js`'i yeniden kurar (`serve.js:31-35`). Robot yeni bir haritaya geçtikten sonra RB'nin 3B sahnesi eski kalır.
9. **Panel A'da durdurma ve bölge özellikleri yok.** API'de `stop`, `/api/clean/*`, `/api/live/pose` hazır; yalnızca RB kullanıyor.
10. **Panel A ve V'de onaysız yıkıcı yazmalar.** `reset_map`, sarf sayaçları ve diğer yazılabilir DP'ler DP editöründen onaysız yazılabilir (`app.js:214`).
11. **Manuel kontrolde sunucu tarafı koruma.** `app.py:371-394`: yerelde ack beklenmez; bulutta aynı yön 1 sn içinde tekrarlanmaz ("stop" hariç). RB ve A aynı uç noktayı kullanır.
12. **Kayıtlı harita düğmesi.** Panel A'da "Anlık haritayı getir" dosyaları `data/maps/realtime-*.bin` olarak diske yazar (`app.py:672-674`); "Kayıtları getir" ise `history-*-app-map.bin` yazar (`app.py:721-722`).
13. **Panel A'da zaman aşımı yok.** Uzun süren `/api/map/*` çağrıları için istemci tarafında iptal ya da zaman aşımı yok.
14. **Viewer'ın dış bağımlılıkları.** three.js ve Geist CDN'den yüklenir (`index.html:14`, `142`).
