const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
const fs = require('fs');

chromium.use(stealth);

(async () => {
  const urls = [];
  for (let i = 1; i <= 10; i++) {
    const val = (process.env[`URL_${i}`] || '').trim();
    if (val && val.startsWith('http')) {
      urls.push(val);
    }
  }

  if (urls.length === 0) {
    console.error('Minimal isi Link Halaman 1!');
    process.exit(1);
  }

  const browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled'
    ]
  });

  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1366, height: 768 },
    locale: 'id-ID',
    timezoneId: 'Asia/Makassar'
  });

  const page = await context.newPage();
  const productMap = new Map();

  const isValidProductImage = (url) => {
    if (!url || !url.startsWith('http')) return false;
    const lower = url.toLowerCase();
    if (lower.endsWith('.svg') || lower.includes('data:image')) return false;
    if (/\/(banner|promo|category|categories|icon|logo|slider|ads|payment|bank)\//i.test(lower)) return false;
    return /\/(product|products|plu|item|goods)\//i.test(lower);
  };

  // Tangkap data produk dari API internal
  page.on('response', async (response) => {
    const contentType = response.headers()['content-type'] || '';
    if (contentType.includes('application/json')) {
      try {
        const json = await response.json();
        const extractFromObj = (obj) => {
          if (!obj || typeof obj !== 'object') return;
          if (Array.isArray(obj)) {
            obj.forEach(extractFromObj);
            return;
          }

          const keys = Object.keys(obj);
          const nameKey = keys.find((k) => /^(name|title|product_?name|nama|pluName)$/i.test(k));
          const imgKey = keys.find((k) => /^(image|img|thumbnail|photo|gambar|picture|imageUrl|productImage)$/i.test(k));
          const hasPriceOrPlu = keys.some((k) => /(price|harga|plu|sku|finalPrice|sellingPrice)/i.test(k));

          if (nameKey && imgKey && hasPriceOrPlu && typeof obj[nameKey] === 'string' && typeof obj[imgKey] === 'string') {
            const imgUrl = obj[imgKey].trim();
            const prodName = obj[nameKey].trim();
            if (isValidProductImage(imgUrl) && prodName.length >= 4 && !productMap.has(imgUrl)) {
              productMap.set(imgUrl, {
                nama: prodName,
                gambar: imgUrl
              });
            }
          }
          Object.values(obj).forEach(extractFromObj);
        };
        extractFromObj(json);
      } catch (e) {}
    }
  });

  for (let i = 0; i < urls.length; i++) {
    const currentUrl = urls[i];
    console.log(`\n[${i + 1}/${urls.length}] Membuka kategori: ${currentUrl}`);
    await page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.keyboard.press('Escape').catch(() => {});

    // Otomatis telusuri hingga 10 halaman pagination di dalam kategori ini
    for (let pageNum = 1; pageNum <= 10; pageNum++) {
      const beforeCount = productMap.size;

      // Scroll ke bawah agar semua produk & tombol pagination di bawah terlihat
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 350) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 250));
        }
      });
      await page.waitForTimeout(2000);

      // Cadangan ekstrak dari DOM
      const domItems = await page.evaluate(() => {
        const results = [];
        document.querySelectorAll('a[href*="/product/"], [class*="product-card"], [class*="product-item"]').forEach((card) => {
          const text = card.innerText || '';
          if (!/Rp\s?[\d.,]+/i.test(text)) return;

          const img = card.querySelector('img');
          if (!img) return;

          const src = img.currentSrc || img.getAttribute('data-src') || img.getAttribute('src') || '';
          if (!src || !src.startsWith('http') || src.toLowerCase().endsWith('.svg')) return;

          let nama = (img.getAttribute('alt') || img.getAttribute('title') || '').trim();
          if (!nama || nama.length < 4) {
            const titleEl = card.querySelector('h1, h2, h3, h4, [class*="title"], [class*="name"]');
            if (titleEl) nama = titleEl.innerText.trim();
          }

          if (nama && nama.length >= 4) {
            results.push({ nama: nama.replace(/\s+/g, ' '), gambar: src });
          }
        });
        return results;
      });

      domItems.forEach((item) => {
        if (!productMap.has(item.gambar)) {
          productMap.set(item.gambar, item);
        }
      });

      const added = productMap.size - beforeCount;
      console.log(`  -> Halaman ${pageNum}: +${added} produk bersih (Total: ${productMap.size})`);

      // Klik tombol angka halaman berikutnya (misal "2", "3", dst.) di bagian bawah halaman
      const nextNum = (pageNum + 1).toString();
      const hasNext = await page.evaluate((targetPage) => {
        // Cari semua elemen clickable di area pagination bawah
        const elements = Array.from(document.querySelectorAll('button, a, li, span, div'));
        const btn = elements.find((el) => {
          if (el.children.length > 0) return false;
          const txt = (el.innerText || '').trim();
          const rect = el.getBoundingClientRect();
          // Pastikan elemen terlihat & berada di area pagination (bukan angka harga/berat)
          return txt === targetPage && rect.width > 15 && rect.width < 80 && rect.height > 15 && rect.height < 80;
        });

        if (btn) {
          btn.scrollIntoView({ behavior: 'instant', block: 'center' });
          btn.click();
          return true;
        }
        return false;
      }, nextNum);

      if (!hasNext) {
        console.log(`  -> Sudah sampai halaman terakhir kategori ini.`);
        break;
      }

      await page.waitForTimeout(3500);
    }
  }

  const finalResults = Array.from(productMap.values());
  fs.writeFileSync('katalog-gambar.json', JSON.stringify(finalResults, null, 2));
  console.log(`\nSelesai! Total ${finalResults.length} produk bersih tersimpan ke katalog-gambar.json`);

  await browser.close();
})();
