# RoboBar: Tuya tabanlı robot süpürge için macOS kontrol paneli

HomeDirect (Arçelik) uygulamasına bağlı bir robot süpürgeyi kendi bilgisayarınızdan yönetmek için yazılmış hobi projesi. Tuya'nın yerel ağ ve bulut API'lerini kullanır. macOS menü çubuğunda çalışır, robotun LIDAR haritasından 3B bir oda üretir ve resmî uygulamada bulunmayan **kare seçerek bölge temizliği** özelliğini ekler.

> **Önemli notlar**
>
> - Bu proje **tamamen hobi amaçlı** yapılmıştır. **Arçelik veya HomeDirect ile hiçbir resmî bağlantısı yoktur**; ikisi tarafından geliştirilmemiş, onaylanmamış ya da desteklenmemektedir. Marka ve ürün adları yalnızca uyumluluğu belirtmek için geçer.
> - **Yalnızca macOS'ta çalışır.** Menü çubuğu uygulaması Swift ile yazılmıştır. Depoda kalan Windows betikleri (`*.bat`, `kurulum.ps1`) eski bir taşıma paketinden gelir ve denenmemiştir.
> - Geliştirirken **büyük dil modelleri (LLM) kullanıldı.** Kodun ve belgelerin önemli bir kısmı yapay zekâ yardımıyla yazıldı.
> - Bu **son ve kararlı bir sürüm değildir.** Hatalar olabilir, davranışlar değişebilir. Robotunuz hareket eder; kendi sorumluluğunuzda kullanın.
> - Arayüz menüleri bu yüzden **tam Türkçeleştirilmemiştir**: bazı kısımlar Türkçe, bazıları İngilizce ya da karışıktır. Metinler kısım kısım Türkçeleştirilip düzenlenmektedir.

![RoboBar ana paneli: 3B oda, temizlik düğmeleri ve alan temizliği kartı](docs/assets/ana-panel.jpg)

