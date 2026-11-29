/**
 * @file target.js
 * @description Content script. Remembers what was under the cursor on right-click,
 * so background.js can ask for the image there once a menu item is clicked.
 */

// Wrapped, so injecting it again after an update doesn't redeclare anything.
(() => {
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const XLINK_NS = 'http://www.w3.org/1999/xlink';

    // Keep in sync with IMAGE_EXT in filename.js.
    const IMAGE_FILE = /\.(jpe?g|jfif|png|apng|gif|webp|avif|bmp|svg|ico|tiff?)$/i;

    // Built-in elements that can have a shadow root (custom ones have a "-").
    const SHADOW_HOSTS = new Set(['article', 'aside', 'blockquote', 'body', 'div', 'footer', 'h1', 'h2',
        'h3', 'h4', 'h5', 'h6', 'header', 'main', 'nav', 'p', 'section', 'span']);

    let lastClick = null;

    // ─── Messaging ────────────────────────────────────────────────────────────

    window.addEventListener('contextmenu', (event) => {
        try {
            lastClick = collectCandidates(event);
        } catch {
            lastClick = null;
        }
    }, true);

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message?.target !== 'content' || message.op !== 'findImage') return false;

        findImage(lastClick).then(sendResponse, (err) => sendResponse({ error: err.key ?? 'errorNoImageFound' }));
        return true;
    });

    /**
     * Returns the first usable image from the last right-click.
     * @param {{ media: Element[], hits: Element[] }|null} click
     * @returns {Promise<{ url: string, label: string, kind: 'media'|'background' }|{ error: string }|null>}
     */
    async function findImage(click) {
        if (!click) return null;

        let blankCanvas = false;
        for (const el of click.media) {
            if (el.localName === 'canvas' && isBlank(el)) {
                blankCanvas = true;
                continue;
            }
            const found = el.localName === 'video' ? videoSource(el) : await imageSource(el);
            if (found) return { ...found, kind: 'media' };
        }
        for (const el of click.hits) {
            const found = backgroundSource(el);
            if (found) return { ...found, kind: 'background' };
        }
        return blankCanvas ? { error: 'errorCanvasEmpty' } : null;
    }

    // ─── Finding Candidates ───────────────────────────────────────────────────

    /**
     * Collects everything under the cursor that could be the image.
     * @param {MouseEvent} event
     * @returns {{ media: Element[], hits: Element[] }}
     */
    function collectCandidates(event) {
        // event.target stops at a shadow host, composedPath() doesn't.
        const target = event.composedPath()[0] instanceof Element ? event.composedPath()[0] : event.target;
        let x = event.clientX;
        let y = event.clientY;

        // Menu opened from the keyboard.
        if (x === 0 && y === 0) {
            const rect = target.getBoundingClientRect();
            x = rect.left + rect.width / 2;
            y = rect.top + rect.height / 2;
        }

        const hits = [];
        for (const el of elementsAt(x, y)) {
            hits.push(el);
            // Nothing below an opaque layer is visible, e.g. the page under a dialog.
            if (isOpaque(el)) break;
        }

        const media = hits.filter(isMedia).map(outermostSvg);
        media.push(...mediaNear(target, x, y));
        return { media: orderBySpot([...new Set(media)]), hits };
    }

    /**
     * Same as document.elementsFromPoint, but also looks inside shadow roots.
     */
    function elementsAt(x, y) {
        const found = [];
        for (const el of document.elementsFromPoint(x, y)) {
            found.push(...mediaInShadowRoot(el, x, y), el);
        }
        return found;
    }

    /**
     * Returns media under the point inside the element's shadow root, topmost first.
     */
    function mediaInShadowRoot(host, x, y) {
        if (!host.localName.includes('-') && !SHADOW_HOSTS.has(host.localName)) return [];
        // Closed roots too: chrome.dom on Chrome, openOrClosedShadowRoot on Firefox.
        const root = chrome.dom?.openOrClosedShadowRoot?.(host) ?? host.openOrClosedShadowRoot ?? host.shadowRoot;
        if (!root) return [];

        const inside = [];
        for (const el of root.querySelectorAll('*')) {
            if (isMedia(el) && containsPoint(el, x, y)) inside.push(el);
            inside.push(...mediaInShadowRoot(el, x, y));
        }
        return inside.reverse();
    }

    /**
     * Hit testing skips images with pointer-events: none, so look around the target too.
     */
    function mediaNear(target, x, y) {
        let el = target;
        for (let level = 0; el && el !== document.body && level < 4; level++) {
            const inside = [...el.querySelectorAll('img, svg, canvas, video')].filter(child => containsPoint(child, x, y));
            if (inside.length) return inside.reverse().map(outermostSvg);
            el = el.parentElement ?? el.getRootNode().host;
        }
        return [];
    }

    /**
     * Keeps what covers about the same area as the topmost element. Images go
     * first (biggest first, so blurry placeholders lose), then videos, then
     * canvas and SVG, which are often just overlays.
     */
    function orderBySpot(media) {
        const top = media[0];
        const rank = el => el.localName === 'img' ? 0 : el.localName === 'video' ? 1 : 2;
        const pixels = el => el.localName === 'img' ? el.naturalWidth * el.naturalHeight : 0;

        return media
            .filter(el => el === top || sameArea(el, top))
            .sort((a, b) => rank(a) - rank(b) || pixels(b) - pixels(a));
    }

    function isMedia(el) {
        return ['img', 'canvas', 'video'].includes(el.localName) || el.namespaceURI === SVG_NS;
    }

    function isOpaque(el) {
        const style = getComputedStyle(el);
        const color = style.backgroundColor;
        return style.opacity === '1' && (color.startsWith('rgb(') || /, 1\)$/.test(color));
    }

    /**
     * True when two elements overlap by at least half of their combined area.
     */
    function sameArea(a, b) {
        const r1 = a.getBoundingClientRect();
        const r2 = b.getBoundingClientRect();
        const width = Math.min(r1.right, r2.right) - Math.max(r1.left, r2.left);
        const height = Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top);
        if (width <= 0 || height <= 0) return false;
        const overlap = width * height;
        return overlap / (r1.width * r1.height + r2.width * r2.height - overlap) >= 0.5;
    }

    function outermostSvg(el) {
        if (el.namespaceURI !== SVG_NS) return el;
        let svg = el.closest('svg');
        while (svg?.parentElement?.closest('svg')) svg = svg.parentElement.closest('svg');
        return svg ?? el;
    }

    function containsPoint(el, x, y) {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    }

    // ─── Reading Sources ──────────────────────────────────────────────────────

    /**
     * Alt text, label or title, used for the filename when the URL has none.
     * @param {Element} el
     * @returns {string}
     */
    function labelOf(el) {
        const text = el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title')
            || el.querySelector?.(':scope > title')?.textContent || '';
        return text.trim().slice(0, 100);
    }

    /**
     * @param {Element} el - An img, svg or canvas.
     * @returns {Promise<{ url: string, label: string }|null>}
     */
    async function imageSource(el) {
        if (el.localName === 'img') {
            const url = el.currentSrc || el.src;
            // Skip 1x1 spacers.
            if (!url || (el.complete && el.naturalWidth <= 2 && el.naturalHeight <= 2)) return null;
            return { url: url.startsWith('blob:') ? await readBlobImage(url, el) : url, label: labelOf(el) };
        }
        if (el.localName === 'canvas') {
            return { url: canvasToDataUrl(el), label: labelOf(el) };
        }
        if (el.localName === 'svg') {
            return { url: svgToDataUrl(el), label: labelOf(el) };
        }
        return null;
    }

    /**
     * Linked image file first (Reddit shows GIFs as a video inside a link to the GIF),
     * then the poster, then the current frame.
     * @param {HTMLVideoElement} video
     * @returns {{ url: string, label: string }|null}
     */
    function videoSource(video) {
        const linked = linkedImage(video);
        if (linked) return { url: linked, label: labelOf(video) };
        // With poster="" video.poster returns the page URL.
        if (video.getAttribute('poster')) return { url: video.poster, label: labelOf(video) };
        if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;

        return { url: drawToDataUrl(video, video.videoWidth, video.videoHeight), label: labelOf(video) };
    }

    /**
     * Like closest('a'), but also goes up through shadow roots.
     * @param {Element} el
     * @returns {string|null} The link, if it points to an image file.
     */
    function linkedImage(el) {
        for (let node = el; node; node = node.parentElement ?? node.getRootNode().host) {
            if (node.localName === 'a' && typeof node.href === 'string' && node.href) {
                try {
                    return IMAGE_FILE.test(new URL(node.href).pathname) ? node.href : null;
                } catch {
                    return null;
                }
            }
        }
        return null;
    }

    function backgroundSource(el) {
        const match = getComputedStyle(el).backgroundImage.match(/url\(["']?(.*?)["']?\)/);
        return match ? { url: match[1], label: labelOf(el) } : null;
    }

    /**
     * Transparent overlays and WebGL canvases read back empty.
     * @param {HTMLCanvasElement} canvas
     */
    function isBlank(canvas) {
        const sample = document.createElement('canvas');
        sample.width = 32;
        sample.height = 32;
        const ctx = sample.getContext('2d');
        try {
            ctx.drawImage(canvas, 0, 0, 32, 32);
            return !ctx.getImageData(0, 0, 32, 32).data.some((value, i) => i % 4 === 3 && value > 0);
        } catch {
            // Tainted, canvasToDataUrl reports that.
            return false;
        }
    }

    /**
     * Reads an image the page made itself. Its blob: URL only works inside the page.
     * @param {string}           url
     * @param {HTMLImageElement} img
     * @returns {Promise<string>} data: URL
     */
    async function readBlobImage(url, img) {
        try {
            const blob = await (await fetch(url)).blob();
            return await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
            });
        } catch {
            // Firefox content scripts can't fetch the page's blobs.
            return drawToDataUrl(img, img.naturalWidth, img.naturalHeight);
        }
    }

    /**
     * Draws an image or video frame and returns it as a PNG data: URL.
     */
    function drawToDataUrl(source, width, height) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(source, 0, 0);
        return canvasToDataUrl(canvas);
    }

    function canvasToDataUrl(canvas) {
        try {
            return canvas.toDataURL('image/png');
        } catch {
            throw Object.assign(new Error('tainted'), { key: 'errorCanvasTainted' });
        }
    }

    /**
     * Turns an inline SVG into a standalone file, at the size it has on screen.
     * @param {SVGSVGElement} svg
     * @returns {string} data: URL
     */
    function svgToDataUrl(svg) {
        const rect = svg.getBoundingClientRect();
        const clone = svg.cloneNode(true);
        clone.setAttribute('xmlns', SVG_NS);

        // Copy the symbols that <use href="#id"> points to.
        const defs = document.createElementNS(SVG_NS, 'defs');
        for (const use of clone.querySelectorAll('use')) {
            const id = (use.getAttribute('href') || use.getAttributeNS(XLINK_NS, 'href') || '').match(/^#(.+)/)?.[1];
            const ref = id && !clone.querySelector('#' + CSS.escape(id)) && document.getElementById(id);
            if (ref) defs.append(ref.cloneNode(true));
        }
        if (defs.childNodes.length) clone.prepend(defs);

        // Page layout styles would move or resize the drawing in its own file.
        for (const property of ['position', 'inset', 'top', 'right', 'bottom', 'left', 'margin',
            'transform', 'translate', 'rotate', 'scale', 'width', 'height']) {
            clone.style.removeProperty(property);
        }

        if (!clone.hasAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
        clone.setAttribute('width', Math.round(rect.width * devicePixelRatio));
        clone.setAttribute('height', Math.round(rect.height * devicePixelRatio));
        // For fill="currentColor".
        clone.style.color = getComputedStyle(svg).color;

        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
    }
})();
