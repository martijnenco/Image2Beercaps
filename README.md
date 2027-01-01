<p align="center">
  <img src="logo.svg" alt="Beercap Mosaic Logo" width="150" height="150">
</p>

<h1 align="center">Beercap Mosaic Generator</h1>

<p align="center">
  <strong>Transform any image into beercap art instructions</strong><br>
  A client-side web application that converts images into mosaic patterns using your beercap collection
</p>

<p align="center">
  <img src="https://img.shields.io/badge/vanilla-JavaScript-yellow?style=flat-square" alt="Vanilla JS">
  <img src="https://img.shields.io/badge/runs-offline-green?style=flat-square" alt="Runs Offline">
</p>

<p align="center">
  <a href="https://beercap-mosaic.com/">Live Site</a>
</p>

---

## Features

- **Beercap Library Management** — Upload photos of your beercaps, auto-extract their average colors, and track quantities
- **📷 Beercap Scanner** — Photograph many caps at once, in as many photos as you like; auto-detect, group, and count them
- **Two Ways to Match** — "Readable picture" gets light and dark right first so the image is easy to recognize; "Closest colors" gives every spot the closest cap color
- **Viewing Distance** — Calm areas and sharp outlines for close up, or mixed caps that blend together from a few meters away
- **Compare Images** — Pick several images at once; the app makes a quick mosaic of each with your caps and sorts them by how recognizable they are
- **Important Area** — Mark the part of the image that matters most; it gets the best fitting caps first
- **Global Optimization** — An exact solver finds the best cap placement across the entire mosaic
- **Responsive** — The solver runs in a background worker, so the page stays usable
- **Target Size** — Use all your caps, or set a smaller size as a number of caps, in cm or in inches; the best matching caps are picked from your whole library
- **Visual Preview** — See your mosaic before you build it (circular caps, hexagonal or square layout)
- **Rotated Caps** — Optionally turns each cap so that its artwork continues the lines of your image
- **Reference Grid** — Coded grid (A, B, C...) with legend for easy assembly
- **Export Options** — Download as PNG or CSV for reference
- **Offline Ready** — Everything runs in your browser, no server needed
- **Merge & Split Caps** — Merge entries that are the same cap, separate them again, and find duplicates by their artwork
- **Library Backup** — Export your cap library as a zip and import it again, in this or another browser
- **Persistent Storage** — Your beercap library, target image, and settings are saved automatically

## Screenshot

![Beercap Mosaic Generator Interface](screenshot.png)

## How It Works

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│  Your       │     │  Target     │     │  Mosaic     │
│  Beercaps   │ ──▶│  Image      │ ──▶│  Grid       │
│  + Qty      │     │             │     │  Output     │
└─────────────┘     └─────────────┘     └─────────────┘
```

### 1. Build Your Beercap Library

**Option A: Add Manually**  
Upload photos of each unique beercap you have, then drag and zoom until the cap fills the circle. The app automatically extracts the cap's average color and ignores the background around it. Set the quantity you have available for each type.

**Option B: Scan Multiple Caps at Once**  
Use the **📷 Scan** feature to photograph many beercaps spread on a table. Drop all your photos into the window at once, or add more later:

```
┌───────────────────────────────────────────────┐
│  📷 Photo of caps on table                    │
│                                               │
│    ⚪ ⚪ ⚪ ⚪ ⚪                             │
│    ⚪ ⚪ ⚪ ⚪ ⚪                             │
│    ⚪ ⚪ ⚪ ⚪ ⚪                             │
│                                               │
└───────────────────────────────────────────────┘
              ↓ Automatic Detection
