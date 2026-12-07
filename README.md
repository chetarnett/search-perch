# search-perch

Snap a photo of something you want to sell. search-perch reads the item's label and barcode on your phone, suggests up to 5 matches with one-tap price searches, asks a few quick questions, and writes a Craigslist ad you can copy or email.

No API key, no account and no cost. Everything runs in the phone's browser.

## How it works

1. **Photos**: add up to 7. For the best match, include a close-up of the brand label, model sticker or barcode.
2. **Research**: scripts run on the phone:
   - **Barcode reader** (ZXing): finds UPC/EAN barcodes and looks them up in UPCitemdb's free database, which returns the product name, model, color, size and store prices.
   - **Text reader** (Tesseract.js): reads brand names and model numbers off labels.
   - **Object recognizer** (MobileNet / TensorFlow.js): guesses what kind of thing it is ("stand mixer", "backpack").
3. **Match**: up to 5 candidates built from what was found. Each one has one-tap **eBay sold**, **Facebook Marketplace**, **Craigslist** and **Google** searches so you can confirm it. You can also type what it is yourself, or use Google Lens or the iPhone Photos app's Look Up.
4. **Details**: condition, whether it works, flaws, what's included, and delivery (**Pickup only**, **Pickup or ship**, or **Ship only**). For the price, tap a price search, type a few prices you see, and you get Quick sale, Fair and Top suggestions that adjust for condition.
5. **Ad**: an editable title (with a 70-character counter), price and description. You can copy it, email it, or share the photos.

## Put it on GitHub Pages

1. Create a new **public** repository on GitHub named `search-perch`.
2. Upload every file in this folder, including `.nojekyll` and the `icons/` folder.
3. Go to **Settings → Pages**, set **Source: Deploy from a branch**, branch **main**, folder **/ (root)**, and save.
4. The site goes live at `https://<your-username>.github.io/search-perch/`.
5. On your iPhone, open it in Safari, then tap **Share → Add to Home Screen**.

## Notes

- The first research run downloads the reading and recognition tools (about 25 MB) from the jsDelivr CDN. After that they're cached, so use Wi-Fi the first time.
- UPCitemdb's free lookup allows about 100 lookups a day. If a barcode isn't in its database, the barcode number itself is used as a search, and eBay and Google both find products by number.
- Settings (top right) hold your pickup area, Craigslist site (`portland` covers Hillsboro), payment methods, carrier, shipping time and default delivery option.
- Your last research and your last ad are saved on the phone, so switching to Safari tabs to check prices won't lose your place.
