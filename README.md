# ![icon](assets/icons/icon-32.png) *Save Image as Type* v2
Fork of [src](https://github.com/image4tools/Save-Image-as-Type) (*authored by image4tools which has since been removed, read more below*).

<div align="center">  
  <a href="https://chromewebstore.google.com/detail/save-image-as-type-v2/pmmiflmbmncomecklllfjplelelcdflf">
    <img src="assets/chrome-badge.png" alt="Available in the Chrome Web Store" height="90">
  </a>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/save-image-as-type-v2/">
    <img src="assets/firefox-badge.svg" alt="Get the add-on for Firefox" height="90">
  </a>  
</div>

## About
Tired of having saved images as _.webp_ type? **Save Image as Type v2** is an extension for Chrome (and Edge, Brave, Opera & other Chromium-based browsers) and Firefox, which adds an option _"Save as PNG/JPG/WebP/GIF/BMP"_ to the context menu on right-clicking any image. 

The original extension was removed from the Chrome Web Store for [containing spyware](https://www.xda-developers.com/google-featuring-chrome-extension-months-malicious/) (thanks **@Adam Conway** for the detailed write-up!). This fork is the successor that's 100% local, with zero tracking, zero analytics, no external servers and no remote code. All processing happens locally in your browser. The extension is extremely lightweight at roughly 175 KB!

<p align="center">
  <img src="assets/context-menu.png" alt="Save-Image-as-Type-Screenshot">
</p>

## Supported Formats
* **PNG, JPG, WebP:** native HTML5 Canvas conversion.
* **BMP:** 24-bit (better compatibility) or 32-bit with transparency (must be enabled in options).
* **GIF:** convert animated WebP & APNG files.
* *Note: AVIF support is excluded to avoid bundling an additional encoder.*

<p align="center">
  <img src="assets/action-loading.gif" alt="Action-loading"
  width="48">
</p>

## Extension Options
There are various options you can customize via the options page:
* Toggle which formats appear in the right-click menu.
* Show the menu only on images, OR everywhere (the latter used for images with overlays e.g. on Instagram).
* Enable instant downloading (skips the "Save As" dialog).
* Set default filename prefixes.
* Define download sub-folders.
* Limit maximum filename lengths.
* Set a memory limit for GIF conversions.
* JPG / WebP quality.
* Keep transparency in BMP files.

<p align="center">
  <img src="assets/options-page.png" alt="Options-page"
  width="480">
</p>

## "Access to all" permission
This extension requires the `<all_urls>` permission, which Chrome displays as _"Read and change all your data on all websites"_. 

Sadly, it has to be used to bypass CORS restrictions, otherwise the extension would fail reading pixel data from images hosted on some popular CDNs (like _Google User Content_).

It's also used to find the image you right-clicked when the browser can't, e.g. when it's covered by an invisible layer (Instagram), or it's a video, SVG or canvas. This part is experimental: every site is built differently, so once in a while it might save a different image (like a smaller thumbnail) or not find any image at all. If that happens, feel free to [report an issue](https://github.com/S4adam/Save-Image-as-Type-2024/issues) with the site's link and as many details as possible.

## Installation

### Option 1: Chrome Web Store / Firefox Add-ons
The easiest way to use the extension is to install it directly from the respective extensions store:
#### Chrome and other Chromium-based browsers:
1. Visit the [Chrome Web Store page](https://chromewebstore.google.com/detail/save-image-as-type-v2/pmmiflmbmncomecklllfjplelelcdflf).
2. Click the **Add to Chrome** button.
#### Firefox:
1. Visit the [Firefox Addons page](https://addons.mozilla.org/en-US/firefox/addon/save-image-as-type-v2/).
2. Click the **Add to Firefox** button.

### Option 2: Manual Installation
If you want to run the extension from source code, download and extract the ZIP file from [github releases](https://github.com/S4adam/Save-Image-as-Type-2024/releases) (or clone repo itself).
#### Chrome and other Chromium-based browsers:
1. Open Chrome and navigate to [`chrome://extensions/`](chrome://extensions/).
2. Enable **Developer mode** (toggle in the upper right corner).
3. Click **Load unpacked** in the upper left corner.
4. Select the extracted extension folder from your computer.
#### Firefox:
1. In the extracted extension folder, delete `manifest.json` and rename `manifest_firefox.json` to `manifest.json`.
2. Open Firefox and navigate to [`about:debugging#/runtime/this-firefox`](about:debugging#/runtime/this-firefox).
3. Click **Load Temporary Add-on...** under the "Temporary Extensions" section.
4. Select the renamed `manifest.json` file from the extracted folder.

*Note: Firefox removes temporary add-ons when it's closed, so you'd have to load it again after every restart. To keep it installed, use the Firefox Add-ons page instead.*

The extension should now be installed successfully.

<p align="center">
  <img src="assets/extensions-view.png" alt="Extensions View" width="440">
</p>

## Acknowledgments
* Rob Wu: https://github.com/Rob--W
* Cuixiping: https://github.com/cuixiping
* jnordberg: https://github.com/jnordberg/gif.js

## License
This project is licensed under the GNU General Public License v2.0.
