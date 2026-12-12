const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
const fs = require('fs');

chromium.use(stealth);

// Helper mengubah slug URL menjadi nama kategori rapi (misal "produk-tepung" -> "Produk Tepung")
function formatCategoryFromUrl(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname;
    const segments = pathname.split('/').filter(Boolean);
    const lastSegment = segments[segments.length - 1] || 'Umum';
    return lastSegment
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase());
  } catch (e) {
    return 'Umum';
  }
}

// Helper membersihkan teks harga menjadi angka (misal "Rp 6.500" -> 6500)
function parsePrice(val) {
  if (typeof val === 'number') return Math.round(val);
  if (typeof val === 'string') {
    const digits = val.replace(/[^\d]/g, '');
    return digits ? parseInt(digits, 10) : 0;
  }
  return 0;
}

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
  let activeCategory = 'Umum';

  const isValidProductImage = (url) => {
    if (!url || !url.startsWith('http')) return false;
    const lower = url.toLowerCase();
    if (lower.endsWith('.svg') || lower.includes('data:image')) return false;
    if (/\/(banner|promo|category|categories|icon|logo|slider|ads|payment|bank)\//i.test(lower)) return false;
    return /\/(product|products|plu|item|goods)\//i.test(lower);
  };

  // 1. Tangkap data produk (nama, harga, gambar, kategori) dari API internal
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
          // Prioritaskan harga promo/jual akhir jika ada
          const priceKey =
            keys.find((k) => /^(finalPrice|sellingPrice|discountPrice|promoPrice|hargaPromo|netPrice)$/i.test(k)) ||
            keys.find((k) => /^(price|harga|normalPrice|basePrice)$/i.test(k));

          if (nameKey && imgKey && priceKey && typeof obj[nameKey] === 'string' && typeof obj[imgKey] === 'string') {
            const imgUrl = obj[imgKey].trim();
            const prodName = obj[nameKey].trim();
            const prodPrice = parsePrice(obj[priceKey]);

            if (isValidProductImage(imgUrl) && prodName.length >= 4 && prodPrice > 0) {
              if (!productMap.has(imgUrl)) {
                productMap.set(imgUrl, {
                  nama: prodName,
                  harga: prodPrice,
                  gambar: imgUrl,
                  kategori: activeCategory
                });
              }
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
    activeCategory = formatCategoryFromUrl(currentUrl);

    console.log(`\n[${i + 1}/${urls.length}] Membuka kategori "${activeCategory}": ${currentUrl}`);
    await page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.keyboard.press('Escape').catch(() => {});

    // Coba ambil judul kategori asli dari halaman (h1) jika tersedia
    const pageHeading = await page.evaluate(() => {
      const h1 = document.querySelector('h1');
      return h1 ? h1.innerText.trim() : '';
    });
    if (pageHeading && pageHeading.length > 2 && pageHeading.length < 50) {
      activeCategory = pageHeading;
    }

    for (let pageNum = 1; pageNum <= 10; pageNum++) {
      const beforeCount = productMap.size;

      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 350) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 250));
        }
      });
      await page.waitForTimeout(2000);

      // 2. Cadangan ekstrak dari DOM jika belum tertangkap API
      const domItems = await page.evaluate((catName) => {
        const results = [];
        document.querySelectorAll('a[href*="/product/"], [class*="product-card"], [class*="product-item"]').forEach((card) => {
          const text = card.innerText || '';
          const priceMatches = text.match(/Rp\s?([\d.]+)/gi);
          if (!priceMatches || priceMatches.length === 0) return;

          // Jika ada 2 harga (harga coret & harga diskon), ambil harga terakhir (harga jual aktif)
          const lastPriceStr = priceMatches[priceMatches.length - 1];
          const digits = lastPriceStr.replace(/[^\d]/g, '');
          const harga = digits ? parseInt(digits, 10) : 0;
          if (!harga) return;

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
            results.push({
              nama: nama.replace(/\s+/g, ' '),
              harga,
              gambar: src,
              kategori: catName
            });
          }
        });
        return results;
      }, activeCategory);

      domItems.forEach((item) => {
        if (!productMap.has(item.gambar)) {
          productMap.set(item.gambar, item);
        }
      });

      const added = productMap.size - beforeCount;
      console.log(`  -> Halaman ${pageNum}: +${added} produk bersih (Total: ${productMap.size})`);

      const nextNum = (pageNum + 1).toString();
      const hasNext = await page.evaluate((targetPage) => {
        const elements = Array.from(document.querySelectorAll('button, a, li, span, div'));
        const btn = elements.find((el) => {
          if (el.children.length > 0) return false;
          const txt = (el.innerText || '').trim();
          const rect = el.getBoundingClientRect();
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