[Kurulum](#kurulum) · [Kendi robotunu bağlama](#kendi-robotunuzu-bağlama) · [Kare seçerek temizlik](#kare-seçerek-bölge-temizliği) · [HomeDirect bulguları](#homedirect-ve-tuya-hakkında-bulduklarımız) · [Belgeler](#belgeler)

Test edilen robot: **Imperium® Robo 3.1 RS 9231 Robot Süpürge** (HomeDirect ile gelen Tuya tabanlı model). Başka modeller denenmedi.

## Özellikler

- **Menü çubuğu paneli (RoboBar):** durum, pil, temizliği başlat, istasyona dön, robotu bul, emiş ve su seviyesi.
- **3B oda:** robotun LIDAR haritasından türetilir. Rota, temizlenen alan (17 cm gövde yarıçapıyla ölçülür) ve robotun canlı konumu odada gösterilir.
- **Kare seçerek bölge temizliği:** resmî uygulamada yok, bu projede eklendi. [Kullanımı aşağıda.](#kare-seçerek-bölge-temizliği)
- **Oda seçerek temizlik** ve geçiş sayısı (1–3) ile emiş gücü ayarı.
- **Harita:** geçmiş temizlik kayıtlarını ve kayıtlı kat haritalarını Tuya bulutundan indirir, çözer ve Standart ya da LIDAR görünümünde çizer (yakınlaştırma ve kaydırma dahil).
- **Tam web paneli** (`http://127.0.0.1:8787`): Kontrol, Harita ve cihazın bildirdiği tüm DP değerlerini gösteren Veri sekmesi.
- **Ayarlar → Tuya hesabı:** anahtarları arayüzden girersiniz, `config.json` dosyasını elle düzenlemeniz gerekmez.

## Nasıl çalışır?

```mermaid
flowchart LR
    A[RoboBar menü çubuğu<br/>ve web paneli] -->|REST + SSE| B[robo/server<br/>FastAPI, 127.0.0.1:8787]
    B -->|TCP 6668, Tuya 3.3| C[Robot süpürge]
    B -->|HTTPS, imzalı istekler| D[Tuya IoT Cloud<br/>harita ve komut yedeği]
    D --> C
```

Durum ve temel komutlar önce yerel ağdan (Tuya LAN 3.3), olmazsa buluttan gider. Harita dosyaları ve bölge temizliği komutları bulut üzerinden çalışır. Sunucu varsayılan olarak yalnızca `127.0.0.1` üzerinden erişilebilir.

## Kurulum

Gereksinimler: macOS 13.3 veya üstü, Python 3.10+, Node.js 18+ (harita ve 3B oda kurulumu için), Xcode komut satırı araçları (`swiftc`, yalnızca menü çubuğu uygulamasını derlemek için).

```bash
git clone https://github.com/gurolcanaltas/RoboSupurge.git
cd RoboSupurge
bash kurulum.sh                      # .venv kurar, paketleri yükler, kurulumu dener
```

Sunucuyu başlatın:

```bash
.venv/bin/python -m robo serve       # http://127.0.0.1:8787/menubar/index.html
```

Menü çubuğu uygulamasını derleyin (isteğe bağlı):

```bash
bash macapp/build.sh                 # macapp/build/RoboBar.app
bash macapp/dmg.sh                   # macapp/build/RoboBar.dmg
```

Uygulama, derlendiği klasörü ve Python yolunu kendi içine yazar; yani derlediğiniz Mac'te, proje klasörü yerinde durduğu sürece çalışır. İlk açılışta robot bağlı değilse **Ayarlar → Tuya hesabı** bölümüne yönlendirirsiniz. Sunucu RoboBar tarafından otomatik başlatılır.

> macOS 26'da **Sistem Ayarları → Menü Çubuğu → Menü Çubuğunda İzin Ver** listesinde RoboBar kapalıysa ikon görünmez. Bu anahtar uygulama tarafından değiştirilemez.

## Kendi robotunuzu bağlama

Robotun yerel anahtarını (`localKey`) ve bulut erişimini almak için ücretsiz bir Tuya geliştirici hesabı gerekir.

1. **Tuya IoT projesi açın.** [iot.tuya.com](https://iot.tuya.com) → Cloud → Development → Create Cloud Project. Ülke olarak **Türkiye**'yi seçin; Tuya bunu *Central Europe* veri merkezine atar. HomeDirect de Avrupa (`tuyaeu.com`) adreslerini kullanır. Projenin **Overview** sekmesinden **Access ID** ve **Access Secret** değerlerini alın.
2. **Robotu projeye bağlayın.** Önce risksiz yolu deneyin: Smart Life uygulamasını indirip HomeDirect e-posta ve şifrenizle girin.
   - Cihaz listede görünüyorsa: IoT Platform → projeniz → **Devices** → **Link Tuya App Account** → **Add App Account**. QR kodu Smart Life ile okutun, **Custom Link** seçin ve cihaza **Controllable** izni verin.
   - Cihaz görünmüyorsa: robotun Wi-Fi ayarını cihaz üzerinden sıfırlayıp Smart Life ile yeniden eşleştirin, sonra aynı QR adımını uygulayın. Bu işlem robotu HomeDirect'ten ayırır. Yeniden eşleştirmenin kayıtlı haritaları etkileyip etkilemeyeceğini bilmiyoruz.
3. **Device ID'yi bulun.** Projenizin **Devices → All Devices** listesinde görünür.
4. **Anahtarları girin.** RoboBar'da **Ayarlar → Tuya hesabı** bölümüne (ya da tarayıcıda `http://127.0.0.1:8787/menubar/settings.html#account`) Access ID, Access Secret, bölge ve Device ID değerlerini yazın. Sunucu anahtarları doğrular, `localKey` ile cihazın DP şemasını alır ve `config.json` dosyasına yazar. Alternatif olarak komut satırında `.venv/bin/python -m robo wizard` çalıştırabilirsiniz. Alan adları için [config.example.json](config.example.json) dosyasına bakın.
5. Robot ağda bulunamazsa `.venv/bin/python -m robo discover` IP adresini yeniden bulur. Bulamazsa yalnızca bulut üzerinden çalışılır.

Bilmeniz gerekenler:

- **Harita API'leri ek bir Tuya hizmetine bağlıdır.** Bizim hesapta *Sweeping Robot Open Service* deneme (Trial) yetkisi açıktı ve geçmiş harita listesi ile indirme bununla çalıştı. Deneme süresi bitince harita indirme yetki hatası verebilir. Yetki yoksa IoT Platform'da hizmet sayfasından denemeyi başlatın ya da uzatın. LAN kontrolü bundan etkilenmez.
- **Anlık harita ucu bu robotta boş döndü.** Harita, temizlik bittikten sonra buluta yüklenen kayıtlardan kurulur.
- **Robot yeniden eşleştirilirse `localKey` değişir.** O zaman anahtarları yeniden girin.
- **Başka modeller:** DP kodları ve harita biçimi modele göre değişebilir. Sihirbaz cihazın gerçek DP listesini çeker ve arayüz yalnızca cihazda olan özellikleri gösterir. Yine de bölge komutları ve harita çözücü yalnızca RS 9231'de doğrulandı.
- **Bulut kotası:** Tuya ücretsiz planının aylık çağrı sınırı vardır. Durum sorgu aralığını çok kısaltmayın.
- **Hiçbir anahtarı paylaşmayın.** `config.json` içindeki `localKey` ve Access Secret robotu internetten yönetmeye yeter. Dosya `.gitignore` içindedir; yine de commit etmeden önce kontrol edin.

## Kare seçerek bölge temizliği

Resmî HomeDirect / Tuya uygulamasında yalnızca hazır oda ve elle çizilen bölge seçimi vardır. Bu projede 3B odada fare ya da dokunmatik yüzeyle **kare kare** işaretleyip yalnızca o yerleri temizletebilirsiniz. Seçim, Tuya'nın bölge temizliği komutuna (`0x3a`, DP 15 `command_trans`) çevrilip robotun kendi haritasındaki koordinatlarla gönderilir; yani robotun kendi bölge temizliği kullanılır.

![Kare seç modunda 3B odada işaretlenmiş kareler ve "Seçili alanı temizle" düğmesi](docs/assets/kare-secimi.jpg)

1. RoboBar panelini açın ve **Alan temizliği** kartında **Kare seç** düğmesine basın. Kamera otomatik olarak üstten görünüme geçer.
2. **Kare** boyutunu seçin: **25 cm**, **50 cm** ya da **1 m**.
3. 3B odada temizlenmesini istediğiniz yerlere **dokunun ya da sürükleyin.** Seçilen kareler kırmızı boyanır. Zaten seçili bir kareden sürüklemeye başlarsanız o kareleri **siler**.
4. Yardımcı düğmeler: **Odayı seç** (açılır listedeki odanın tamamını işaretler), **Geri al** (son seçimi geri alır), **Temizle** (seçimin tamamını kaldırır; robotu temizletmez).
5. **Geçiş** (1, 2 ya da 3) ve **Emiş** (Sessiz, Normal, Güçlü) değerlerini ayarlayın. Kart başlığında kare sayısı, alan (m²) ve robota gidecek bölge sayısı görünür.
6. Büyük mavi **Seçili alanı temizle · N kare** düğmesine basın. Açılan onay kutusu seçimi özetler; **Başlat**'a bastığınızda robot hareket eder. **Vazgeç** ile iptal edebilirsiniz.

Sınırlar:

- Seçim robota en fazla **6 dikdörtgen** olarak gider. Dağınık seçimler daha çok dikdörtgene bölünürse arayüz "Seçim gönderilemiyor" der. Daha büyük kare boyutu ya da daha düzenli bir seçim kullanın.
- 30 cm'den küçük bölgeler robotun alt sınırı nedeniyle 30 cm'ye genişletilir.
- Kare seçimi yalnızca tek odada (kendi odamızda, tek kare ve iki kare) denendi ve çalıştı. Birden fazla odayı kapsayan seçimler ile modeli olmayan taslak odalar denenmedi.
- Gerçek bir denemede 1 m'lik iki kare seçilip robota gönderildi; rota kayıtlarından ölçülen kapsama %98 ve %100 çıktı. Robot ayrıca istasyona gidiş-dönüş yolunu da süpürür, bu yüzden temizlenen alan seçilenin biraz dışına taşar.

## Oda modelleme

Panelde görünen ayrıntılı 3B oda **otomatik üretilmez.** Robot yalnızca 2B LIDAR haritası verir; mobilya, kapı ve pencere bilgisi yoktur. Bu yüzden:

- Her oda için **odanın fotoğraflarına** ve bir **yapay zekâ asistanına** (bu projede Claude Code kullanıldı) ihtiyaç vardır. Fotoğraflara bakan ajan, haritaya hizalı bir `room.js` modülü yazar.
- Fotoğraf yoksa ya da model yazılmadıysa oda otomatik **taslak** olarak gösterilir: zemin, duvarlar ve LIDAR'ın bulduğu engeller.
- Bu depodaki oda modeli yazarın kendi odasına aittir ve gizlilik nedeniyle depoya konmamıştır (`.gitignore`). Sizin kurulumunuz taslak görünümle başlar.

Yeni oda eklemek için: `node tools/new_room.js --list` ile LIDAR oda numarasını bulun, `node tools/new_room.js <numara> <slug> "Oda adı"` ile iskeleti üretin, fotoğrafları `robo/server/static/menubar/rooms/<slug>/photos/` klasörüne koyun ve [docs/ODA_MODELLEME.md](docs/ODA_MODELLEME.md) içindeki hazır istemi ajana verin.

## HomeDirect ve Tuya hakkında bulduklarımız

Robot ve HomeDirect uygulaması üzerinde yaptığımız araştırmanın ayrıntıları [docs/TUYA_HARITA_VE_LIDAR_RAPORU.md](docs/TUYA_HARITA_VE_LIDAR_RAPORU.md) belgesindedir. Özet:

- **HomeDirect bir Tuya uygulamasıdır.** HomeDirect (`com.arcelik.tud4`) robotu Tuya bulutuna ve Avrupa veri merkezine bağlar. Tuya Smart / Smart Life ile aynı bulut altyapısını paylaştığı için, bağlama adımında önce Smart Life ile aynı hesabın denenmesini öneriyoruz.
- **Yerel protokol:** Tuya 3.3, TCP 6668, AES-128-ECB (anahtar `localKey`). Cihaz keşfi UDP 6666/6667 yayınıyla yapılır.
- **Komutlar:** DP 1 başlat, 2 duraklat, 3 istasyona dön, 4 mod (`smart`, `zone`, `pose`, `part`, `chargego`), 9 emiş, 10 su seviyesi, 11 robotu bul, 16 harita isteği. Bölge ve yasak alan komutları DP 15'ten (`command_trans`, base64) geçer; çerçeve `aa 00 uzunluk komut veri sağlama` biçimindedir ve koordinat birimi 5 mm'dir.
- **Harita:** Tuya Laser v2 biçimi (24 bayt başlık, ham LZ4 blok, oda kayıtları, işaretli 16 bit rota noktaları). Geçmiş temizlik haritaları resmî Open API ile indirilebiliyor. Kayıtlı kat haritaları gzip içinde TAR paketi ve bu paket `Grid.map`, `PathAndPos`, `segMapFram` gibi daha zengin dosyalar içeriyor; bunların çözücüsü henüz yazılmadı.
- **Ham LIDAR bize ulaşmıyor:** Ham LIDAR verisi Tuya altyapısı üzerinden geçiyor, ancak Tuya'nın robota ve bu veri akışına uzaktan müdahale etmemize izin veren bir yolu yok. İncelediğimiz bulut ve LAN yollarında açı/mesafe ölçümü görünmedi. Mobil uygulamaya yalnızca harita dosyasının konumu bildiriliyor. Bu yüzden "LIDAR" görünümü gerçek tarama değil, haritadan türetilmiş bir çizimdir.
- **Nesne etiketi yok:** Harita verisinde "kablo, ayakkabı, sandalye" gibi sınıflandırma bulunmuyor.
- **Trial bağımlılığı:** Harita uçları, Tuya hesabındaki Sweeping Robot Open Service deneme yetkisiyle çalıştı (yukarıda anlatıldı).

### Robotun üreticisi ve ham LIDAR verisi

Elimizdeki robotun (Imperium® Robo 3.1 RS 9231) üreticisinin **Shenzhen Free Dynamics Development Co., Ltd.** ([freedynamics.com](https://www.freedynamics.com/)) olduğunu öğrendik; Arçelik ürünü bu firmanın ürettiği cihazdır.

- Robotta yetkili bir müdahale ya da servis portu **yok**. Bu yüzden cihazın içine tam erişim sağlayamadık.
- **Ham LIDAR verisini bu nedenle alamadık.** Veri Tuya üzerinden geçiyor ama uzaktan müdahale edemiyoruz; bulut ve LAN üzerinden bize ulaşan veride ham ölçüm yoktur (yukarıya bakın). Teknik bir kılavuzda ya da belgede de bu veriyi veren bir arayüz bulamadık.
- Sonuç olarak projedeki 3B oda ve "LIDAR" görünümü, robotun buluta yüklediği 2B harita dosyalarından türetilir. Gerçek bir nokta bulutu değildir.
- Arçelik'e önerimiz: robotlarında **3B LIDAR sensörü** kullanması. Bu hem harita doğruluğunu hem de engel ve mobilya algısını belirgin biçimde iyileştirir; ayrıca ham veriye erişimin belgelenmiş bir yolla sunulması bu tür hobi ve araştırma çalışmalarını mümkün kılar.

Araştırma, uygulama paketlerinin çalıştırılmadan statik incelenmesi, resmî API çağrıları ve kendi cihazımızdaki gözlemlerle yapıldı. Bu bilgiler tek bir cihazdan ve tek bir uygulama sürümünden gelir; kesin olarak doğrulanmamış çıkarımlar raporda ayrıca işaretlidir.

## Komut satırı

```bash
.venv/bin/python -m robo status            # tüm DP'ler ve durum
.venv/bin/python -m robo cmd start         # temizliği başlat (pause, resume, dock, locate de var)
.venv/bin/python -m robo cmd suction --value normal
.venv/bin/python -m robo discover          # ağdaki cihazı bulur, IP değiştiyse günceller
.venv/bin/python -m robo map --download    # harita dosyalarını data/maps/ altına indirir
.venv/bin/python -m robo wizard            # anahtarları komut satırından kurar
```

Sunucuyu telefondan da açmak isterseniz `--host 0.0.0.0` kullanın. **Kimlik doğrulama yoktur**; yalnızca güvendiğiniz ağda açın. RoboBar sunucuyu her zaman `127.0.0.1` ile başlatır.

## Testler

```bash
.venv/bin/python -m unittest discover -s tests -v   # sahte cihazla çalışır, gerçek robota komut göndermez
```

## Proje yapısı

| Yol | İçerik |
|---|---|
| `robo/` | Python paketi: Tuya LAN ve bulut istemcileri, harita çözücü, bölge kodlayıcı, FastAPI sunucusu |
| `robo/server/static/` | Web arayüzü; `menubar/` altında RoboBar paneli, 3B oda ve ayarlar |
| `macapp/` | macOS menü çubuğu uygulaması (Swift) ve DMG betiği |
| `tools/` | Kurulum denetimi, harita indirme, bölge testi, oda iskeleti üretici |
| `viewer3d/` | Eski bağımsız 3B maket (Node.js) |
| `tests/` | Birim ve entegrasyon testleri |
| `docs/` | Araştırma raporu, oda modelleme rehberi, tasarım planı, özellik envanteri |

## Belgeler

[Tuya harita ve LIDAR raporu](docs/TUYA_HARITA_VE_LIDAR_RAPORU.md) · [Oda modelleme](docs/ODA_MODELLEME.md) · [Tasarım planı](docs/TASARIM_PLANI.md) · [Özellik envanteri](docs/ROBOBAR_OZELLIK_ENVANTERI.md) · [Harita yakalama](tools/HARITA_YAKALAMA.md) · [Kurulum notları](KURULUM.md)

## Güvenlik

- `config.json`, `ANAHTARLAR.md` ve `data/` (indirilen haritalar, yakalanan trafik) depoya girmez. Kendi kopyanızda da paylaşmayın.
- Haritalar evinizin planını içerir; paylaşmadan önce düşünün.
- Web arayüzünün şifresi yoktur. Ayarları yalnızca bu bilgisayardan değiştirebilirsiniz.

## Lisans

[MIT](LICENSE). Yazılım olduğu gibi sunulur, hiçbir garanti verilmez. Lisans yalnızca bu deponun kodunu kapsar; Arçelik, HomeDirect, Tuya ve Free Dynamics adları ve markaları sahiplerine aittir.

## Üçüncü taraf yazılım

3B oda [three.js](https://threejs.org) (MIT) ile çizilir; yerel kopyası `robo/server/static/menubar/vendor/` altındadır.
