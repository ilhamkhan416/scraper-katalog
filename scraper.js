const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
const fs = require('fs');

chromium.use(stealth);

(async () => {
  const targetUrl = process.env.TARGET_URL;
  const maxPages = parseInt(process.env.MAX_PAGES || '5', 10);

  if (!targetUrl) {
    console.error('URL target belum diisi!');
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

  // Tangkap data produk dari API internal web jika ada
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
          const nameKey = Object.keys(obj).find((k) => /^(name|title|product_?name|nama|pluName)$/i.test(k));
          const imgKey = Object.keys(obj).find((k) => /(image|img|thumbnail|photo|gambar|picture|imageUrl)/i.test(k));

          if (nameKey && imgKey && typeof obj[nameKey] === 'string' && typeof obj[imgKey] === 'string') {
            if (obj[imgKey].startsWith('http') && !productMap.has(obj[imgKey])) {
              productMap.set(obj[imgKey].trim(), {
                nama: obj[nameKey].trim(),
                gambar: obj[imgKey].trim()
              });
            }
          }
          Object.values(obj).forEach(extractFromObj);
        };
        extractFromObj(json);
      } catch (e) {}
    }
  });

  for (let currentPage = 1; currentPage <= maxPages; currentPage++) {
    const urlObj = new URL(targetUrl);
    urlObj.searchParams.set('page', currentPage.toString());
    const pageUrl = urlObj.toString();

    console.log(`Membuka halaman ${currentPage}: ${pageUrl}`);
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(4000);

    // Tutup popup lokasi/banner jika muncul
    await page.keyboard.press('Escape').catch(() => {});

    // Auto-scroll agar foto produk lazy-load muncul semua
    await page.evaluate(async () => {
      for (let i = 0; i < document.body.scrollHeight; i += 350) {
        window.scrollTo(0, i);
        await new Promise((r) => setTimeout(r, 300));
      }
    });

    await page.waitForTimeout(2500);

    // Ambil nama produk & gambar dari DOM
    const domItems = await page.evaluate(() => {
      const results = [];
      document.querySelectorAll('img').forEach((img) => {
        let src = '';
        if (img.srcset) {
          const candidates = img.srcset.split(',').map((s) => s.trim().split(' ')[0]);
          src = candidates[candidates.length - 1];
        }
        src = src || img.currentSrc || img.getAttribute('data-src') || img.getAttribute('src');

        if (!src || !src.startsWith('http')) return;
        const rect = img.getBoundingClientRect();
        if (rect.width > 0 && rect.width < 60) return;

        let nama = (img.getAttribute('alt') || img.getAttribute('title') || '').trim();
        if (!nama || nama.length < 3 || /^(image|gambar|banner|logo)$/i.test(nama)) {
          const card = img.closest('a, [class*="product"], [class*="item"], [class*="card"], li');
          if (card) {
            const titleEl = card.querySelector('h1, h2, h3, h4, [class*="title"], [class*="name"], p, span');
            if (titleEl) nama = titleEl.innerText.trim();
          }
        }

        if (nama && nama.length >= 3) {
          results.push({
            nama: nama.replace(/\s+/g, ' '),
            gambar: src
          });
        }
      });
      return results;
    });

    const beforeCount = productMap.size;
    domItems.forEach((item) => {
      if (!productMap.has(item.gambar)) {
        productMap.set(item.gambar, item);
      }
    });

    const added = productMap.size - beforeCount;
    console.log(`Halaman ${currentPage}: +${added} produk baru (Total: ${productMap.size})`);

    if (currentPage > 1 && added === 0) {
      console.log('Tidak ada produk tambahan di halaman ini, berhenti otomatis.');
      break;
    }
  }

  const finalResults = Array.from(productMap.values());

  if (finalResults.length === 0) {
    await page.screenshot({ path: 'debug.png', fullPage: true });
    console.log('Hasil kosong. Cek debug.png di repository.');
  }

  fs.writeFileSync('katalog-gambar.json', JSON.stringify(finalResults, null, 2));
  console.log(`Selesai! Total ${finalResults.length} produk tersimpan ke katalog-gambar.json`);

  await browser.close();
})();
