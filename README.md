# TTO Akademisyen AKBİS & Sanayi Danışmanlık Platformu

Üniversite akademisyenlerinin **AKBİS** profillerindeki tüm akademik çıktılarını (kişisel/akademik bilgiler, eğitim, makaleler, projeler, patentler, bildiriler, kitaplar, yönetilen tezler, dersler, ödüller, üyelikler ve idari görevler) düzenli aralıklarla çekip **PostgreSQL** veritabanına kaydeden; akademisyenlere özel davet linki oluşturup güncel **CV**'lerini toplayan ve **Google Gemini API** (`gemini-4-hydrogen`) ile akademisyenin sanayiye danışmanlık verebileceği **Top 5 alanı** çıkarıp akademisyen onayına sunan tam kapsamlı platform.

## Temel İş Akışı

1. **AKBİS Profil Ekleme & Düzenli Çekim (TTO Yönetim Paneli - `/`)**
   - Akademisyenin AKBİS profil linki (örn. `https://akbis.gaziantep.edu.tr/detay/?A_ID=123199_profesor_halil-ibrahim-celik`) tekli veya çoklu olarak panele girilir.
   - Çekilebilen tüm veriler anında ayrıştırılarak PostgreSQL veritabanına kaydedilir ve Cron zamanlayıcı (`SYNC_CRON_SCHEDULE`, varsayılan 12 saatte bir) ile düzenli olarak güncellenir.
2. **Davet Linki Oluşturma (`/davet/:token`)**
   - Paneldeki **"Davet Oluştur"** butonu ile akademisyene özel güvenli davet linki ve hazır davet mesajı üretilir.
3. **Güncel CV Yükleme & Gemini AI Top 5 Danışmanlık Alanı Analizi**
   - Akademisyen davet linkine tıklayarak güncel CV'sini (PDF, DOCX veya TXT) yükler. (Yüklenen CV doğrudan PostgreSQL `BYTEA` alanında saklanır; Railway yeniden dağıtımlarında veri kaybı yaşanmaz.)
   - Sistem, PostgreSQL'deki tüm AKBİS çıktılarını ve yüklenen güncel CV'yi birleştirerek Gemini API üzerinden sanayiye danışmanlık verilebilecek **Top 5 alanı** (başlık, uygulama kapsamı, hedef sektörler ve akademik dayanak ile birlikte) çıkarır.
4. **Akademisyen Onayı, Düzenleme, Ekleme / Silme ve Panele Kayıt**
   - Akademisyen önerilen alanları onaylayabilir, düzenleyebilir, silebilir veya yeni danışmanlık alanları ekleyebilir.
   - **"Danışmanlık Alanlarımı Onayla ve Kaydet"** butonuna basıldığında seçimler doğrudan TTO Yönetim Paneline kaydedilir ve Excel (CSV) olarak dışa aktarılabilir.

## Gemini API Key Tanımlama

Gemini API anahtarını **iki farklı yöntemle** tanımlayabilirsiniz:
1. **Ortam Değişkeni ile (`.env` veya Railway Variables):** `GEMINI_API_KEY=AIzaSy...`
2. **Yönetim Paneli Arayüzünden:** Sağ üstteki **"Gemini API & Ayarlar"** butonuna tıklayarak API anahtarınızı doğrudan arayüzden girebilir ve **"Gemini Bağlantısını Test Et"** butonuyla doğrulayabilirsiniz (PostgreSQL'e kaydedilir).

## Yerel Geliştirme

```bash
npm install
# .env dosyasındaki DATABASE_URL ve GEMINI_API_KEY alanlarını düzenleyin
# (Yerelde PostgreSQL kurmadan denemek için DATABASE_URL=pglite://./.pglite-data kullanabilirsiniz)
npm run dev
```

Uygulama `http://localhost:3000` adresinde çalışır.

## Railway Deployment Rehberi

1. Kodu `https://github.com/cerilas/target-researcher-base.git` deposuna gönderin (`git push -u origin main`).
2. [Railway](https://railway.com/) üzerinde **New Project → Deploy from GitHub repo** seçerek `cerilas/target-researcher-base` deposunu bağlayın.
3. Aynı Railway projesine **+ New → Database → Add PostgreSQL** ile PostgreSQL veritabanı ekleyin.
4. Web servisinizin **Variables** sekmesine aşağıdaki değişkenleri ekleyin:
   - `DATABASE_URL`: `${{Postgres.DATABASE_URL}}`
   - `GEMINI_API_KEY`: Gemini API anahtarınız (veya deploy sonrası paneldeki *Gemini API & Ayarlar* ekranından girin)
   - `GEMINI_MODEL`: `gemini-4-hydrogen`
   - `SYNC_CRON_SCHEDULE`: `0 */12 * * *`
   - `ADMIN_PASSWORD`: *(İsteğe bağlı — yönetim paneline parola koruması eklemek isterseniz doldurun)*
   - `SESSION_SECRET`: Rastgele güçlü bir gizli anahtar
5. **Settings → Networking → Generate Domain** ile genel HTTPS adresinizi oluşturun. `railway.json` ve `Dockerfile` otomatik olarak derleme ve `/api/health` sağlık kontrolünü yapılandıracaktır.
