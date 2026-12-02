# Your 3D Tracker Can Do Better Without Retraining

Project page of the paper (TrackOpt), a static site for GitHub Pages: `index.html` and `assets/`, no build step.

## Publish

1. Push this folder to a GitHub repository (branch `main`).
2. Repository **Settings → Pages → Build and deployment**: Source **Deploy from a branch**, branch **main**, folder **/ (root)**.
3. The page appears at `https://<user or org>.github.io/<repository>/` after a minute or two
   (a repository named `<user>.github.io` is served at `https://<user>.github.io/`).

All paths are relative, so the site works from any repository name or a custom domain. `.nojekyll` makes Pages serve the
files as they are.

## Edit

- Paper / arXiv / Code buttons: set the `href` of the three links under `<div class="links">` in `index.html`; a link left
  at `#` is shown dimmed with "soon".
- Everything else is generated: `docs/supp_page/src/project.html` in the TFO code repository, built with
  `python docs/supp_page/build_pages.py && python docs/supp_page/package_web.py --out <this folder>`
  (teaser videos: `docs/supp_page/video/render_teaser.mjs`).

## Contents

| Path | |
| --- | --- |
| `index.html` | the page (fonts and styles inlined) |
| `assets/tfo-viz.js` | 3D viewers and the method animation |
| `assets/data/`, `assets/method/`, `assets/frames/` | track data and video frames of the viewer clips |
| `assets/teaser/` | teaser videos (MP4 + WebM, wide and phone versions) and posters |
