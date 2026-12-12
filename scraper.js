const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
const fs = require('fs');

chromium.use(stealth);

(async () => {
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
  const apiProducts = [];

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
          const nameKey = Object.keys(obj).find((k) => /^(name|title|product_?name|nama)$/i.test(k));
          const imgKey = Object.keys(obj).find((k) => /(image|img|thumbnail|photo|gambar|picture)/i.test(k));

          if (nameKey && imgKey && typeof obj[nameKey] === 'string' && typeof obj[imgKey] === 'string') {
            if (obj[imgKey].startsWith('http')) {
              apiProducts.push({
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

  // GANTI LINK DI BAWAH INI DENGAN LINK KATALOG TARGET
  await page.goto('https://contoh-web-belanja.com/katalog', {
    waitUntil: 'domcontentloaded',
    timeout: 60000
  });

  await page.waitForTimeout(5000);

  await page.evaluate(async () => {
    for (let i = 0; i < document.body.scrollHeight; i += 350) {
      window.scrollTo(0, i);
      await new Promise((r) => setTimeout(r, 400));
    }
  });

  await page.waitForTimeout(3000);

  const domProducts = await page.evaluate(() => {
    const results = [];
    const seen = new Set();

    document.querySelectorAll('img').forEach((img) => {
      let src = '';
      if (img.srcset) {
        const candidates = img.srcset.split(',').map((s) => s.trim().split(' ')[0]);
        src = candidates[candidates.length - 1];
      }
      src = src || img.currentSrc || img.getAttribute('data-src') || img.getAttribute('src');

      if (!src || !src.startsWith('http') || seen.has(src)) return;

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
        seen.add(src);
        results.push({
          nama: nama.replace(/\s+/g, ' '),
          gambar: src
        });
      }
    });

    return results;
  });

  const finalMap = new Map();
  [...domProducts, ...apiProducts].forEach((item) => {
    if (!finalMap.has(item.gambar)) {
      finalMap.set(item.gambar, item);
    }
  });

  const finalResults = Array.from(finalMap.values());

  if (finalResults.length === 0) {
    await page.screenshot({ path: 'debug.png', fullPage: true });
  }

  fs.writeFileSync('katalog-gambar.json', JSON.stringify(finalResults, null, 2));
  console.log(`Selesai! Total ${finalResults.length} produk tersimpan.`);

  await browser.close();
})();
