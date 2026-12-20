# RoboBar Tasarım Planı

**Tarih:** 12 Aralık 2026
**Kapsam:** Menü çubuğu paneli (hızlı kontrol), Harita düzenleyici, Ayarlar, Tam panel
**Kaynaklar:** ui-ux-pro-max, taste-skill, hallmark, apple-design (Apple HIG), claudedesignskills (3B ve hareket)

## 1. Ürün ve iş

RoboBar, tek bir robot süpürgeyi macOS menü çubuğundan yöneten küçük bir yardımcı uygulama. Kullanıcı paneli birkaç saniyeliğine açar ve üç sorudan birini sorar:

1. **Robot şu an ne yapıyor?** (durum, pil, bağlantı)
2. **Bir şey yaptırmak istiyorum:** başlat, duraklat, istasyona gönder, bul.
3. **Belirli bir yeri temizletmek istiyorum:** oda ya da kare seçimi.

Tasarımın her kararı bu üç işe hizmet eder. Paneli açan kişi sırasıyla şunları görmeli: önce **durum**, sonra **tek ana eylem**, en son **ayrıntı**. (hallmark: "sayfa işinden kurulur", Apple: amaç ve sadelik.)

## 2. Kaynaklardan alınan ilkeler

| Kaynak | Bu projede uygulanan ilke |
|---|---|
| **Apple HIG (apple-design)** | macOS menü çubuğu paneli kuralları: hızlı açılır, tek bakışta okunur, yalnız ilgili eylemi gösterir. Malzeme (yarı saydam katman) hiyerarşiyi taşır. Sistem yazı tipi. Kontrol en az 28–32 pt. Hareket ve saydamlığı azaltma tercihlerine uyum. Sekiz ilke: amaç, denetim, sorumluluk, aşinalık, esneklik, sadelik, ustalık, keyif. |
| **ui-ux-pro-max** | "Smart Home / IoT" profili: koyu tema, durum renkleri, gerçek zamanlı izleme. Emoji simge yok (SVG). Görünür odak. Kontrast 4,5:1. Etkileşim süresi 150–300 ms. Duruma göre değişen ana düğme; devre dışı düğmeleri gizlemek yerine anlamlı eylem göstermek. |
| **hallmark** | Yapay zekâ "izleri"nden kaçın: her başlığın üstünde küçük etiket, aralıklı büyük harf etiketler, tek renkli vurgulu kelime, boş çerçeveler. Taban kurallar: kontrast, odak, hareket azaltma, uydurma veri yok, dar ekranda bozulmama. |
| **taste-skill** | Tek tasarım sistemi, eşit kenar boşlukları, sade metin, sakin mikro etkileşimler. Gösterişli efektler (gölgelendirici, kaydırma sahneleri) bu ürün için değil. Gerçek tarayıcıda kontrol. |
| **claudedesignskills** | 3B oda (three.js) ürünün imza öğesi: animasyon kesilebilir olmalı, gizliyken çizim durmalı, hareket azaltmada sabit kare. Kamera geçişleri yumuşak ama kısa. |

## 3. İmza öğesi

**Tasarlanmış 3B oda.** Rakip uygulamalarda düz bir harita var; RoboBar'da kullanıcının kendi odası, kendi mobilyalarıyla duruyor ve robot içinde dolaşıyor. Bu öğe her ekranın merkezinde. Geri kalan her şey sakin kalır ki oda öne çıksın. (apple-design: "tek imza öğesi". taste-skill: "her sayfada bir ya da iki an".)

## 4. Belirteçler (tokens)

### Renk (koyu tema)

