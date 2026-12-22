# İşletme WhatsApp hattını bağlama

1. İşletme yöneticisi panelde **Entegrasyonlar → WhatsApp’ı bağla** düğmesini açar.
2. Telefonda **WhatsApp → Bağlı cihazlar → Cihaz bağla** yolunu izleyip karekodu okutur. Süresi dolan kod aynı panelden yenilenebilir.
3. Bağlanan numara doğrulandığında panel **WhatsApp bağlı** durumunu gösterir. İlk eşleşmede gönderimler ve asistan yanıtları açılır. Yönetici daha sonra otomatik yanıtları duraklatabilir.

**Bilgi Tabanı → WhatsApp Asistanı** yalnızca işletmenin kendi bağlantısını kullanır. Hat bağlı değilken uyarı görünür, akış alanı boş ve düzenleme kapalıdır. Yeniden bağlanınca işletmenin kayıtlı akışı geri gelir.

## Sunucu ayarları

Dokploy’da **Axamaz → panel** dağıtımı mevcut Evolution servisine ortak Docker ağı üzerinden erişir. Her işletmenin ayrı oturumu ve ayrı bildirim doğrulama anahtarı vardır.

| Ayar | Kullanım |
|---|---|
| `EVOLUTION_API_URL` | İç ağdaki Evolution adresi. Varsayılan `http://voiceai-evolution:8080`. |
| `EVOLUTION_API_KEY` | Dokploy’da saklanan Evolution servis anahtarı. |
| `EVOLUTION_WEBHOOK_BASE_URL` | Evolution’ın mesaj ve bağlantı olaylarını ilettiği backend. Varsayılan `http://axamaz-api:3001`. |
