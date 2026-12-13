const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
const fs = require('fs');
const path = require('path');

chromium.use(stealth);

// Hapus file debug sementara agar selalu terganti dengan versi terbaru
['debug.png', 'debug-lokasi.png', 'debug-lokasi.jpg'].forEach((file) => {
  if (fs.existsSync(file)) fs.unlinkSync(file);
});

function getNextOutputFile() {
  const dir = 'hasil';
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const existing = fs
    .readdirSync(dir)
    .map((f) => f.match(/^(\d+)\.json$/))
    .filter(Boolean)
    .map((m) => parseInt(m[1], 10));

  const nextNum = existing.length > 0 ? Math.max(...existing) + 1 : 1;
  return path.join(dir, `${nextNum}.json`);
}

function formatCategoryFromUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const keyword = (parsed.searchParams.get('keyword') || '').toLowerCase();
    if (keyword) {
      // Kelompokkan otomatis merek-merek rokok ke dalam kategori "Rokok"
      const cigaretteKeywords = [
        'rokok', 'sampoerna', 'djarum', 'gudang garam', 'surya', 'marlboro',
        'camel', 'esse', 'dunhill', 'dji sam soe', 'clas mild', 'la bold',
        'la lights', 'magnum', 'juara', 'bentoel', 'country', 'twizz', 'evolution'
      ];
      if (cigaretteKeywords.some((c) => keyword.includes(c))) {
        return 'Rokok';
      }
      return keyword
        .replace(/[-_+]+/g, ' ')
        .trim()
        .replace(/\b\w/g, (char) => char.toUpperCase());
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    const lastSegment = segments[segments.length - 1] || 'Umum';
    return lastSegment
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase());
  } catch (e) {
    return 'Umum';
  }
}

function extractProductKey(imgUrl) {
  const match = imgUrl.match(/\/(\d{6,10})(?:[_.-])/);
  return match ? match[1] : imgUrl.split('?')[0];
}

function findPriceDeep(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 3) return 0;
  const priorityKeys = ['finalPrice', 'sellingPrice', 'discountPrice', 'promoPrice', 'hargaPromo', 'netPrice', 'price', 'harga', 'normalPrice', 'basePrice'];
  for (const key of priorityKeys) {
    const matchedKey = Object.keys(obj).find((k) => k.toLowerCase() === key.toLowerCase());
    if (matchedKey !== undefined) {
      const val = obj[matchedKey];
      if (typeof val === 'number' && val >= 100) return Math.round(val);
      if (typeof val === 'string') {
        const digits = val.replace(/[^\d]/g, '');
        if (digits && parseInt(digits, 10) >= 100) return parseInt(digits, 10);
      }
      if (typeof val === 'object' && val !== null) {
        const nested = findPriceDeep(val, depth + 1);
        if (nested > 0) return nested;
      }
    }
  }
  return 0;
}

async function handleAgeVerification(page, waitMs = 4000) {
  try {
    const agreeBtn = page.locator('button:has-text("Setuju dan Lanjutkan"), text=/Setuju dan Lanjutkan/i').first();
    if (await agreeBtn.isVisible({ timeout: waitMs })) {
      await agreeBtn.click({ force: true });
      console.log('Popup usia 21+ disetujui ("Setuju dan Lanjutkan" diklik).');
      await page.waitForTimeout(3000);
      return true;
    }
  } catch (e) {}
  return false;
}

