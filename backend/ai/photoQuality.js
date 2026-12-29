// UPG-06: Deterministic profile photo quality checks.
//
// Strictly deterministic & privacy-respecting:
//   - Format validation from file magic bytes (JPEG / PNG / WebP only)
//   - Resolution extraction from PNG (IHDR), JPEG (SOF0/SOF2), and WebP (VP8/VP8L/VP8X) headers
//   - Duplicate detection via SHA-256 hash against the member's own uploaded photos
//   - Blur / low-detail heuristic:
//       * PNG: exact pixel luminance gradient variance (after zlib inflate of IDAT chunks)
//       * JPEG / WebP: deterministic bits-per-pixel compression-density proxy
//
// EXPLICIT NON-GOALS (Enforced by Design):
//   - NEVER scores physical attractiveness
//   - NEVER infers age, ethnicity, gender, sexuality, emotion, or personality traits from photos

const crypto = require("crypto");
const zlib = require("zlib");

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_PROFILE_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function detectImageType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.length >= 6 && ["GIF87a", "GIF89a"].includes(buf.toString("ascii", 0, 6))) return "image/gif";
  return null;
}
const MIN_WIDTH = 400;
const MIN_HEIGHT = 400;
const RECOMMENDED_MIN_DIMENSION = 600;
const MAX_ASPECT_RATIO = 3.0;
const PNG_SHARPNESS_BLUR_THRESHOLD = 4.5; // mean absolute luminance gradient per pixel (0..255 scale)
const COMPRESSED_BPP_BLUR_THRESHOLD = 0.08; // bits per pixel threshold for severely flat/blurred JPEG/WebP

function parsePngDimensions(buf) {
  if (buf.length < 24) return null;
  if (buf.toString("ascii", 12, 16) !== "IHDR") return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  if (!width || !height) return null;
  return { width, height, bitDepth, colorType };
}

function parseJpegDimensions(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;
    const marker = buf[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
    if (offset + 2 > buf.length) break;
    const length = buf.readUInt16BE(offset);
    if (length < 2 || offset + length > buf.length) break;

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && length >= 7) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return { width, height };
    }
    offset += length;
  }
  return null;
}

function parseWebpDimensions(buf) {
  if (buf.length < 30) return null;
  const chunk = buf.toString("ascii", 12, 16);
  if (chunk === "VP8X" && buf.length >= 30) {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { width, height };
  }
  if (chunk === "VP8 " && buf.length >= 30) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return width && height ? { width, height } : null;
  }
  if (chunk === "VP8L" && buf.length >= 25) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { width, height };
  }
  return null;
}

function parseImageDimensions(buf, contentType) {
  if (contentType === "image/png") return parsePngDimensions(buf);
  if (contentType === "image/jpeg") return parseJpegDimensions(buf);
  if (contentType === "image/webp") return parseWebpDimensions(buf);
  return null;
}

/**
 * Deterministic PNG sharpness metric: inflates IDAT chunks for standard 8-bit RGB/RGBA/Grayscale PNGs
 * and computes mean absolute spatial luminance gradient (bounded to <= 256x256 sample grid for speed).
 */
function measurePngSharpness(buf, meta) {
  if (!meta || meta.bitDepth !== 8 || ![0, 2, 6].includes(meta.colorType)) return null;
  const channels = meta.colorType === 0 ? 1 : meta.colorType === 2 ? 3 : 4;
  // Guard memory on huge PNGs (> 16 megapixels)
  if (meta.width * meta.height > 16_000_000) return null;

  const idatParts = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    if (offset + 12 + len > buf.length) break;
    if (type === "IDAT") {
      idatParts.push(buf.subarray(offset + 8, offset + 8 + len));
    }
    offset += 12 + len;
  }
  if (!idatParts.length) return null;

  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idatParts));
  } catch {
    return null;
  }

  const stride = meta.width * channels;
  const rowBytes = stride + 1;
  if (raw.length < rowBytes * meta.height) return null;

  // Unfilter PNG scanlines (0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth)
  const pixels = new Uint8Array(meta.width * meta.height * channels);
  for (let y = 0; y < meta.height; y++) {
    const filter = raw[y * rowBytes];
    const srcRow = y * rowBytes + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[dstRow + x - channels] : 0;
      const b = y > 0 ? pixels[dstRow - stride + x] : 0;
      const c = y > 0 && x >= channels ? pixels[dstRow - stride + x - channels] : 0;
      let val = raw[srcRow + x];
      if (filter === 1) val = (val + a) & 0xff;
      else if (filter === 2) val = (val + b) & 0xff;
      else if (filter === 3) val = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        val = (val + pr) & 0xff;
      }
      pixels[dstRow + x] = val;
    }
  }

  const stepX = Math.max(1, Math.floor(meta.width / 128));
  const stepY = Math.max(1, Math.floor(meta.height / 128));
  const luma = (px, py) => {
    const idx = (py * meta.width + px) * channels;
    if (channels === 1) return pixels[idx];
    return 0.299 * pixels[idx] + 0.587 * pixels[idx + 1] + 0.114 * pixels[idx + 2];
  };

  let gradSum = 0;
  let samples = 0;
  for (let y = 0; y + stepY < meta.height; y += stepY) {
    for (let x = 0; x + stepX < meta.width; x += stepX) {
      const l = luma(x, y);
      const gx = Math.abs(luma(x + stepX, y) - l);
      const gy = Math.abs(luma(x, y + stepY) - l);
      gradSum += (gx + gy) / 2;
      samples += 1;
    }
  }
  return samples > 0 ? Number((gradSum / samples).toFixed(2)) : null;
}

