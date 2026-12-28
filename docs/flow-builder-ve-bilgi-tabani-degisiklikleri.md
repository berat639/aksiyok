# Bilgi Tabanı ve Akış Tasarımcısı (FlowBuilder) Değişiklik Dokümanı

**Tarih:** 2026-12-24  
**Kapsam:** Bilgi Tabanı sekmesi, Akış Tasarımcısı (`FlowBuilder`), Canlı Test simülatörü, çizgi bazlı konuşma modu, WhatsApp görsel okuma aksiyonu ve akış motoru/doğrulama sadeleştirmesi.

---

## 1. Özet

Bu güncelleme paketi ile:
- **WhatsApp görselden yazı okuma ve dinamik tabloda arama** (görsel saklamadan, yalnızca bellek içi işlem) mevcut `İşlem Yap` ve `Koşul` düğümlerine entegre edildi.
- Eski global *Senaryo Modu (`legacy / observe / active`)* yerine **çizgi bazlı `Serbest / Sıkı` konuşma modu** getirildi.
- Çalışmayan/ölü işlemler, tekrarlayan butonlar, teknik prompt sekmesi, `Özel Alan` kod adı girişi ve sektöre kilitli (`hasta`) kalıntılar temizlendi.
- Bilgi Tabanı sekmesinde kaydedilmemiş akış değişiklikleri için kanal değişim koruması eklendi ve `Tam Adres Tarifi` kartı doğrudan `İşlem Yap → Konum Bilgisi Gönder` sağ paneline taşındı.

> **Bilinçli olarak korunan davranış:** Üst çubuktaki `Temizle` (`handleClearFlow`) butonunun mevcut çalışma biçimine dokunulmamıştır.

---

## 2. Kaldırılan ve Sadeleştirilen Öğeler