async function waitForProductsLoaded(page, maxWaitMs = 15000) {
  try {
    await page.waitForFunction(
      () => /Rp\s?[\d.]+/.test(document.body.innerText || ''),
      { timeout: maxWaitMs }
    );
    await page.waitForTimeout(1500);
    return true;
  } catch (e) {
    return false;
  }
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

  const outputFile = getNextOutputFile();
  console.log(`Target penyimpanan run ini: ${outputFile}`);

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
    timezoneId: 'Asia/Makassar',
    geolocation: { latitude: -8.5833, longitude: 116.1167 },
    permissions: ['geolocation']
  });

  const page = await context.newPage();
  const productMap = new Map();
  let activeCategory = 'Umum';
  let isReadyToCollect = false;

  const isValidProductImage = (url) => {
    if (!url || !url.startsWith('http')) return false;
    const lower = url.toLowerCase();
    if (lower.endsWith('.svg') || lower.includes('data:image')) return false;
    if (/\/(banner|promo|category|categories|icon|logo|slider|ads|payment|bank)\//i.test(lower)) return false;
    return /\/(product|products|plu|item|goods)\//i.test(lower);
  };

  page.on('response', async (response) => {
    if (!isReadyToCollect) return;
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
            const prodPrice = findPriceDeep(obj);

            if (isValidProductImage(imgUrl) && prodName.length >= 4) {
              const key = extractProductKey(imgUrl);
              if (!productMap.has(key)) {
                productMap.set(key, {
                  nama: prodName,
                  harga: prodPrice,
                  gambar: imgUrl,
                  kategori: activeCategory
                });
              } else {
                productMap.get(key).nama = prodName;
                if (prodPrice > 0) productMap.get(key).harga = prodPrice;
              }
            }
          }
          Object.values(obj).forEach(extractFromObj);
        };
        extractFromObj(json);
      } catch (e) {}
    }
  });

  // TAHAP 1: Setting GPS Mataram
  console.log('Membuka Klik Indomaret untuk mengubah Area Jakarta -> GPS Mataram...');
  await page.goto('https://www.klikindomaret.com/xpress/category/makanan/buah-dessert', {
    waitUntil: 'domcontentloaded',
    timeout: 60000
  });
  await page.waitForTimeout(5000);

  try {
    const jakartaBtn = page.locator('text="Jakarta"').first();
    if (await jakartaBtn.isVisible({ timeout: 4000 })) {
      await jakartaBtn.click({ force: true });
      await page.waitForTimeout(2000);

      const pilihLokasiBtn = page.locator('text="Pilih Lokasi"').first();
      if (await pilihLokasiBtn.isVisible({ timeout: 3000 })) {
        await pilihLokasiBtn.click({ force: true });
        await page.waitForTimeout(2000);
      }

      const gpsBtn = page.locator('text="Gunakan lokasi saat ini"').first();
      if (await gpsBtn.isVisible({ timeout: 4000 })) {
        await gpsBtn.click({ force: true });
        console.log('Lokasi GPS Mataram aktif! Menunggu reload area...');
        await page.waitForTimeout(5000);
      }
    }
  } catch (e) {
    console.log('Info lokasi GPS:', e.message);
  }

  isReadyToCollect = true;

  // TAHAP 2: Ambil semua kategori / halaman pencarian
  for (let i = 0; i < urls.length; i++) {
    const currentUrl = urls[i];
    activeCategory = formatCategoryFromUrl(currentUrl);

    console.log(`\n[${i + 1}/${urls.length}] Membuka "${activeCategory}": ${currentUrl}`);
    await page.goto(currentUrl, {
      waitUntil: 'domcontentloaded',
      referer: 'https://www.google.com/',
      timeout: 60000
    });
    await page.waitForTimeout(3000);

    await handleAgeVerification(page, 4000);
    await waitForProductsLoaded(page, 15000);

    if (i === 0) {
      await page.screenshot({ path: 'debug-lokasi.png' });
    }

    const pageHeading = await page.evaluate(() => {
      const h1 = document.querySelector('h1');
      return h1 ? h1.innerText.trim() : '';
    });
    if (pageHeading && pageHeading.length > 2 && pageHeading.length < 50 && !/hasil pencarian/i.test(pageHeading) && activeCategory !== 'Rokok') {
      activeCategory = pageHeading;
    }

    for (let pageNum = 1; pageNum <= 15; pageNum++) {
      const beforeCount = productMap.size;

      await handleAgeVerification(page, 1000);
      await waitForProductsLoaded(page, 10000);

      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 350) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 250));
        }
      });
      await page.waitForTimeout(2000);

      const domItems = await page.evaluate((catName) => {
        const results = [];
        document.querySelectorAll('img').forEach((img) => {
          const src = img.currentSrc || img.getAttribute('data-src') || img.getAttribute('src') || '';
          if (!src || !src.startsWith('http') || src.toLowerCase().endsWith('.svg')) return;
          if (!/\/(product|products|plu|item|goods)\//i.test(src.toLowerCase())) return;

          let card = img.parentElement;
          let depth = 0;
          while (card && depth < 6 && !/Rp\s?[\d.]+/i.test(card.innerText || '')) {
            card = card.parentElement;
            depth++;
          }

          if (!card || !/Rp\s?[\d.]+/i.test(card.innerText || '')) return;

          const text = card.innerText || '';
          const priceMatches = text.match(/Rp\s?([\d.]+)/gi);
          if (!priceMatches || priceMatches.length === 0) return;

          const lastPriceStr = priceMatches[priceMatches.length - 1];
          const digits = lastPriceStr.replace(/[^\d]/g, '');
          const harga = digits ? parseInt(digits, 10) : 0;

          let nama = (img.getAttribute('alt') || img.getAttribute('title') || '').trim();
          if (!nama || nama.length < 4) {
            const lines = text
              .split('\n')
              .map((l) => l.trim())
              .filter((l) => l.length >= 4 && !/^Rp/i.test(l) && !/^\d+%$/.test(l) && !/^(beli|tambah|\+ keranjang)$/i.test(l));
            if (lines.length > 0) nama = lines[0];
          }

          if (nama && nama.length >= 4 && harga > 0) {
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
        const key = extractProductKey(item.gambar);
        if (!productMap.has(key)) {
          productMap.set(key, item);
        } else if (item.harga > 0) {
          productMap.get(key).harga = item.harga;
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
        console.log(`  -> Sudah sampai halaman terakhir.`);
        break;
      }

      await page.waitForTimeout(3500);
    }
  }

  const finalResults = Array.from(productMap.values());
  fs.writeFileSync(outputFile, JSON.stringify(finalResults, null, 2));
  console.log(`\nSelesai! Total ${finalResults.length} produk tersimpan ke ${outputFile}`);

  await browser.close();
})();