/**
 * Pure deterministic quality evaluation for an uploaded photo buffer.
 * `existingHashes`: optional Set<string> of SHA-256 hashes already uploaded by this member.
 */
function analyzePhotoBuffer(buffer, { existingHashes = new Set() } = {}) {
  const issues = [];
  const warnings = [];

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return {
      ok: false,
      method: "deterministic",
      format: null,
      bytes: 0,
      sha256: null,
      dimensions: null,
      duplicate: false,
      blur_check: { status: "skipped", metric: null, method: "none" },
      issues: [{ code: "empty_file", message: "Image file is empty." }],
      warnings: [],
      attributes_inferred: false,
    };
  }

  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const duplicate = existingHashes.has(sha256);
  if (duplicate) {
    issues.push({
      code: "duplicate_upload",
      message: "You already uploaded this exact photo. Try adding a different photo for variety.",
    });
  }

  if (buffer.length > MAX_IMAGE_BYTES) {
    issues.push({
      code: "file_too_large",
      message: "Image exceeds the 5 MB upload limit.",
    });
  }

  const format = detectImageType(buffer);
  if (!format || !ALLOWED_PROFILE_PHOTO_TYPES.has(format)) {
    issues.push({
      code: "unexpected_format",
      message: "Only JPEG, PNG, or WebP profile photos are supported.",
    });
    return {
      ok: false,
      method: "deterministic",
      format,
      bytes: buffer.length,
      sha256,
      dimensions: null,
      duplicate,
      blur_check: { status: "skipped", metric: null, method: "none" },
      issues,
      warnings,
      attributes_inferred: false,
    };
  }

  const dims = parseImageDimensions(buffer, format);
  if (!dims) {
    issues.push({
      code: "unreadable_dimensions",
      message: "Could not verify image dimensions. Please choose another JPEG, PNG, or WebP photo.",
    });
  } else {
    if (dims.width < MIN_WIDTH || dims.height < MIN_HEIGHT) {
      issues.push({
        code: "insufficient_resolution",
        message: `Resolution is too low (${dims.width}×${dims.height}). Use a photo at least ${MIN_WIDTH}×${MIN_HEIGHT} pixels.`,
      });
    } else if (dims.width < RECOMMENDED_MIN_DIMENSION || dims.height < RECOMMENDED_MIN_DIMENSION) {
      warnings.push({
        code: "moderate_resolution",
        message: `Photo is ${dims.width}×${dims.height}. Photos ${RECOMMENDED_MIN_DIMENSION}×${RECOMMENDED_MIN_DIMENSION} or larger look sharper on profile cards.`,
      });
    }

    const ratio = Math.max(dims.width / dims.height, dims.height / dims.width);
    if (ratio > MAX_ASPECT_RATIO) {
      warnings.push({
        code: "extreme_aspect_ratio",
        message: "This photo is very wide or tall and may crop heavily on profile cards.",
      });
    }
  }

  // Deterministic blur / low-detail check
  let blurCheck = { status: "ok", metric: null, method: "none" };
  if (dims) {
    if (format === "image/png") {
      const sharpness = measurePngSharpness(buffer, dims);
      if (sharpness !== null) {
        const likelyBlurry = sharpness < PNG_SHARPNESS_BLUR_THRESHOLD;
        blurCheck = {
          status: likelyBlurry ? "likely_blurry" : "ok",
          metric: sharpness,
          threshold: PNG_SHARPNESS_BLUR_THRESHOLD,
          method: "png_luminance_gradient",
        };
        if (likelyBlurry) {
          warnings.push({
            code: "likely_blurry",
            message: "This photo looks very soft or blurry. Consider choosing a sharper image.",
          });
        }
      }
    } else {
      const bpp = Number(((buffer.length * 8) / (dims.width * dims.height)).toFixed(4));
      const likelyBlurry = bpp < COMPRESSED_BPP_BLUR_THRESHOLD;
      blurCheck = {
        status: likelyBlurry ? "likely_blurry" : "ok",
        metric: bpp,
        threshold: COMPRESSED_BPP_BLUR_THRESHOLD,
        method: "compression_density_proxy",
      };
      if (likelyBlurry) {
        warnings.push({
          code: "likely_blurry",
          message: "This photo has very low detail and may appear blurry or heavily compressed.",
        });
      }
    }
  }

  return {
    ok: issues.length === 0,
    method: "deterministic",
    format,
    bytes: buffer.length,
    sha256,
    dimensions: dims ? { width: dims.width, height: dims.height } : null,
    duplicate,
    blur_check: blurCheck,
    issues,
    warnings,
    attributes_inferred: false,
  };
}

module.exports = {
  analyzePhotoBuffer,
  parseImageDimensions,
  measurePngSharpness,
  MIN_WIDTH,
  MIN_HEIGHT,
  PNG_SHARPNESS_BLUR_THRESHOLD,
  COMPRESSED_BPP_BLUR_THRESHOLD,
};