| Alan | Kaldırılan / Değiştirilen Öğe | Neden |
|---|---|---|
| **Akış Motoru & Ayarlar** | `observe` (*Deneme ve Gözlem Modu*) ve `VoiceAiSettings` içindeki eski *Senaryo Modu* kartları | Zaten sağ panelde canlı simülatör bulunduğu için 3. mod gereksizdi; çizgi bazlı `Serbest / Sıkı` sistemine geçildi. Eski veritabanı kayıtlarında `'observe'` kalmışsa sessizce `'legacy'` olarak normalize edilir. |
| **FlowBuilder Üst Çubuk & Kanal Sekmeleri** | Salt-okunur `Senaryo Modu` rozeti, tekrarlayan `🧪 Akışı Test Et` butonu, yinelenen `Akış Tasarımcısı` başlığı, kanal rozeti (`Santral (Gelen Arama)` vb.), `Akış Geçerli` durum rozeti, emoji-ikon karışımı ve ikinci satıra taşan araç çubuğu | Üst başlıkta kısa kanal sekmeleri (`Gelen Arama / Giden Arama / Web Asistanı / WhatsApp`) ve `lucide-react` ikonları tek satıra sığdırıldı; araç çubuğu tüm asistanlarda rozetsiz olarak sol tuval araçları (`Geri/İleri`, `Hizala`, sabit genişlikli `Hazır Şablon Yükle…`, `Temizle`, `Tam Ekran` ikon butonu) ve sağ aksiyonlar (açık mavi `Sohbetle Tasarla`, tek birincil mavi `Değişiklikleri Kaydet`) şeklinde düzenlendi (gerçek hata/uyarılar altındaki `Kontrol Listesi` bandında gösterilmeye devam eder). |
| **FlowBuilder Sağ Panel** | `📋 Yapay Zeka Talimatı` 3. sekmesi ve `buildPromptPreview` | Son kullanıcıya ham teknik prompt dökümü yerine sade `⚙️ Özellikler` ve `🧪 Canlı Test` sekmeleri bırakıldı. |
| **Bilgi Al (Soru)** | `✍️ Özel Alan` sekmesi, teknik kod adı girişi (`tc_kimlik, ozel_not`), manuel `Veri Tipi ve Doğrulama` / `Seçenekler` alanları ve tuval düğümü içindeki girdi kutusu görünümlü soru metni çerçevesi | Özel alanlar `Koşul` düğümünde seçilemiyordu ve teknik kod adı istiyordu; tip ve seçenekler doğrudan seçilen veri tablosu sütunundan (`mapDynamicColumnToFlowField`) otomatik gelir. Tuvaldeki `Bilgi Al` düğümü yalnızca alan başlığı ve varsa `zorunlu` / tip rozetleriyle sadeleştirildi; soru metni sağ Özellikler panelinden düzenlenir ve düğüm üzerine gelince ipucu olarak görünür. |
| **İşlem Yap (Aksiyonlar)** | Ölü aksiyonlar (`send_sms`, `switch_prompt`, `set_variable`, `wait_reprompt`, Web'de `end_call`), tetiklenmeyen 3 olay (`on_silence`, `on_no_match`, `on_call_end`) ve ayrı `+ Konum bilgisi gönder` araç çubuğu butonu | Arka planda gerçekte çalışmayan seçenekler kaldırıldı (eski kayıtlı akışlarda varsa `(eski)` etiketiyle bozulmadan okunur); konum gönderme seçeneği `+ İşlem Yap` içine alındı. |
| **Düğüm `ⓘ` Rozeti** | Hover'da `/api/admin/flow/explain-node` arka uç AI isteği | Yerel Türkçe yol özeti anında hazır olduğu için gereksiz ağ gecikmesi ve token tüketimi kaldırıldı. |
| **Canlı Test (Simülatör)** | WhatsApp kanalında `🎙️ Sesli` test sekmesi; WhatsApp/Web ve tetikleyicisiz akışlarda `⚡ Global Anahtar Kelime Tetikleyici Testi` kutusu | Yalnızca kanala ve akış içeriğine gerçekten uyan test kontrolleri gösterilir. |
| **Bilgi Tabanı Sekmesi** | Akışın hemen üstündeki tekrarlayan kanal açıklama bandı (`flowNotice`), metinlerdeki klinik `"hasta"` kalıntıları ve tüm **Kategori Yönetimi** arayüzü (`⚙️ Kategori Yönetimi` kartı, `+ Kategori Ekle` modalı, kategori filtre çipleri, liste sütunu ve belge içi kategori seçicisi) | Kanal bilgisi zaten üstte seçiliydi; metinler çok sektörlü platform diliyle (`müşteri / kişi`) hizalandı. RAG vektör araması kategoriye göre filtreleme yapmadığı için ayrı kategori yönetimi kaldırıldı (yeni belgeler arka planda otomatik `genel` kaydedilir, `musteri` gizlilik koruması korunur). |

---

## 3. Eklenen ve Taşınan Özellikler

### 3.1. Çizgi Bazlı `Serbest / Sıkı` Konuşma Modu
- **Görsel Dil (`lucide-react`):**
  - **Serbest (`free`, varsayılan):** Noktalı çizgi + ortasında yalnızca tıklanabilir `MessageCircle` ikonu (`Serbest` metni yalnızca sağ Özellikler panelinde yer alır).
  - **Sıkı (`strict`):** Kalın düz çizgi + ortasında yalnızca tıklanabilir `Target` ikonu (`Sıkı` metni yalnızca sağ Özellikler panelinde yer alır).
  - **Koşul Okları (`Evet / Hayır`):** Çizgi üstünde yalnızca `✓ Evet` / `✕ Hayır` metni ve yanında mod ikonu (`MessageCircle` veya `Target`) görünür; `Serbest` / `Sıkı` yazısı çizgi üstünde gösterilmez.
- **Sağ Özellik Paneli:** Çizgiye veya rozete tıklayınca **Akış Modu** (`Serbest / Sıkı`) ve Sıkı modda **Kullanıcıyı Adımda Tutma Mesajı** (`strictMessage`) ayarlanır.
- **Motor & Prompt Derleyici:** Sıkı geçiş içeren akışlarda `FlowEngine` otomatik devreye girer; hem `flowToPromptText` hem `FlowEngine` hem `FlowSimulator` hedef adımda sıkı talimatı ve kilitlenmeyi önleyen açık vazgeçme/ısrar çıkış kuralını uygular.

### 3.2. WhatsApp `Görselden Oku ve Tabloda Ara` + Canlı Görsel Testi
- **Mevcut `İşlem Yap` İçinde (`lookup_whatsapp_image`):** Hedef veri tablosu (`Tüm veri tabloları` veya belirli tablo), çoklu sütun seçimi (Clay/Neo çipler), kayıt bulunursa/bulunamazsa yanıt talimatı ve görsel okuma ipucu ayarlanır. Görseller hiçbir aşamada diske/DB'ye kaydedilmez.
- **Mevcut `Koşul` İçinde:** WhatsApp akışlarında **`📷 Görsel Okuma Sonucu`** grubu (*Eşleşen kayıt bulundu mu?*, *Yazı veya kod okunabildi mi?*, *Okunan yazı / kod*, *Eşleşen veri tablosu*) ve eşleşen satır sütunlarıyla dallanma yapılabilir.
- **Canlı Test (`📷 Görsel Gönderme Testi`):** WhatsApp akışında `Canlı Test` sekmesinde örnek kod/yazı girilerek (`simulatedImageText`) işletmenin gerçek veri tablolarında salt-okunur arama ve `Koşul` dallanması test edilebilir.

### 3.3. `Tam Adres Tarifi` Kartının Konum Aksiyonuna Taşınması
- `AddressDirectionsCard` akış tuvalinin tepesinden (`KnowledgeTab.tsx`) kaldırılarak `FlowBuilder` sağ panelinde **Konum Bilgisi Gönder** (`send_whatsapp_location`, `send_web_location`, `send_wa_location`) aksiyonu seçildiğinde `compact` modda görünecek şekilde konumlandırıldı.

### 3.4. Kaydedilmemiş Değişiklik Koruması (Kanal Değişimi Modalı)
- `FlowBuilder` `onDirtyChange` ile kaydedilmemiş değişiklik durumunu `KnowledgeTab` bileşenine bildirir.
- Kullanıcı değişiklikleri kaydetmeden başka bir kanala geçmek isterse (`VoiceAiSettings` veya `Konuşma Akışı Senaryoları` sekmesinden) `ConfirmModal` açılarak onay istenir.

### 3.5. Randevu Adımı Eksik Alan Sarı Uyarısı
- `save_appointment_pending` veya `randevuOlustur` aksiyonu içeren akışta `Tarih` ve/veya `Saat` soran `Bilgi Al` adımı yoksa hem istemci (`validateFlowClient`) hem sunucu (`validateActionPrerequisites` / `validateConversationFlow`) tarafından kaydetmeyi engellemeyen **sarı uyarı (`warning`)** üretilir.

---

## 4. Etkilenen Dosyalar

### Sunucu (`server/src`)
- `server/src/db/repositories/flows.ts` — `FlowEdge.flowMode`, `strictMessage`, `lookup_whatsapp_image`, prompt derleyici direktifleri
- `server/src/db/repositories/dynamic-tables.ts` — çoklu `columnIds` filtreli dinamik tablo araması
- `server/src/services/flow-engine.ts` — `observe` temizliği, per-edge `activeEdgePolicy`, `on_whatsapp_image` & `lookup_whatsapp_image` yürütmesi
- `server/src/services/flow-validation.ts` — `validateActionPrerequisites` (randevu eksik tarih/saat sarı uyarısı), global tetikleyici erişilebilirlik taraması
- `server/src/services/flow-simulator.ts` — çizgi modu log/talimatı ve `simulatedImageText` salt-okunur görsel testi
- `server/src/services/flow-builder-ai.ts` — ölü aksiyon/olay temizliği, `lookup_whatsapp_image` desteği
- `server/src/services/voice-settings.ts` & `server/src/index.ts` — `observe` normalizasyonu, sıkı çizgili akışlarda otomatik motor etkinleştirme
- `server/src/services/assistant-config.ts` — sıkı çizgili akışlarda akış motoru uyumu
- `server/src/services/whatsapp-image-pipeline.ts`, `image-table-matcher.ts`, `image-understanding.ts`, `whatsapp-media.ts`, `whatsapp-conversation.ts`, `whatsapp-dynamic-links.ts`, `server/src/api/whatsapp.ts`, `server/src/integrations/whatsapp.ts` — bellek içi görsel okuma ve dinamik tablo eşleştirme hattı

### İstemci (`client`)
- `client/app/admin/components/FlowBuilder.tsx`, `flow/FlowToolbar.module.css`, `flow/FlowAiChatBox.tsx` — tek satırlık 3 bölgeli üst araç çubuğu ve Lucide ikon birliği, özel `FlowTransitionEdge` (`Serbest / Sıkı`), sağ panel temizliği (`Özel Alan`, `Veri Tipi`, `Yapay Zeka Talimatı` ve çift Test butonu kaldırıldı), WhatsApp görsel testi, konum panelinde `AddressDirectionsCard`, randevu sarı uyarısı, `onDirtyChange`
- `client/app/admin/components/KnowledgeTab.tsx`, `knowledge/KnowledgeDocList.tsx`, `knowledge/KnowledgeDocPreview.tsx`, `knowledge/KnowledgeTab.module.css` — kaydedilmemiş değişiklik modalı, tekrarlayan kanal bandı & `AddressDirectionsCard` çıkarılması, `"hasta"` metin temizliği ve kategori yönetimi arayüzünün tamamen kaldırılması
- `client/app/admin/components/knowledge/AddressDirectionsCard.tsx` — sağ panel için `compact` görünüm desteği
- `client/app/admin/components/flow/NodeInfoBadge.tsx` — hover AI isteği kaldırıldı, anlık yerel özet
- `client/app/admin/components/VoiceAiSettings.tsx` — eski *Senaryo Modu* kartları ve `'observe'` tipi kaldırıldı, WhatsApp görsel okuma ayarı eklendi
- `client/lib/flow-dynamic-fields.ts`, `client/lib/flow-path-summary.ts`, `client/lib/ui-glossary.ts` — WhatsApp görsel okuma sanal tablosu, Türkçe etiketler, parmak izi güncellemesi ve `"müşteri"` dili

---

## 5. İlerideki Genişletmeler İçin Mimari Notlar

1. **Veri Tabloları Mimarisi Değişirse:** `Bilgi Al (Soru)` düğümlerinin tablo sütunu → akış alanı/tipi dönüşümü tek bir adaptör fonksiyonda toplanmıştır: `mapDynamicColumnToFlowField` (`client/lib/flow-dynamic-fields.ts`). Yeni tablo yapısında yalnızca bu adaptörün güncellenmesi yeterlidir.
2. **Tüm `İşlem Yap` Adımlarına Hata / Kayıt Logu Ekleme:** Ön-kontrol ve uyarı mantığı `validateActionPrerequisites` (`server/src/services/flow-validation.ts`) içinde ayrıştırılmıştır; ileride çalışma zamanı hata/kayıt başarısızlığı logları da `FlowEngine` içindeki `ACTION` yürütme bloğu üzerinden tek merkezden eklenebilir.