| Rol | Değer | Kullanım |
|---|---|---|
| `--bg` | `#111113` | Pencere zemini |
| `--panel` | `rgba(255,255,255,.05)` + bulanıklık | Kartlar (malzeme) |
| `--fill` | `rgba(118,118,128,.22)` | Segment izi, ikincil düğme |
| `--thumb` | `rgba(255,255,255,.17)` | Seçili segment |
| `--text` / `--dim` | `#f2f2f4` / `#9a9aa3` | Birincil / ikincil metin |
| `--accent` | `#ff5a5f` (mercan) | **Yalnızca** ana eylem ve odak; seçim göstergesi değil |
| Durum | yeşil `#34d399` · mavi `#60a5fa` · sarı `#fbbf24` · mor `#a78bfa` · kırmızı `#ff453a` | Temizliyor · Dönüyor · Duraklatıldı · Şarj/İstasyon · Hata |

Durum rengi hiçbir yerde tek başına anlam taşımaz; yanında her zaman metin vardır.

### Yazı (sistem yazı tipi, SF Pro)

| Rol | Boyut / ağırlık | Not |
|---|---|---|
| Başlık | 20–22 / 680, `-0.022em` | Yalnız düzenleyici penceresi |
| Kart başlığı | 13–14 / 650 | |
| Gövde | 13 / 400 | |
| İkincil | 11.5–12 / 500, `--dim` | |
| Sayılar | `tabular-nums` | Pil, süre, alan |

Büyük harfle yazılmış aralıklı etiket yok (hallmark izi).

### Ölçü

- Aralık ölçeği: 4 · 6 · 8 · 10 · 12 · 16 px
- Köşe: kart 14, düğme 10–12, segment 7–9, rozet 99
- Kontrol yüksekliği: en az 30 px; ana eylem 52 px

### Hareket

- Basma: `scale(.97)`, 100 ms; durum değişimi 150–200 ms `cubic-bezier(.2,.8,.2,1)`
- Kamera geçişi 750 ms (kesilebilir)
- `prefers-reduced-motion`: tüm geçişler kapalı; 3B oda otomatik dönmez

## 5. Bileşen kuralları

- **Ana eylem düğmesi:** Duruma göre tek bir düğme. Boşta veya istasyonda **Başlat**, temizlerken **Duraklat**, duraklatılmışken **Devam**. "Başlat" ve "Duraklat"ı yan yana koyup birini devre dışı bırakmak yok.
- **İkincil eylemler:** Tonlu düğme (`--fill`), simge ve metin. Robot istasyondayken "İstasyona dön" anlamsız olduğu için devre dışı kalır ve nedenini söyler.
- **Segmentli denetim:** macOS gibi nötr seçim göstergesi.
- **Uyarılar:** Satır içi, simgeli ve kısa. Hata metni ne yapılacağını söyler.
- **Simgeler:** 24 birimlik ızgarada 1.8 kalınlıkta çizgi SVG; dolgulu yalnızca oynat, duraklat ve durdur.

## 6. Ekran planları

### 6.1 Menü çubuğu paneli (hızlı kontrol) — Liquid Glass sürümü (12 Aralık, 2. tur)

Kullanıcı geri bildirimi: ilk sürüm "fazla yapay zekâ işi" görünüyordu. Kaldırılanlar ve yerine gelenler:

| Kaldırılan (iz) | Yerine |
|---|---|
| Mercan degrade logo kutusu | Logo yok; menü çubuğu simgesi zaten uygulamayı tanıtıyor |
| Parlayan renkli gölgeli mercan düğme | Sistem mavisiyle tonlanmış cam kapsül; nötr gölge |
| Kart içinde kart, her yerde çerçeve çizgisi | İçerik (3B oda) altta, denetimler üstünde yüzen cam; çerçeve yerine ışık kenarı |
| Üçlü istatistik kutuları | Denetim Merkezi tarzı gruplu liste: "Son temizlik · 1 dk · 0 m²" |
| Mercan tonlu arka plan | Uygulamada saydam: macOS'un gerçek popover malzemesi görünür |
| Renkli büyük düğmeli alt çubuk | macOS menü kalıbı: "Ayarlar…", "Harita…", "Tam panel…" |

Vurgu rengi artık **sistem mavisi** (`#0a84ff`); mercan yalnız eski ekranlarda kaldı ve sırayla taşınacak. Stil dosyası: `robo/server/static/menubar/popover.css` (yalnız `.pop` kapsamında).

