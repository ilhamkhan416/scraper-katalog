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

  // Tangkap data produk dari API internal Klik Indomaret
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

  console.log(`Membuka halaman 1: ${targetUrl}`);
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(4000);
  await page.keyboard.press('Escape').catch(() => {});

  for (let currentPage = 1; currentPage <= maxPages; currentPage++) {
    const beforeCount = productMap.size;

    // Auto-scroll perlahan agar semua produk dan tombol pagination di bawah muncul
    await page.evaluate(async () => {
      for (let i = 0; i < document.body.scrollHeight; i += 350) {
        window.scrollTo(0, i);
        await new Promise((r) => setTimeout(r, 300));
      }
    });

    await page.waitForTimeout(2500);

    // Cadangan ambil dari DOM jika belum tertangkap API
    const domItems = await page.evaluate(() => {
      const results = [];
      document.querySelectorAll('img').forEach((img) => {
        let src = img.currentSrc || img.getAttribute('data-src') || img.getAttribute('src') || '';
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
    console.log(`Halaman ${currentPage}: selesai (Total terkumpul: ${productMap.size})`);

    if (currentPage === maxPages) break;

    // Cari & klik tombol angka halaman berikutnya (misal "2", "3", dst.) atau tombol Next
    const nextPageNum = (currentPage + 1).toString();
    const clicked = await page.evaluate((nextNum) => {
      const candidates = Array.from(document.querySelectorAll('button, a, li'));
      // 1. Cari tombol dengan teks persis angka halaman berikutnya
      const numBtn = candidates.find((el) => el.innerText && el.innerText.trim() === nextNum && el.offsetParent !== null);
      if (numBtn) {
        numBtn.click();
        return true;
      }
      // 2. Cari tombol next/selanjutnya
      const nextBtn = candidates.find((el) => {
        const label = (el.getAttribute('aria-label') || el.innerText || '').toLowerCase();
        return (label.includes('next') || label.includes('selanjutnya') || label === '>') && !el.disabled && el.offsetParent !== null;
      });
      if (nextBtn) {
        nextBtn.click();
        return true;
      }
      return false;
    }, nextPageNum);

    if (!clicked) {
      console.log(`Tombol halaman ${nextPageNum} tidak ditemukan, semua halaman sudah diambil.`);
      break;
    }

    console.log(`Pindah ke halaman ${nextPageNum}...`);
    await page.waitForTimeout(4000);
  }

  const finalResults = Array.from(productMap.values());
  fs.writeFileSync('katalog-gambar.json', JSON.stringify(finalResults, null, 2));
  console.log(`Selesai! Total ${finalResults.length} produk tersimpan ke katalog-gambar.json`);

  await browser.close();
})();
