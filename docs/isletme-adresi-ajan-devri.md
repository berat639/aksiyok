# İşletme adresleri: ajanlar için devir notu

**Durum tarihi:** 22 Aralık 2026. **İlgili sürüm:** `aca9ab0`
(`feat(tenant): add shared-domain fallback access`). Öncesindeki ilgili sürümler:
`97922aa` (işletme alt alan adları), `b03bb6b` (Cloudflare DNS eşitlemesi).
Bu belge bir durum anlık görüntüsüdür; çalışmaya başlamadan mevcut dalı, değişiklikleri
ve dağıtım durumunu yeniden kontrol edin.

## Kullanıcının istediği davranış

Yeni bir işletme için alan adı hazır olana kadar müşteriler DNS ayarlarını değiştirmek
zorunda kalmadan şu adresleri kullanabilir:

- Asistan: `https://aksatmaz.com/isletme/<ad>`
- Panel girişi: `https://aksatmaz.com/isletme/<ad>/login`
- Hazır olduğunda asistan: `https://<ad>.aksatmaz.com/`
- Hazır olduğunda panel girişi: `https://<ad>.aksatmaz.com/login`

Ana alan adındaki iki alternatif yol, alt alan adı hazır olduktan **sonra da çalışır**.
Kayıttan sonra kullanıcı alt alan adının DNS yayılımını beklemeden ana alan adı
üzerinden paneline geçirilir. Kullanıcı joker DNS/SSL çözümünü reddetti;
işletme başına DNS kaydı ve sertifika kullanılıyor. Kullanıcıyı Cloudflare
`1.1.1.1` veya başka bir DNS sağlayıcısını seçmeye zorlamayın.

Panelin sağ üstündeki bildirim simgesinde ve **İşletme ve Kayıtlar → Ayarlar**
bölümünde adres durumu gösterilir. Adres cihazda da doğrulandığında yeni sekmede
alt alan adlı asistanı açan düğme görünür; beklerken alternatif asistan bağlantısı vardır.

## Mimari ve korunacak davranışlar

- İşletme etiketinin üretilmesi ve ayrılmış adlar:
  [`business-address.ts`](../client/lib/business-address.ts). Kayıtta ad küçük
  İngilizce harf ve rakamlara dönüştürülür; mevcut tireli adresler de alternatif
  yolda desteklenir.
- Ana alan adı yolları [`axamaz.compose.yml`](../deploy/dokploy/axamaz.compose.yml)
  üzerinden panel servisine, ana sayfa ise pazarlama servisine yönlendirilir.
  Tekil işletme yönlendirmeleri ve Cloudflare eşitlemesi
  [`deploy/dokploy/`](../deploy/dokploy/) içindedir. Kurulum, kotalar ve operasyonlar
  için [Dokploy rehberine](./dokploy-kurulum-rehberi.md) bakın.
