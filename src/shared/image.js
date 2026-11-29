/**
 * @file image.js
 * @description Fetches an image and encodes it to the chosen format.
 * Needs a DOM, so on Chrome it runs in the offscreen document and on Firefox
 * in the background page.
 */

import { PATHS, CONSTANTS, DEFAULT_PREFS, findFormat } from './prefs.js';
import { UserError } from './errors.js';

const { TIMEOUT, FILE, GIF: GIF_CONFIG } = CONSTANTS;

/**
 * Fetches the image and returns a Blob URL ready to download. If the image
 * already is in the target format, the original file is kept as is.
 *
 * @param {object}   job
 * @param {string}   job.src                - http(s) or data: URL.
 * @param {string}   job.type               - Target format, e.g. 'png'.
 * @param {number}   job.quality            - JPG / WebP quality, 1-100.
 * @param {boolean}  job.bmpTransparency    - 32-bit BMP with alpha instead of 24-bit.
 * @param {number}   job.maxAnimationSizeMb
 * @param {Function} [onProgress]           - 0-100, GIF only.
 * @returns {Promise<{ url: string, contentDisposition: string, finalUrl: string }>}
 */
export async function processImage(job, onProgress) {
    const format = findFormat(job.type);
    if (!format) throw new UserError('errorEncodeUnsupported', job.type);

    const { blob, contentDisposition, finalUrl } = await fetchImage(job.src, format.mimeType);
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const sourceMime = sniffMimeType(head) || blob.type;

    let result;
    if (sourceMime === format.mimeType) {
        result = blob.slice(0, blob.size, format.mimeType);
    } else {
        const sizeMb = blob.size / (1024 * 1024);
        if (sizeMb > FILE.MAX_CONVERT_MB) {
            throw new UserError('errorTooLargeFile', Math.round(sizeMb), FILE.MAX_CONVERT_MB);
        }

        switch (format.encoder) {
            case 'gif':
                result = await encodeToGIF(blob, sourceMime, job.maxAnimationSizeMb, throttleProgress(onProgress));
                break;
            case 'bmp':
                result = encodeToBMP(await loadImage(blob), job.bmpTransparency);
                break;
            default:
                result = await encodeToCanvasFormat(await loadImage(blob), format, job.quality);
        }
    }

    return { url: URL.createObjectURL(result), contentDisposition, finalUrl };
}

// ─── Fetching ─────────────────────────────────────────────────────────────────

/**
 * Downloads the image, with the site's cookies, like the page itself does.
 * @param {string} src
 * @param {string} targetMime - Asked for first, so CDNs that pick the format by
 *                              the Accept header can send it as is.
 * @returns {Promise<{ blob: Blob, contentDisposition: string, finalUrl: string }>}
 */
async function fetchImage(src, targetMime) {
    // Images the page made itself; only the content script can read them.
    if (src.startsWith('blob:')) throw new UserError('errorReloadPage');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT.FETCH_MS);

    let res;
    try {
        // No WebP / AVIF unless asked for, or such CDNs send them instead of the original.
        res = await fetch(src, {
            headers: { Accept: `${targetMime},image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.5` },
            credentials: 'include',
            signal: controller.signal,
        });
    } catch (err) {
        if (err.name === 'AbortError') throw new UserError('errorFetchTimeout', TIMEOUT.FETCH_MS / 1000);
        throw new UserError('errorFetchFailed');
    } finally {
        // Slow downloads are handled by the stall timeout in background.js.
        clearTimeout(timeoutId);
    }

    if (!res.ok) throw new UserError('errorHttp', res.status);

    const blob = await res.blob();
    if (!blob.size) throw new UserError('errorEmptyResponse');

    return {
        blob,
        contentDisposition: res.headers.get('Content-Disposition') ?? '',
        finalUrl: res.url,
    };
}

/**
 * Detects the image type from magic bytes.
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
export function sniffMimeType(bytes) {
    const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));

    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'image/jpeg';
    if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
    if (ascii(0, 3) === 'GIF') return 'image/gif';
    if (ascii(0, 2) === 'BM') return 'image/bmp';
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
    if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return 'image/avif';

    return null;
}

// ─── Encoders ─────────────────────────────────────────────────────────────────

/**
 * Uses onload, because img.decode() never resolves in an offscreen document.
 * @param {Blob} blob
 * @returns {Promise<HTMLImageElement>}
 */
function loadImage(blob) {
    const url = URL.createObjectURL(blob);
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new UserError('errorNotAnImage'));
        img.src = url;
    }).finally(() => URL.revokeObjectURL(url));
}

