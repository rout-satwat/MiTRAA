# MiTRAA – penguin guide (website)

Live site: https://rout-satwat.github.io/mitraa/

This is the plain HTML + CSS + JavaScript version of the MiTRAA app, hosted free on GitHub Pages.

## Add your voice recordings

1. On GitHub, open the folder `static/audio/en` (English), `static/audio/hi` (Hindi) or `static/audio/or` (Odia).
2. Click **Add file → Upload files**, drag in your recordings, and click **Commit changes**.
3. Wait about 1 minute, then refresh the site.

Use these exact file names: `confirm.mp3`, `product.mp3`, `step1.mp3`, `step2.mp3`, `step3.mp3`, `faq_price.mp3`, `faq_help.mp3`, `fallback.mp3`.
Lines with no recording (`"audio": null` in `data.json`) are read aloud by the phone's built-in voice. If you add a new recording for one of those, also edit `data.json` and put the file path in, e.g. `"audio": "static/audio/en/faq_price.mp3"`.

## Change the words

Edit `data.json` on GitHub (pencil icon), then **Commit changes**.
