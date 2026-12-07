# search-perch

Snap a photo of something you want to sell. search-perch reads the label and barcode on your phone, finds matching products online with pictures, prices and descriptions, fills in the ad from that product data, asks only for what it couldn't find, and writes a Craigslist ad you can copy or email.

No API key, no account and no cost.

## How it works

1. **Photos**: add up to 7. For the best match, include a close-up of the brand label, model sticker or barcode.
2. **Research**: on the phone, `research.js` reads barcodes (ZXing), label text (Tesseract.js) and the type of object (MobileNet). `web.js` then looks up matching products in the UPCitemdb product database.
3. **Match**: up to 5 options, each with a product image, store price range and a short description, plus eBay sold, Marketplace and Craigslist searches. You can also type what it is.
4. **Product details**: when you pick a match, the app gathers the full product record online (brand, model, color, size, category, store prices) and fills in the ad.
5. **Almost done**: you're only asked for:
   - Condition (required)
   - Flaws and what's included (optional)
   - Any detail that wasn't found online
6. **Price**: a suggested price comes from the new price found online and adjusts for condition. Tap **Edit price** to type your own, use the slider or the Quick sale / Fair / Top buttons, or enter sold prices for a better suggestion.
7. **Location**: tap **Change** next to the pickup location to type a new one or use 📍 **Here** (your phone's location). You can save it as your default, or change it in Settings.
8. **Ad**: an editable title (with a 70-character counter), price and description. You can copy it, email it, or share the photos.

## Put it on GitHub Pages

1. Create a new **public** repository on GitHub named `search-perch`.
2. Upload every file in this folder, including `.nojekyll` and the `icons/` folder.
3. Go to **Settings → Pages**, set **Source: Deploy from a branch**, branch **main**, folder **/ (root)**, and save.
4. The site goes live at `https://<your-username>.github.io/search-perch/`.
5. On your iPhone, open it in Safari, then tap **Share → Add to Home Screen**.

## About the product lookups

Browsers only let a web page read another site if that site allows it, and UPCitemdb doesn't. So product lookups go through a relay:

- **Default:** the free public relay allorigins.win. No setup needed, but it can be slow or down. Because many people share it, the product database's free daily limit (about 100 lookups) can run out.
- **Recommended:** your own free helper, set up once in about 5 minutes:
  1. Sign up free at <https://dash.cloudflare.com> and open **Workers & Pages → Create → Create Worker**.
  2. Name it `search-perch`, click **Deploy**, then **Edit code**.
  3. Replace all the code with the contents of `worker.js` and click **Deploy**.
  4. Copy the worker's address (like `https://search-perch.yourname.workers.dev`).
  5. In the app, open Settings (top right) and paste the address into **Research helper**.

The helper only fetches from the product database (it can't be used for anything else), and it caches answers for a day to save lookups. `worker.js` doesn't need to be on GitHub Pages, but it's harmless there.

What gets sent: barcode numbers and short product searches (like "KitchenAid KSM150PSER"). Your photos never leave the phone. 📍 **Here** sends your approximate coordinates to BigDataCloud's free service to turn them into a city name.

## Notes

- The first research run downloads the reading tools (about 25 MB) from jsDelivr, so use Wi-Fi the first time. After that they're cached.
- If no product data is found, you'll be asked for the details instead, and the price can be set by hand.
- Your last research and your last ad are saved on the phone.