#### İlk sürüm (aynı gün, 1. tur)

Önceki sorunlar (ekran görüntüsünden):

1. Üst satırda aynı bilgi üç kez tekrarlanıyordu: "Şarj tamamlandı", "İstasyonda" rozeti ve pil. Bağlantı ayrı bir satırdaydı.
2. "Başlat" ve devre dışı "Duraklat" yan yana; ekranın en değerli yeri ölü bir düğmeye gidiyordu.
3. 3B alanın üstünde beş ayrı metin düğmesi (Eğik, sıfırla, Üstten, Rota, Odalar) odayı kalabalıklaştırıyordu.
4. Son temizlik süresi ve alanı etiketsiz bir alt satırdaydı ("Süre 1 dk · Alan 0 m²").
5. Panelin alt kısmı (Alan temizliği seçenekleri) alt çubuğun altında kalıp kesiliyordu; "Geçiş" ve "Emiş" etiketleri sıkışıyordu.
6. Alt çubuktaki üç düğme ana eylemlerle aynı ağırlıktaydı.

Yeni yerleşim (yukarıdan aşağıya):

| Bölüm | İçerik |
|---|---|
| Başlık | Logo · ad · **tek durum satırı** (renkli nokta + etkinlik + ayrıntı + bağlantı) · pil · yenile |
| 3B oda (imza) | 300 px. Sağ üstte tek kompakt araç grubu: Eğik/Üstten segmenti ve simge düğmeleri (sıfırla, rota, oda adları). Sol üstte canlı konum rozeti, sol altta istatistik. |
| Uyarı | Yalnız sorun varken; simgeli, tek satır |
| Kontrol kartı | Üç ölçü (Süre, Alan, Emiş; temizlikteyken "bu temizlik", değilse "son temizlik") ve eylem satırı: **geniş ana eylem** + İstasyona dön + Bul |
| Ek denetimler | Alan temizliği ve kullanıcının seçtiği diğer denetimler; etiketler kendi satırında |
| Alt çubuk | Ayarlar · Harita · Tam panel; çerçevesiz, sessiz |

### 6.2 Harita düzenleyici — tamamlandı (11 Aralık)

Tasarlanmış oda üzerinde Gez / Bölge / Yasak / Engel; sağda denetçi, altta araç çubuğu.

### 6.3 Ayarlar — tamamlandı (13 Aralık)

Liquid Glass diline taşındı: cam yan çubuk, başlıklı gruplar, sağa hizalı
denetimler; 720 px altında yan çubuk yatay şeride dönüşür.
Stil: `glass.css` + `menubar/settings.css`.

### 6.4 Tam panel — tamamlandı (13 Aralık)

`index.html` yüzen cam üst çubuk, cam kartlar, tek mavi birincil eylem ve cam
dock ile aynı dile taşındı (`panel.css`). 2D harita görüntüleyicisine tekerlek /
iki parmak yakınlaştırma, sürükleme, çift tık ve +/- düğmeleri eklendi
(`mapzoom.js`); 3B odada yakınlaştırma aralığı genişletildi (1,2 m – ~40 m,
imlece doğru).

## 7. Teslim öncesi kontrol listesi

- [ ] Emoji simge yok; tüm simgeler SVG
- [ ] Ana eylem tek ve duruma göre doğru
- [ ] Metin kontrastı ≥ 4,5:1, ikincil metin ≥ 3:1
- [ ] Klavye ile her düğmeye ulaşılıyor, odak halkası görünüyor
- [ ] Simge düğmelerinde `aria-label`, açma/kapama düğmelerinde `aria-pressed`
- [ ] Hareket azaltma, saydamlık azaltma ve yüksek kontrast tercihleri işliyor
- [ ] 600×760 panelde hiçbir içerik alt çubuğun altında kesilmiyor
- [ ] Uydurma veri yok: bilinmeyen değer "—" ile gösteriliyor
- [ ] Gerçek tarayıcıda (ve RoboBar penceresinde) ekran görüntüsüyle kontrol edildi
