# search-perch

Snap a photo of something you want to sell. search-perch identifies it, searches the web for up to 5 matching products with resale prices, asks a few quick questions, and writes a Craigslist ad you can copy or email.

## How it works

1. **Photos**: add up to 7 (camera or library). The first one, the "main" photo, plus the next two are used to identify the item.
2. **Match**: Claude (vision + web search) returns up to 5 candidate products with used and new prices, comparable listings, and source links. Tap the right one, or enter the details yourself.
3. **Details**: one tap for condition, then flaws, what's included, price (Quick sale / Fair / Top, based on the listings found, adjusted for condition), and shipping or pickup.
4. **Ad**: an editable title (with a 70-character Craigslist counter), price and description. You can copy the full ad, the title only or the description only, email it, or share the photos to Photos or AirDrop.

## Put it on GitHub Pages

1. Create a new **public** repository on GitHub named `search-perch`.
2. Upload every file in this folder, including `.nojekyll` and the `icons/` folder (**Add file → Upload files**, then drag them in).
3. Go to **Settings → Pages**, set **Source: Deploy from a branch**, branch **main**, folder **/ (root)**, and save.
4. After a minute the site is live at `https://<your-username>.github.io/search-perch/`.
5. On your iPhone, open that address in Safari, tap **Share → Add to Home Screen**, and it opens like an app.

## First-time setup (on the phone)

- **Claude API key**: create one at <https://console.anthropic.com>. The key is stored only in your browser's local storage on that device. It is never put in the repository, so don't add it to any file.
- **Web search** must be enabled for your API organization in the Claude Console. Each search uses web-search credits plus model tokens, usually a few cents per item.
- Set your pickup area, accepted payments, carrier and shipping time once. They fill in every ad.

## Notes

- Everything runs in the browser. There's no server, and no data goes anywhere except the Anthropic API.
- The default model is Sonnet. Haiku is cheaper and faster. Opus is more thorough on hard-to-identify items. You can change it in Settings.
- If the API ever renames the web-search tool version, update `web_search_20250305` in `app.js`.
- Your last ad is saved on the device ("Open my last ad" on the start screen), so switching apps won't lose it.