/**
 * A canvas that is too big fails silently, so check the size first.
 */
function checkCanvasSize(width, height) {
    if (!width || !height) throw new UserError('errorNoSize');
    if (width * height > FILE.MAX_CANVAS_PIXELS) throw new UserError('errorTooManyPixels', `${width} x ${height}`);
}

/**
 * Draws the image on a new canvas.
 * @param {HTMLImageElement} img
 * @param {boolean}          whiteBackground - Fill transparent areas with white.
 * @returns {HTMLCanvasElement}
 */
function drawToCanvas(img, whiteBackground) {
    checkCanvasSize(img.naturalWidth, img.naturalHeight);

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new UserError('errorTooManyPixels', `${canvas.width} x ${canvas.height}`);

    if (whiteBackground) {
        ctx.fillStyle = FILE.DEFAULT_BACKGROUND;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0);
    return canvas;
}

/**
 * Encodes JPG, PNG and WebP with the Canvas API.
 * @param {HTMLImageElement} img
 * @param {object}           format  - Entry from SUPPORTED_FORMATS.
 * @param {number}           quality - 1-100, ignored for PNG.
 * @returns {Promise<Blob>}
 */
function encodeToCanvasFormat(img, format, quality) {
    const canvas = drawToCanvas(img, format.needsWhiteBackground);

    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (!blob) reject(new UserError('errorEncodeFailed'));
            // Browsers quietly fall back to PNG for formats they can't encode.
            else if (blob.type !== format.mimeType) reject(new UserError('errorEncodeUnsupported', format.label));
            else resolve(blob);
        }, format.mimeType, quality / 100);
    });
}

/**
 * Encodes an uncompressed BMP, stored bottom-up with rows padded to 4 bytes.
 * By default it's 24-bit with a BITMAPINFOHEADER, which every program can open.
 * With withAlpha it's 32-bit with a BITMAPV4HEADER, which old programs may not.
 *
 * @param {HTMLImageElement} img
 * @param {boolean}          withAlpha
 * @returns {Blob}
 */
function encodeToBMP(img, withAlpha) {
    const canvas = drawToCanvas(img, !withAlpha);
    const { width, height } = canvas;
    const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;

    const bytesPerPixel = withAlpha ? 4 : 3;
    const rowSize = Math.ceil((width * bytesPerPixel) / 4) * 4;
    const infoHeaderSize = withAlpha ? 108 : 40;
    const headerSize = 14 + infoHeaderSize;
    const imageSize = rowSize * height;
    const buffer = new ArrayBuffer(headerSize + imageSize);
    const view = new DataView(buffer);
    const out = new Uint8Array(buffer);

    // BITMAPFILEHEADER
    view.setUint16(0, 0x4D42, true);         // "BM"
    view.setUint32(2, buffer.byteLength, true);
    view.setUint32(10, headerSize, true);

    // BITMAPINFOHEADER
    view.setUint32(14, infoHeaderSize, true);
    view.setInt32(18, width, true);
    view.setInt32(22, height, true);         // positive height = bottom-up
    view.setUint16(26, 1, true);             // planes
    view.setUint16(28, bytesPerPixel * 8, true);
    view.setUint32(30, withAlpha ? 3 : 0, true); // BI_BITFIELDS or BI_RGB
    view.setUint32(34, imageSize, true);
    view.setInt32(38, 2835, true);           // 72 DPI horizontal
    view.setInt32(42, 2835, true);           // 72 DPI vertical

    // BITMAPV4HEADER extension
    if (withAlpha) {
        view.setUint32(54, 0x00FF0000, true); // Red mask
        view.setUint32(58, 0x0000FF00, true); // Green mask
        view.setUint32(62, 0x000000FF, true); // Blue mask
        view.setUint32(66, 0xFF000000, true); // Alpha mask
        view.setUint32(70, 0x73524742, true); // sRGB "BGRs" color space
    }

    for (let y = 0; y < height; y++) {
        let src = (height - 1 - y) * width * 4;
        let dst = headerSize + y * rowSize;
        for (let x = 0; x < width; x++, src += 4) {
            out[dst++] = pixels[src + 2];    // B
            out[dst++] = pixels[src + 1];    // G
            out[dst++] = pixels[src];        // R
            if (withAlpha) out[dst++] = pixels[src + 3];
        }
    }

    return new Blob([buffer], { type: 'image/bmp' });
}

