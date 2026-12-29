# RAW · Active pane

Use `public/logo.svg` on dark surfaces and `app-icon.svg` for the square home-screen artwork. The favicon uses a heavier prompt and omits the cursor at small sizes. The share card is 1200 × 630 pixels.

Run these commands from the repository root with librsvg and ImageMagick installed.

```sh
rsvg-convert artwork/og-image.svg -o public/og-image.png
for size in 192 512; do
  rsvg-convert -w "$size" artwork/app-icon.svg -o "public/app-icon-$size.png"
done
rsvg-convert -w 180 artwork/app-icon.svg -o public/apple-touch-icon.png
icons=$(mktemp -d)
for size in 16 32 48 64; do
  rsvg-convert -w "$size" public/favicon.svg -o "$icons/$size.png"
done
convert "$icons"/*.png public/favicon.ico
```

Update the artwork version in `public/index.html`, `public/popout.html` and `public/manifest.webmanifest` when replacing cached images.