- Alternatif asistan [`page.tsx`](../client/app/isletme/%5Bslug%5D/page.tsx) ve
  [asistan proxy'si](../client/app/isletme/%5Bslug%5D/api/%5B...proxy%5D/route.ts)
  üzerinden çalışır. Slug doğrulanır, hedef işletme iç servise imzalı host bilgisiyle
  aktarılır; proxy yalnızca asistanın gerekli uç noktalarını açar. Asistan çağrıları
  ve logolar [`assistant-api-path.ts`](../client/lib/assistant-api-path.ts) ile
  ilgili işletmenin yoluna bağlanır. Farklı işletmelerin ayar, logo, sohbet, akış
  ve araç verileri karışmamalıdır.
- Alternatif giriş [`login/page.tsx`](../client/app/isletme/%5Bslug%5D/login/page.tsx)
  ve [ortak giriş sayfasını](../client/app/login/page.tsx) kullanır. Şifreli girişte
  hedef işletme üyeliği sunucuda doğrulanır; girişten sonra mevcut `/panel` kullanılır.
  Aktarım [`transfer.ts`](../server/src/tenancy/transfer.ts) içinde hedef, kaynak,
  işletme, süre ve tek kullanımlılığa bağlıdır. Google akışında state ve üyelik
  kontrollerini koruyun; callback yapılandırılmış alan adı ile girişin başladığı
  alan adı farklı olabilir. Mevcut callback ayarlarını varsayarak değiştirmeyin.
- Kimliği doğrulanmış durum sorgusu
  [`auth.ts`](../server/src/api/auth.ts) içindeki `/api/auth/business-address`
  uç noktasıdır. [`address-readiness.ts`](../server/src/tenancy/address-readiness.ts)
  önce yetkili DNS'te A kaydını, ardından HTTPS yanıtındaki host ve işletme kimliğini
  kontrol eder. Sonuç kısa süre önbelleğe alınır. Tarayıcı da kendi bağlantısını ve
  işletme kimliğini doğrular; durum arayüzü
  [`BusinessAddressStatus.tsx`](../client/app/%28panel%29/panel/BusinessAddressStatus.tsx)
  içindedir. Bu sayede sunucu hazır olsa bile cihazın eski olumsuz DNS önbelleği
  dolana kadar bekleme gösterilir.
- Joker DNS olmaması, Cloudflare DNS kaydı kotası ve sertifika sınırları nedeniyle
  yeni adreslerin hazır olması gecikebilir. Yetkili DNS kontrolü, başka bir cihazdaki
  eski `NXDOMAIN` önbelleğini ortadan kaldırmayı garanti etmez.

## Doğrulama durumu

`aca9ab0` sürümü ilgili dağıtımda `main` üzerinden otomatik tetiklendi; dağıtım
başarılı ve API/panel sağlıklı olarak gözlendi. Bu gözlem daha sonraki dağıtımlar
için garanti değildir.

- İstemci ve sunucu TypeScript kontrolleri ile ilgili birim testleri geçti.
- Yalıtılmış PostgreSQL üzerinde aktarımın kaynak/hedef, süre, tek kullanım ve üyelik
  kontrolleri; şifreli giriş ve Google callback/aktarım akışı test çiftleriyle sınandı.
- Sunucuda üretim verisi kullanılmadan geçici veritabanında migration ve iki seed
  betiği çalıştırıldı. Geçici Traefik ile 81 yönlendirme kontrolü geçti.
- Canlıda `thinpine` alternatif asistanı ve giriş sayfası, işletme kimliği/markası,
  DNS/HTTPS hazırlığı ve tarayıcı CORS yanıtı doğrulandı. Google girişinin
  başlatılması ve state çerezi görüldü.
- **Kullanıcı hesabıyla gerçek giriş, bildirim kartı ve Google girişinin uçtan uca
  tamamlanması ayrıca manuel test gerektirir.** Üretim ortamında kullanıcı işlemi,
  veri oluşturma veya dağıtım yapmadan önce açık onay alın.

## Tekrar çalıştırılabilecek kontroller

Depo kökünden:

```bash
(cd client && bun x vitest run lib/assistant-api-path.test.ts \
  'app/isletme/[slug]/api/[...proxy]/route.test.ts' \
  'app/(panel)/panel/BusinessAddressStatus.test.tsx' lib/ai-live.test.ts)
(cd client && bun x tsc --noEmit)
(cd server && bun test src/tenancy/address-readiness.test.ts)
(cd server && bun x tsc --noEmit)
```

[`transfer.integration.test.ts`](../server/src/tenancy/transfer.integration.test.ts)
yalnızca `TRANSFER_TEST_DATABASE_URL` tanımlandığında çalışır. Bu değer üretim
veritabanı değil, şema oluşturma ve silme yetkisi verilmiş **yalıtılmış bir test
veritabanı** olmalıdır. Gerçek Traefik testi Docker gerektirir:
`python3 deploy/dokploy/verify-axamaz-routing.py`.

Sonraki ajanlar aynı dosyalardaki başka sohbetlerin değişikliklerini ezmemeli;
önce `git status --short` ile mevcut çalışmayı kontrol etmelidir. `.env`, şifre,
token, özel anahtar veya üretim yedeklerini belgelere, Git'e ya da sohbetlere
kopyalamayın. `main` dalına gönderim canlı dağıtımı tetikleyebilir.