┌───────────────────────────────────────────────┐
│  Detected: 15 caps → 4 unique types           │
│                                               │
│  [Cap A ×5] [Cap B ×4] [Cap C ×3] [Cap D ×3]  │
│                                               │
│  [Add 15 caps to library]                     │
└───────────────────────────────────────────────┘
```

The scanner uses:
- **Circle detection** to find individual caps
- **Artwork comparison** at any rotation to group identical caps and count quantities
- **Library matching**: caps you already have are added to their entry. If the scanner is not sure, it shows both caps side by side and you choose; otherwise it becomes a new cap
- **Photo comparison**: a photo you added twice, also under another name or resized, a second photo of the same caps lying in the same places, or a photo from an earlier scan is not counted unless you want it
- **Color extraction** to get each cap's average color

Before adding the caps you can correct the result:
- **Same cap?** shows groups that look alike; answer **Same** or **Different**
- Open a cap to see all its pieces and where each lies in its photo. Tick pieces to take them out, move them to another cap or remove what is not a cap
- Tick several caps to merge them or to leave them out
- Open a photo to see which caps were found in it, and to set the cap size if some were missed
- **Undo** takes back your steps one by one

**Tips for best scanning results:**
- Use a contrasting background (dark caps on light surface, or vice versa)
- Spread caps evenly with some space between them
- Use good, even lighting to avoid shadows
- Keep caps flat (not overlapping)
- Photos taken at an angle are fine: tilted caps are straightened. Straight from above still gives the sharpest images
- Any photo resolution works; the cap size is found automatically. If caps are missed, open the photo and set it with the **Cap size** slider

**Merge and split caps**  
**Merge / Split** above the list lets you select caps:
- **Merge** makes one entry of several. Quantities are added, and you choose the picture and name. The original caps are kept with it, and scans recognise all of their pictures.
- Click **2 merged** on an entry to separate all or some of its caps again. If the quantity changed since, the cap whose picture is shown gets the difference; you can correct the numbers before you separate.
- **Split** takes a number of caps off an entry that was never merged.
- **Find duplicates** shows caps with equal artwork side by side. What you mark as **Not the same** is not shown again.

**Back up or move your library**  
**Export** saves a zip with `library.json` and an `images` folder. **Import** reads that zip again, also after you unpacked and re-zipped it, and asks what to do:
- **Merge** adds the caps you don't have yet. Caps you already have (same id) stay as they are, including their quantity. Caps that you merged into another one count as well.
- **Replace** removes your current library and uses the one from the file.

### 2. Upload Target Image
Choose the image you want to recreate as a beercap mosaic. The app calculates the optimal grid size based on your total available caps and the image's aspect ratio. To build something smaller, set a maximum number of caps, or a maximum width or height in cm or inches. Sizes assume 32 mm caps; change the cap diameter if yours differ.

**Can't decide?** Choose or drop several images together. The app makes a quick mosaic of each with your caps and current settings, and lists them with the most recognizable first; click one to use it. The order estimates how much of the image's own shapes and outlines can still be seen in the mosaic from a distance. It says nothing about how nice a picture is, small differences mean nothing, and thin line drawings are often rated too low, so compare the previews too. The images stay on your computer, and only the one you pick is saved.

### 3. Generate Mosaic
The app uses an **exact assignment solver** to find the globally optimal assignment of beercaps to grid positions: no other placement of your caps on that grid has a lower total color error.

### 4. Build Your Art
Use the reference grid with letter codes (A, B, C...) to know exactly which beercap goes where. Export as PNG for visual reference or CSV for a spreadsheet view.

### Rotated Caps
With **Rotate caps to fit the picture** switched on, each cap is turned (in steps of 15°) to the angle at which its artwork best continues the image. How well the turned artwork fits also counts, a little, when choosing which cap goes where: a cap that is half dark and half light can move to an edge in the image, and plain caps are preferred in plain areas. That makes outlines sharper up close, while colors can be slightly further off. Caps stay upright where turning them makes no real difference. The preview and the PNG show the turned caps.

To build it:

- **Reference grid**: a small line in a cell shows where the top of the cap goes. Hover over the cell for the angle. No line means the cap isn't turned. The grid can be printed from the browser while its tab is open.
- **Legend**: shows a picture of each cap with its top marked. All angles start from this picture.
- **CSV**: see below.

Angles are in degrees clockwise: 90 = the top points right, 180 = down, 270 = left. You don't need to be exact; being off by one 15° step does no harm.

### Printed Template
**Print Template**, next to the downloads, prints the finished mosaic from your browser (or saves it as a PDF):

- **Life size**: every cap at its real size, on A4 or US Letter pages that you tape together. Put the caps straight on it. Print at 100% ("actual size"), not "fit to page"; the ruler on each page must be exactly 10 cm long. Set the cap diameter before generating the mosaic if yours isn't 32 mm.
- **Compact plan**: the same plan on a few pages, to look at while you place the caps.

Both show the code of each cap, an arrow where its top goes, and the row and column numbers of the reference grid. A list of the caps you need comes with it, and an overview if there are several pages.

To join pages, cut each one along its dashed lines (left and top), lay it on the solid lines of its neighbors so that the short marks meet, and tape it. The lines are straight, so some caps are split over two pages, but never through the code.

### CSV File
The file has these parts, separated by an empty line:

1. The grid of cap codes, one line per row of the mosaic. `-` is an empty place.
2. `ANGLES`, a line of explanation, and a second grid of the same shape with the degrees to turn each cap (0 = as pictured). This part is left out if no cap is turned.
3. `LEGEND`, a header line, and the code, name and color of each cap.

Cap names that a spreadsheet would run as a formula (starting with `=`, `+`, `-` or `@`) get an apostrophe in front.

## The Algorithm

Unlike simple greedy approaches that pick the best available cap for each position sequentially (leading to poor matches at the end), this app uses **global optimization**:

```
Cost Table: For each grid cell × each beercap type
┌────────────────────────────────────────┐
│ Cell 1:  Cap A=12.3  Cap B=45.6  ...   │
│ Cell 2:  Cap A=67.8  Cap B=23.1  ...   │
│ ...                                    │
└────────────────────────────────────────┘
           ↓
    Exact transportation solver
    [Each type used at most as often
     as you have caps of it]
           ↓
    Optimal Assignment
    (Minimizes total cost)
