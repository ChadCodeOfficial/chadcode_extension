# Media Viewer

Click a video, a song or a PDF in Chad and it opens in a tab.

| Files | What you can do |
|---|---|
| Video: MP4, M4V, MOV, WebM, MKV, AVI, MPG, VOB, M2TS, 3GP, WMV, FLV, OGV | Play, seek, speed, volume, repeat |
| Audio: MP3, WAV, FLAC, OGG, Opus, M4A, M4B, AAC, AIFF, WMA, MKA, MP2, AC3, CAF, AMR | The same, with the cover, title and artist |
| PDF | Search, zoom, rotate, dark pages, outline, links, passwords, copy text |

It continues where you stopped. Every page has a button to open the file in
your default app. Images keep opening in Chad's own viewer.

## Install

`chad plugin install ChadCodeOfficial/media-viewer`, and that's all. The
**Browser** plugin comes with it. Right after the install it downloads, once,
what it runs on: Bun (24 to 38 MB) and, unless you have one that fits, ffmpeg
(39 to 59 MB), which plays MP4, MOV, MKV, AVI, M4A and AAC. Both are fixed
versions from GitHub, checked against their SHA-256, and stay in the plugin's
own data folder. Without internet then, it tries again later.

## Keys

| Player | | PDF | |
|---|---|---|---|
| `Space`, `K` | Play or pause | `/` | Find; `Enter` / `Shift+Enter`: next / previous |
| `←` `→` | 5 seconds back or ahead | `+` `-` `0` | Zoom; fit the width |
| `J` `L` | 10 seconds back or ahead | `O` | Outline |
| `M` | Mute | `D` | Dark pages |
| `R` | Repeat | `R` | Rotate |

## Good to know

- Converting uses the processor while a video plays; 4K is shown at 1920
  pixels wide. Your files are never changed.
- The tabs don't come back after Chad restarts: open the file again.

## How it works

Chad hands a clicked file to the program (`src/viewer.ts`), which opens a page
from `web/` in the Browser plugin and closes the empty tab Chad made. The page
asks for the file's bytes with messages; the program answers only about that
page's own file (`src/session.ts`). There is no web server and no open port.

| File | What it does |
|---|---|
| `src/formats.ts` | Which files open, and which the browser plays itself |
| `process/` | The starter: gets Bun, then runs `bin/plugin.ts` with it |
| `src/tools.ts`, `src/install.ts` | Finds or downloads ffmpeg |
| `src/ffmpeg.ts` | Runs ffmpeg, one minute of film at a time |
| `web/player.js`, `web/stream.js` | The player; feeding it converted video |
| `web/pdf.js` | The PDF page, on Mozilla's PDF.js (`web/vendor/pdfjs`, Apache-2.0) |

```sh
./build.sh                      # the starter, for this computer (needs Go)
(cd process && go test ./...)
bun test                        # the ffmpeg tests are skipped without ffmpeg
bun scripts/vendor-pdfjs.ts     # after changing PDF.js's version there
chad plugin dev .               # try it in the running Chad
```
