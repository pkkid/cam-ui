# camui.pkarma.com

The website follows Mesh UI. Cloudflare serves the files in `public/` directly.
Fonts, demo pictures and scripts are local. Only the download links go to
GitHub Releases. The interactive preview uses screenshots and has no camera
access.

## Refresh the demo

Run from the repository root after building the app. The screenshot tool uses
a throwaway demo profile. ImageMagick splits the fixed top bar from each page
and creates the social preview.

```sh
shots=$(mktemp -d)
node website/screenshots.mjs > "$shots/inputs.json"
pnpm ui:shot --shots "$shots/inputs.json" --out-dir "$shots"
node website/convert-shots.mjs "$shots"
```

Both themes use the same 1400 by 860 window at 1.5 scale. Events and Settings
are taller so they can scroll. If the window layout changes, update the
button positions in `public/style.css` and the matching labels in
`public/index.html`.

## Publish a release

Follow the [release process](../docs/platform/build-and-release.md#publish-a-release).
Update the version and asset links in `public/index.html` and prepend the new
release to `public/changes.html`. Keep the tag and filenames identical to the
published GitHub assets. After the changes reach main, deploy from this folder.

```sh
npx wrangler deploy --dry-run
npx wrangler deploy
curl -fsSI https://camui.pkarma.com/
```

The custom domain in `wrangler.jsonc` provisions DNS and HTTPS. The Worker has
no server code. Publishing the app and deploying this site are separate steps.