/**
 * Reports progress in 5% steps at most, to avoid spamming messages.
 * @param {Function} [onProgress]
 * @returns {(percent: number) => void}
 */
function throttleProgress(onProgress) {
    let lastReported = -5;
    return (percent) => {
        if (!onProgress || percent < lastReported + 5) return;
        lastReported = percent;
        onProgress(percent);
    };
}

/**
 * Encodes a GIF. Animated sources (WebP, APNG, AVIF) are decoded frame by frame
 * with ImageDecoder. Without it, only a single frame is saved.
 * Progress: decoding 0-50%, encoding 50-100%.
 *
 * @param {Blob}     blob
 * @param {string}   mimeType
 * @param {number}   maxAnimationSizeMb
 * @param {Function} report
 * @returns {Promise<Blob>}
 */
async function encodeToGIF(blob, mimeType, maxAnimationSizeMb, report) {
    if (typeof GIF === 'undefined') throw new UserError('errorGifLibrary');

    const canDecodeFrames = typeof ImageDecoder !== 'undefined'
        && await ImageDecoder.isTypeSupported(mimeType);

    if (!canDecodeFrames) {
        const canvas = drawToCanvas(await loadImage(blob), false);
        const gif = createGIF(canvas.width, canvas.height);
        addGIFFrame(gif, canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
        return renderGIF(gif, report);
    }

    const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: mimeType });

    try {
        await decoder.tracks.ready;
        const frameCount = decoder.tracks.selectedTrack.frameCount;

        // Frame 0 is decoded only once, Firefox gives a broken frame if it's decoded again.
        let { image: frame } = await decoder.decode({ frameIndex: 0 });
        const width = frame.displayWidth;
        const height = frame.displayHeight;

        const maxMb = (Number.isFinite(maxAnimationSizeMb) && maxAnimationSizeMb > 0)
            ? maxAnimationSizeMb
            : DEFAULT_PREFS.maxAnimationSizeMb;
        const estimatedMb = Math.round((width * height * 4 * frameCount) / (1024 * 1024));

        try {
            checkCanvasSize(width, height);
            if (estimatedMb > maxMb) throw new UserError('errorAnimationTooLarge', estimatedMb);
        } catch (err) {
            frame.close();
            throw err;
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const gif = createGIF(width, height);

        for (let i = 0; i < frameCount; i++) {
            if (i > 0) ({ image: frame } = await decoder.decode({ frameIndex: i }));

            ctx.clearRect(0, 0, width, height);
            ctx.drawImage(frame, 0, 0);

            // frame.duration is in microseconds, GIF delays in milliseconds.
            addGIFFrame(gif, ctx.getImageData(0, 0, width, height), {
                delay: frame.duration ? Math.round(frame.duration / 1000) : GIF_CONFIG.FALLBACK_DELAY_MS,
            });

            frame.close();
            report(Math.round(((i + 1) / frameCount) * 50));
        }

        return await renderGIF(gif, report);
    } finally {
        decoder.close();
    }
}

function createGIF(width, height) {
    return new GIF({
        workers: GIF_CONFIG.WORKERS,
        quality: GIF_CONFIG.QUALITY,
        width,
        height,
        workerScript: chrome.runtime.getURL(PATHS.GIF_WORKER),
    });
}

/**
 * Adds a frame. GIF transparency is on/off per pixel, so mostly transparent
 * pixels get the key colour, which is then marked transparent. Frames without
 * any leave it off, or the palette colour closest to the key would disappear.
 *
 * @param {GIF}       gif
 * @param {ImageData} imageData
 * @param {object}    [options] - gif.js frame options (delay).
 */
function addGIFFrame(gif, imageData, options) {
    const data = imageData.data;
    const key = GIF_CONFIG.TRANSPARENT_COLOR;
    let hasTransparency = false;

    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) {
            data[i] = key >> 16;
            data[i + 1] = (key >> 8) & 0xFF;
            data[i + 2] = key & 0xFF;
            hasTransparency = true;
        }
    }

    gif.setOption('transparent', hasTransparency ? key : null);
    gif.addFrame(imageData, options);
}

/**
 * @param {GIF}      gif
 * @param {Function} report
 * @returns {Promise<Blob>}
 */
function renderGIF(gif, report) {
    return new Promise((resolve, reject) => {
        gif.on('progress', (p) => report(50 + Math.round(p * 50)));
        gif.on('finished', resolve);
        gif.on('abort', () => reject(new UserError('errorEncodeFailed')));
        gif.render();
    });
}