```

This means a cell might get a slightly worse match so that another cell can get a much better one, improving overall quality.

The cost depends on the matching you choose:

- **Readable picture** (default): mostly the difference in lightness, with hue counting less. The image's tones are first stretched or squeezed to the range from dark to light that your caps can show. If shapes differ only in hue, such as red on an equally light green, one of the colors is made lighter and the other darker so that the shape stays visible.
- **Closest colors**: the perceptually weighted color distance.

With rotated caps, a share of the difference between the cap's artwork at its best angle and the image under it is added.

**Readable picture** then goes one step further. It moves the tones closer to what the caps actually show, without reducing any contrast. Then it scores the mosaic as a whole and swaps caps between cells, or for spare ones, as long as that makes the picture better. The score adds up:

- the cost of every cap in its cell, as above
- the error averaged over each cell and its neighbours, so that a cap that is too dark can be balanced by a lighter one next to it
- how well differences between neighbouring cells match the image, above all along the outlines of shapes

This keeps shapes visible when most of your caps are the same: that cap no longer fills both a shape and its background.

**Seen from** sets how much these parts count: close up, similar caps go next to each other; from a few meters away, light and dark caps are mixed to give better tones. Cells in the important area count more than the others: about three times as much in its middle, fading out smoothly across its border.

The solver adds cells one at a time. Each new cell takes the cheapest chain of moves (it takes cap type A, a cell on A moves to B, and so on) that ends at a type with a cap to spare. Identical caps are handled together as one type, so large quantities of the same cap add little work.

## Getting Started

### Option 1: Direct File Open
Simply open `index.html` in any modern browser. That's it!

```bash
# Clone or download the project
cd image2beercaps

# Open in browser (Linux)
xdg-open index.html

# Open in browser (macOS)
open index.html

# Open in browser (Windows)
start index.html
```

### Option 2: Development Server (Recommended)

Use the included Node.js server:

```bash
# Start the development server
node server.js

# Or using npm/yarn
npm run dev
yarn dev

