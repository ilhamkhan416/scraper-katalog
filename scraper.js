const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
const fs = require('fs');

chromium.use(stealth);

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

  // Set koordinat GPS & izin lokasi tepat di Mataram, Lombok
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

  const isValidProductImage = (url) => {
    if (!url || !url.startsWith('http')) return false;
    const lower = url.toLowerCase();
    if (lower.endsWith('.svg') || lower.includes('data:image')) return false;
    if (/\/(banner|promo|category|categories|icon|logo|slider|ads|payment|bank)\//i.test(lower)) return false;
    return /\/(product|products|plu|item|goods)\//i.test(lower);
  };

  // Tangkap nama lengkap (tanpa terpotong "...") & gambar dari API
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
            const prodPrice = findPriceDeep(obj);

            if (isValidProductImage(imgUrl) && prodName.length >= 4) {
              if (!productMap.has(imgUrl)) {
                productMap.set(imgUrl, {
                  nama: prodName,
                  harga: prodPrice,
                  gambar: imgUrl,
                  kategori: activeCategory
                });
              } else {
                // Pertahankan nama lengkap dari API
                productMap.get(imgUrl).nama = prodName;
              }
            }
          }
          Object.values(obj).forEach(extractFromObj);
        };
        extractFromObj(json);
      } catch (e) {}
    }
  });

  // Buka halaman pertama dulu untuk mengatur lokasi toko ke Mataram
  console.log('Mengatur lokasi toko ke Mataram...');
  await page.goto(urls[0], { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(4000);

  // Coba klik pemilih lokasi / alamat di header jika muncul & ketik Mataram
  try {
    const locTrigger = page.locator('text=/Kirim ke|Pilih Lokasi|Jakarta|Alamat/i').first();
    if (await locTrigger.isVisible({ timeout: 3000 })) {
      await locTrigger.click();
      await page.waitForTimeout(1500);
      const searchInput = page.locator('input[placeholder*="Cari"], input[placeholder*="lokasi"], input[placeholder*="kecamatan"], input[type="text"]').first();
      if (await searchInput.isVisible({ timeout: 3000 })) {
        await searchInput.fill('Mataram');
        await page.waitForTimeout(2000);
        const firstOption = page.locator('text=/Mataram, Nusa Tenggara Barat|Kota Mataram/i').first();
        if (await firstOption.isVisible({ timeout: 3000 })) {
          await firstOption.click();
          await page.waitForTimeout(2000);
          const confirmBtn = page.locator('button:has-text("Pilih"), button:has-text("Simpan"), button:has-text("Konfirmasi")').first();
          if (await confirmBtn.isVisible({ timeout: 2000 })) {
            await confirmBtn.click();
          }
          console.log('Lokasi berhasil diatur ke Mataram!');
          await page.waitForTimeout(3000);
        }
      }
    }
  } catch (e) {
    console.log('Menggunakan GPS default Mataram.');
  }

  // Bersihkan map sementara agar terisi ulang dengan harga wilayah Mataram
  productMap.clear();

  for (let i = 0; i < urls.length; i++) {
    const currentUrl = urls[i];
    activeCategory = formatCategoryFromUrl(currentUrl);

    console.log(`\n[${i + 1}/${urls.length}] Membuka kategori "${activeCategory}": ${currentUrl}`);
    await page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.keyboard.press('Escape').catch(() => {});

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

      // Baca harga langsung dari kartu DOM (sumber paling akurat sesuai wilayah layar)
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

          // Ambil harga jual aktif (angka Rp terakhir di kartu jika ada harga coret)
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
        if (!productMap.has(item.gambar)) {
          productMap.set(item.gambar, item);
        } else if (item.harga > 0) {
          // Timpa harga dengan harga yang tampil di kartu wilayah Mataram
          productMap.get(item.gambar).harga = item.harga;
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
  console.log(`\nSelesai! Total ${finalResults.length} produk wilayah Mataram tersimpan ke katalog-gambar.json`);

  await browser.close();
})();
