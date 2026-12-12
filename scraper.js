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

  // Fungsi validasi ketat: pastikan URL adalah foto produk (bukan banner/ikon/kategori)
  const isValidProductImage = (url) => {
    if (!url || !url.startsWith('http')) return false;
    const lower = url.toLowerCase();
    // Tolak format vektor/ikon & folder non-produk
    if (lower.endsWith('.svg') || lower.includes('data:image')) return false;
    if (/\/(banner|promo|category|categories|icon|logo|slider|ads|payment|bank)\//i.test(lower)) return false;
    // Prioritaskan URL yang memang dari direktori gambar produk CDN
    return /\/(product|products|plu|item|goods)\//i.test(lower);
  };

  // 1. Tangkap data produk dari API internal (hanya objek yang punya harga & PLU/SKU)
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
          // Pastikan objek API memiliki atribut harga/PLU sebagai ciri khas data produk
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
    const beforeCount = productMap.size;

    console.log(`[${i + 1}/${urls.length}] Membuka: ${currentUrl}`);
    await page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.keyboard.press('Escape').catch(() => {});

    // Auto-scroll perlahan agar gambar produk lazy-load muncul
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 350) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 300));
      }
    });

    await page.waitForTimeout(2500);

    // 2. Cadangan DOM: Hanya ambil kartu yang mengandung harga "Rp" & link produk
    const domItems = await page.evaluate(() => {
      const results = [];
      document.querySelectorAll('a[href*="/product/"], [class*="product-card"], [class*="product-item"]').forEach((card) => {
        const text = card.innerText || '';
        // Wajib ada tulisan "Rp" di dalam kartu agar banner/kategori tidak ikut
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
    console.log(`Link ke-${i + 1}: +${added} produk bersih (Total sementara: ${productMap.size})`);
  }

  const finalResults = Array.from(productMap.values());
  fs.writeFileSync('katalog-gambar.json', JSON.stringify(finalResults, null, 2));
  console.log(`Selesai! Total ${finalResults.length} produk bersih tersimpan ke katalog-gambar.json`);

  await browser.close();
})();