# Then open http://localhost:3002
```

The server displays:
```
🍺 Beercap Mosaic Generator - Development Server
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  Local:   http://localhost:3002

  ✓ Cross-Origin-Opener-Policy: same-origin
  ✓ Cross-Origin-Embedder-Policy: require-corp
  ✓ SharedArrayBuffer enabled (WASM threads ready)
```

## Building WASM (for developers)

The app no longer uses the WebAssembly and WebGPU solvers; their code is kept for reference. If you want to rebuild the WebAssembly module:

### Prerequisites
- Rust (nightly): `rustup install nightly`
- wasm32 target: `rustup target add wasm32-unknown-unknown --toolchain nightly`
- rust-src: `rustup component add rust-src --toolchain nightly`
- wasm-bindgen: `cargo install wasm-bindgen-cli`

### Build Command
```bash
npm run build:wasm
# or
yarn build:wasm
```

This compiles the Rust Hungarian algorithm to multi-threaded WebAssembly.

## Project Structure

```
image2beercaps/
├── index.html          # Main application
├── server.js           # Dev server with COOP/COEP headers
├── _headers            # Static hosting headers (Netlify/Cloudflare)
├── css/
│   └── styles.css      # Dark theme styling
├── js/
│   ├── angleMarks.js        # Shows in the grid and legend how to turn the caps
│   ├── app.js               # UI logic and event handling
│   ├── capCentre.js         # Finds the middle of a cap's face
│   ├── capDetector.js       # Finds caps of any size in a photo
│   ├── capGeometry.js       # Circle math for the scanner
│   ├── capGrouping.js       # Groups equal caps and finds them in the library
│   ├── capMatcher.js        # Compares the artwork of two caps
│   ├── capMerging.js        # Merges, separates and splits library caps
│   ├── capOutlines.js       # Fits camera angle and cap outlines to a photo
│   ├── capRotation.js       # Loads cap images for rotation, and its setting
│   ├── colorTones.js        # Makes shapes that differ only in hue lighter or darker
│   ├── colorUtils.js        # Color extraction & matching
│   ├── cropper.js           # Circle crop maths and cap position guess
│   ├── cropperUI.js         # Crop step in the Add Beercap window
│   ├── csvExport.js         # CSV file
│   ├── detectWorker.js      # Runs the cap detection in the background
│   ├── escapeHtml.js        # Makes text safe for HTML
│   ├── focusArea.js         # Important area on the target image
│   ├── geometry.js          # Cap positions, grid size, mapping to the image
│   ├── gpuSolver.js         # Old WebGPU solver (unused)
│   ├── gridGenerator.js     # Mosaic generation
│   ├── imageFormat.js       # Image type and size from file contents
│   ├── imageRanking.js      # Sorts several images by how well they work as a mosaic
│   ├── imageSampling.js     # Target color under each cap
│   ├── legibility.js        # "Readable picture" costs and tone mapping
│   ├── libraryDuplicates.js # Finds equal caps in the library
│   ├── libraryMergeUi.js    # Merge, Separate, Split and Find Duplicates windows
│   ├── libraryStore.js      # Library in memory, changes saved in order
│   ├── libraryTransfer.js   # Library <-> zip or JSON file, with all checks
│   ├── libraryTransferUi.js # Export and Import buttons
│   ├── matchingMode.js      # Matching and viewing distance settings
│   ├── oklab.js             # OKLab color conversion
│   ├── orientation.js       # Best angle of a cap in a cell
│   ├── photoFingerprint.js  # Recognizes a photo or layout of caps
│   ├── photoReader.js       # Opens a photo and cuts out its caps
│   ├── photoScan.js         # Reads the photos of a scan, sorts their caps
│   ├── pictureScore.js      # Score of a whole mosaic for "Readable picture"
│   ├── pictureSearch.js     # Improves that score by swapping caps
│   ├── printLayout.js       # Splits the mosaic into pages
│   ├── printPages.js        # Draws the pages to print
│   ├── printPlan.js         # "Print Template" settings and printing
│   ├── recognizability.js   # How recognizable a mosaic is from a distance
│   ├── rotationSolver.js    # Places and turns caps together
│   ├── scanGroupView.js     # Scan window: one cap and its photos
│   ├── scanMatching.js      # Library matches of a scan
│   ├── scannedPhotos.js     # Remembers photos from earlier scans
│   ├── scanner.js           # Camera, finds and cuts out caps
│   ├── scanParts.js         # Building blocks of the scan window
│   ├── scanPhotoView.js     # Scan window: one photo and its caps
│   ├── scanSession.js       # State of a scan: photos, groups, decisions, undo
│   ├── scanWindow.js        # Scan window
│   ├── solverClient.js      # Runs solver jobs in the worker, or directly as fallback
│   ├── solverJobs.js        # Jobs the worker can run
│   ├── solverWorker.js      # Background worker
│   ├── storage.js           # Saves and loads the library and target image
│   ├── storageBackends.js   # IndexedDB and LocalStorage, moves over old data
│   ├── tableCamera.js       # How caps on a table look from an angle, straightening
│   ├── targetSize.js        # Target size: caps, cm or inches to grid
│   ├── targetSizeControl.js # Size settings in the page
│   ├── toneFit.js           # Adapts the tones to what the caps show
│   ├── typeSolver.js        # Exact assignment solver (one column per cap type)
│   ├── wasmLoader.js        # Old WASM solver loader (unused)
│   └── zip.js               # Zip reader and writer
├── test/               # Unit tests, run with `node --test`
├── wasm/               # Old WASM solver (unused)
│   ├── Cargo.toml      # Rust project config
│   ├── src/lib.rs      # Hungarian algorithm in Rust
│   └── pkg/            # Compiled WASM output
├── logo.svg            # Project logo
├── screenshot.png      # App screenshot
└── README.md           # This file
```

## Usage Tips

- **Photo Quality**: Take beercap photos on a neutral background with good lighting
- **Crop Tightly**: When adding a cap, make it fill the circle exactly, so no background shows
- **Quantity Accuracy**: Enter accurate quantities — the algorithm respects your inventory limits
- **Grid Size**: More caps = higher resolution mosaic. ~500 caps works well for recognizable images
- **Color Variety**: A diverse color palette gives better results than many caps of similar colors
- **Layout**: Try hexagonal layout for a more natural, tightly-packed look

## Browser Compatibility

Works in all modern browsers (Chrome, Edge, Safari, Firefox). If module workers are not available, the solver runs on the page itself, which may freeze briefly for large mosaics.

## Technical Details

| Feature | Implementation |
|---------|----------------|
| Color Extraction | Canvas API with center-weighted averaging |
| Color Distance | Lightness-first in OKLab, or weighted Euclidean RGB |
| Optimization | Exact transportation solver (successive shortest paths) in a Web Worker |
| Cap Detection | Edge-based circle detection (Sobel + Hough-like) |
| Similarity Clustering | Color histogram comparison (Bhattacharyya) |
| Storage | Browser IndexedDB (LocalStorage if that is not available) |
| Styling | CSS Custom Properties (variables) |

## Performance

Time to find the optimal assignment, measured in Chrome on an Apple M4 Pro with 5% spare caps. Each range covers random costs and a smooth test image, and libraries with even quantities or 80% of the caps of one type.

| Grid cells | Cap types | Time       |
|------------|-----------|------------|
| 1000       | 60        | 2–12 ms    |
| 3000       | 100       | 4–111 ms   |
| 6000       | 200       | 14–718 ms  |

## Deploying to Static Hosting

The app is plain static files and needs no special headers. The development server and the included `_headers` file still send the cross-origin isolation headers used by the old multi-threaded solver:

### Netlify / Cloudflare Pages
```
/*
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
```

## License

**Non-Commercial Use Only**

This project is free to use and modify for personal and non-commercial purposes. Commercial use is not permitted without explicit permission from the author.

---

<p align="center">
  Made with 🍺 for beercap art enthusiasts
</p>
