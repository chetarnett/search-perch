/* search-perch research scripts — all run in the browser, no API key.
 *  - Tesseract.js reads text on labels (brand names, model numbers)
 *  - ZXing reads UPC/EAN barcodes, which are then looked up on UPCitemdb's free endpoint
 *  - MobileNet (TensorFlow.js) guesses what kind of object is in the photo
 * Each step is optional: if a library can't download or a step fails, research carries on.
 */
'use strict';

const Research = (() => {
  const LIBS = {
    tesseract: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
    zxing: 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js',
    tf: 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js',
    mobilenet: 'https://cdn.jsdelivr.net/npm/@tensorflow-models/mobilenet@2.1.1/dist/mobilenet.min.js'
  };
  const UPC_LOOKUP = 'https://api.upcitemdb.com/prod/trial/lookup?upc=';

  // Brands commonly resold locally. Matched as whole words in label text.
  const BRANDS = `3M|Acer|Adidas|Aeron|Akai|Alienware|All-Clad|Amazon|Anker|Apple|Arc'teryx|Ariens|Arlo|Asics|Asus|Audio-Technica|Bang & Olufsen|Bauer|Bell|Bialetti|Big Agnes|Bissell|Black+Decker|Black & Decker|Blendtec|Bosch|Bose|Bowflex|Breville|Brother|Burberry|Burton|Calphalon|Callaway|Camelbak|Canon|Carhartt|Casio|Celestron|Champion|Char-Broil|Chicco|Coach|Coleman|Columbia|Converse|Corelle|Corsair|Cosori|Craftsman|Cricut|Crocs|Cuisinart|Danner|Dell|DeLonghi|DeWalt|Diamondback|Dji|Dooney & Bourke|Dr. Martens|Dremel|Dyson|Ecco|Echo|Eddie Bauer|Ego|Electrolux|Epson|Eufy|Evenflo|Fender|Fiesta|Fisher-Price|Fitbit|Fjallraven|Fossil|Frigidaire|Fujifilm|Garmin|GE|Gibson|Giant|Gibson|Google|GoPro|Graco|Greenworks|Gretsch|Gucci|Hamilton Beach|Harbor Freight|Hasbro|Hello Kitty|Herman Miller|Hisense|Hitachi|Hoka|Honda|Hoover|HP|Husqvarna|Hydro Flask|Hyperice|Ibanez|Igloo|IKEA|iRobot|Instant Pot|Jabra|Jansport|JBL|John Deere|Kate Spade|Keen|Kenmore|Keurig|KitchenAid|Kobalt|Korg|Kodak|Kohler|Kryptonite|La-Z-Boy|Le Creuset|Lego|Lenovo|Levi's|LG|Lifetime|Lodge|Logitech|Louis Vuitton|Lululemon|Mackie|Magic Chef|Makita|Marantz|Marmot|Marshall|Mattel|Maytag|Merrell|Michael Kors|Microsoft|Miele|Milwaukee|Minolta|Moen|Montblanc|Motorola|Mountain Hardwear|MSR|Nautilus|Nespresso|Nest|Netgear|New Balance|Nike|Nikon|Nintendo|Ninja|Nordictrack|Norelco|North Face|Nutribullet|Oakley|Olympus|Omega|Oneplus|Oster|Osprey|Panasonic|Patagonia|Peloton|Pentax|Philips|Pioneer|Pit Boss|Playstation|Polaroid|Porter-Cable|Prada|Presto|Pyrex|Rayban|Ray-Ban|Razer|Rei|Remington|Revlon|Ridgid|Roku|Roland|Rolex|Rossignol|Royal Doulton|Ryobi|Salomon|Samsonite|Samsung|Sanyo|Schwinn|Sealy|Seiko|Sennheiser|Sharp|Shark|Shimano|Shure|Simplehuman|Singer|Skil|Smeg|Snap-on|Sonos|Sony|Specialized|Stanley|Steelcase|Stihl|Sunbeam|Suunto|Taylor|Takamine|Technics|Teva|Thermos|Thule|Timberland|Toro|Toshiba|Traeger|Trek|T-fal|Tupperware|Ugg|Under Armour|Vans|Vera Bradley|Victorinox|Vitamix|Vizio|Weber|Western Digital|Whirlpool|Wilson|Wusthof|Xbox|Yamaha|Yeti|Yonex|Zojirushi|Zwilling`
    .split('|').filter((b, i, a) => a.indexOf(b) === i);

  const UNIT = /^\d+([.,]\d+)?(V|VAC|VDC|W|HZ|A|MA|MAH|IN|CM|MM|M|LB|LBS|OZ|KG|G|QT|L|ML|GB|TB|MB|RPM|PSI|DB|K|MP|X)$/i;
  const MODEL_KEY = /\b(MODEL|MOD|M\/N|MDL|P\/N|PART|CAT|ITEM|STYLE|REF|TYPE|SKU)\b\.?\s*(NO|NUMBER|#)?\.?\s*[:#]?\s*([A-Z0-9][A-Z0-9\-\/.]{2,20})/gi;

  const loaded = {};
  function loadScript(src) {
    return loaded[src] ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = resolve;
      s.onerror = () => { delete loaded[src]; reject(new Error('Could not download ' + src.split('/npm/')[1])); };
      document.head.appendChild(s);
    });
  }
  function withTimeout(promise, ms, what) {
    return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' timed out')), ms))]);
  }

  async function blobToCanvas(blob, maxEdge = 1600) {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close && bmp.close();
    return c;
  }

  /* ---- text on labels ---- */
  async function readText(canvases, onProgress) {
    await withTimeout(loadScript(LIBS.tesseract), 45000, 'Text reader download');
    const worker = await withTimeout(Tesseract.createWorker('eng'), 60000, 'Text reader setup');
    let text = '';
    try {
      for (let i = 0; i < canvases.length; i++) {
        onProgress && onProgress(i + 1, canvases.length);
        const { data } = await withTimeout(worker.recognize(canvases[i]), 45000, 'Reading text');
        text += '\n' + (data.text || '');
      }
    } finally {
      worker.terminate();
    }
    return text;
  }

  function findBrands(text) {
    const norm = ' ' + text.toUpperCase().replace(/[^A-Z0-9+&'.\- ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
    const squashed = norm.replace(/[^A-Z0-9]/g, '');
    const hits = [];
    for (const b of BRANDS) {
      const B = b.toUpperCase();
      const re = new RegExp('[^A-Z0-9]' + B.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^A-Z0-9]');
      const loose = B.replace(/[^A-Z0-9]/g, '');
      if (re.test(norm) || (loose.length >= 6 && squashed.includes(loose))) hits.push(b);
    }
    // Longer names are far less likely to be OCR noise
    return hits.sort((a, b) => b.length - a.length).slice(0, 3);
  }

  function findModels(text, brands) {
    const found = new Map();
    const add = (tok, score) => {
      tok = tok.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '').toUpperCase();
      if (tok.length < 4 || tok.length > 20) return;
      if (!/[A-Z]/.test(tok) || !/\d/.test(tok)) return;
      if (UNIT.test(tok)) return;
      if (brands.some(b => b.toUpperCase() === tok)) return;
      if ((tok.match(/\d/g) || []).length < 2) return;
      found.set(tok, Math.max(found.get(tok) || 0, score + Math.min(tok.length, 10) / 10));
    };
    let m;
    MODEL_KEY.lastIndex = 0;
    while ((m = MODEL_KEY.exec(text))) add(m[3], 5);
    text.split(/[\s,;:()]+/).forEach(t => add(t, 1));
    return [...found.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]).slice(0, 3);
  }

  /* ---- barcodes ---- */
  async function readBarcodes(canvases) {
    await withTimeout(loadScript(LIBS.zxing), 30000, 'Barcode reader download');
    const Z = window.ZXing;
    const hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [
      Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E, Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8
    ]);
    hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const reader = new Z.MultiFormatReader();
    reader.setHints(hints);
    const codes = new Set();
    for (const c of canvases) {
      for (const rotated of [false, true]) {
        const src = rotated ? rotate(c) : c;
        try {
          const { data, width, height } = src.getContext('2d').getImageData(0, 0, src.width, src.height);
          const lum = new Uint8ClampedArray(width * height);
          for (let i = 0, j = 0; i < data.length; i += 4, j++) lum[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
          const bin = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.RGBLuminanceSource(lum, width, height)));
          const r = reader.decode(bin);
          if (r && r.getText()) { codes.add(r.getText()); break; }
        } catch { /* no barcode in this orientation */ }
        reader.reset && reader.reset();
      }
    }
    return [...codes];
  }
  function rotate(c) {
    const r = document.createElement('canvas');
    r.width = c.height; r.height = c.width;
    const ctx = r.getContext('2d');
    ctx.translate(r.width / 2, r.height / 2); ctx.rotate(Math.PI / 2);
    ctx.drawImage(c, -c.width / 2, -c.height / 2);
    return r;
  }
  async function lookupUpc(code) {
    const res = await withTimeout(fetch(UPC_LOOKUP + encodeURIComponent(code)), 15000, 'Barcode lookup');
    if (!res.ok) throw new Error(res.status === 429 ? 'Barcode lookup daily limit reached' : 'Barcode lookup failed');
    const data = await res.json();
    return (data.items || [])[0] || null;
  }

  /* ---- what kind of object ---- */
  let mobilenetModel = null;
  async function classify(canvas) {
    await withTimeout(loadScript(LIBS.tf), 45000, 'Recognizer download');
    await withTimeout(loadScript(LIBS.mobilenet), 30000, 'Recognizer download');
    mobilenetModel ||= await withTimeout(mobilenet.load({ version: 2, alpha: 1.0 }), 60000, 'Recognizer setup');
    const preds = await mobilenetModel.classify(canvas, 5);
    return preds
      .filter(p => p.probability >= 0.08)
      .map(p => ({ label: p.className.split(',')[0].trim(), probability: p.probability }));
  }

  /* ---- orchestrate ---- */
  async function run(photos, hint, step) {
    const out = { brands: [], models: [], labels: [], barcodes: [], upcItems: [], text: '', notes: [] };
    const canvases = [];
    for (const p of photos) canvases.push(await blobToCanvas(p.blob));

    step('barcode', 'run');
    try { out.barcodes = await readBarcodes(canvases); step('barcode', out.barcodes.length ? 'done' : 'skip', out.barcodes.length ? `Found barcode ${out.barcodes[0]}` : 'No barcode found'); }
    catch (e) { out.notes.push(e.message); step('barcode', 'skip', 'Barcode reader unavailable'); }

    if (out.barcodes.length) {
      step('lookup', 'run');
      for (const code of out.barcodes.slice(0, 2)) {
        try { const item = await lookupUpc(code); if (item) out.upcItems.push({ code, item }); }
        catch (e) { out.notes.push(e.message); }
      }
      step('lookup', out.upcItems.length ? 'done' : 'skip', out.upcItems.length ? 'Barcode matched a product' : 'Barcode not in the free database');
    } else step('lookup', 'skip', 'No barcode to look up');

    step('text', 'run');
    try {
      out.text = await readText(canvases.slice(0, 3), (i, n) => step('text', 'run', `Reading text in photo ${i} of ${n}`));
      out.brands = findBrands(out.text + ' ' + hint);
      out.models = findModels(out.text, out.brands);
      const found = [...out.brands, ...out.models];
      step('text', found.length ? 'done' : 'skip', found.length ? `Read: ${found.join(', ')}` : 'No brand or model text found');
    } catch (e) { out.notes.push(e.message); step('text', 'skip', 'Text reader unavailable'); }

    step('classify', 'run');
    try {
      out.labels = await classify(canvases[0]);
      step('classify', out.labels.length ? 'done' : 'skip', out.labels.length ? `Looks like: ${out.labels[0].label}` : 'Not sure what kind of object');
    } catch (e) { out.notes.push(e.message); step('classify', 'skip', 'Object recognizer unavailable'); }

    return out;
  }

  return { run, findBrands, findModels };
})();
