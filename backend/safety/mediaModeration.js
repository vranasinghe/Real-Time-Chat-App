// UPG-07: Deterministic public media validation, EXIF/metadata stripping, and quarantine helpers.
//
// Security invariants:
//  - Runs ONLY on unencrypted public profile photos and unencrypted story images.
//  - NEVER weakens or attempts to inspect E2EE encrypted chat photos or encrypted voice notes.
//  - Video story uploads remain DISABLED by default (`VIDEO_STORIES_ENABLED !== "true"`) until a
//    verified transcoding and video-moderation pipeline is deployed.
//  - Strips EXIF (including GPS coordinates), XMP, IPTC, ICC comments, and PNG ancillary text/eXIf
//    chunks using pure binary parsers with zero native binary dependencies.

const { parseImageDimensions } = require("../ai/photoQuality");

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_PUBLIC_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SAFE_PNG_CHUNKS = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);
const UNSAFE_TEXT_SIGNATURES = [/<svg[\s>]/i, /<script[\s>]/i, /<!doctype\s+html/i, /<html[\s>]/i];

function detectImageType(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.length >= 6 && ["GIF87a", "GIF89a"].includes(buf.toString("ascii", 0, 6))) return "image/gif";
  return null;
}

function isVideoStoriesEnabled() {
  return process.env.VIDEO_STORIES_ENABLED === "true";
}

/**
 * Strips EXIF/XMP/IPTC/Comment segments from a JPEG buffer while preserving image scan data.
 * Keeps SOI, APP0 (JFIF only), DQT, DHT, DRI, SOF*, SOS + entropy-coded data + EOI.
 */
function stripJpegMetadata(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const parts = [Buffer.from([0xff, 0xd8])];
  let offset = 2;
  let strippedBytes = 0;

  while (offset < buf.length) {
    if (buf[offset] !== 0xff) return null;
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) break;

    const marker = buf[offset];
    offset += 1;

    // EOI
    if (marker === 0xd9) {
      parts.push(Buffer.from([0xff, 0xd9]));
      return { buffer: Buffer.concat(parts), strippedBytes };
    }
    // Standalone RST / TEM markers
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(Buffer.from([0xff, marker]));
      continue;
    }
    // SOS: copy header + entire entropy-coded scan until end
    if (marker === 0xda) {
      if (offset + 2 > buf.length) return null;
      parts.push(Buffer.from([0xff, 0xda]), buf.subarray(offset));
      return { buffer: Buffer.concat(parts), strippedBytes };
    }

    if (offset + 2 > buf.length) return null;
    const len = buf.readUInt16BE(offset);
    if (len < 2 || offset + len > buf.length) return null;

    const segment = buf.subarray(offset - 2, offset + len);
    // Strip APP1..APP15 (EXIF/GPS/XMP/ICC/Adobe) and COM (0xFE) comments.
    // Keep APP0 (0xE0) only if JFIF header, and keep all decoding tables/frames.
    const isApp1To15 = marker >= 0xe1 && marker <= 0xef;
    const isComment = marker === 0xfe;
    const isNonJfifApp0 =
      marker === 0xe0 && (len < 7 || buf.toString("ascii", offset + 2, offset + 7) !== "JFIF\0");

    if (isApp1To15 || isComment || isNonJfifApp0) {
      strippedBytes += segment.length;
    } else {
      parts.push(segment);
    }
    offset += len;
  }

  return { buffer: Buffer.concat(parts), strippedBytes };
}

/**
 * Strips all non-critical PNG metadata chunks (eXIf, tEXt, zTXt, iTXt, tIME, pHYs, etc.).
 * Retains only IHDR, PLTE, tRNS, IDAT, IEND.
 */
function stripPngMetadata(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(sig)) return null;

  const parts = [sig];
  let offset = 8;
  let sawIhdr = false;
  let sawIend = false;
  let strippedBytes = 0;

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const total = 12 + len;
    if (offset + total > buf.length) return null;

    if (type === "IHDR") sawIhdr = true;
    if (type === "IEND") sawIend = true;

    if (SAFE_PNG_CHUNKS.has(type)) {
      parts.push(buf.subarray(offset, offset + total));
    } else {
      strippedBytes += total;
    }
    offset += total;
    if (type === "IEND") break;
  }

  if (!sawIhdr || !sawIend) return null;
  return { buffer: Buffer.concat(parts), strippedBytes };
}

/**
 * Strips EXIF and XMP metadata chunks from WebP RIFF containers while updating RIFF size.
 */
function stripWebpMetadata(buf) {
  if (buf.length < 16 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") {
    return null;
  }
  const chunks = [];
  let offset = 12;
  let strippedBytes = 0;

  while (offset + 8 <= buf.length) {
    const fourcc = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const paddedSize = size + (size % 2);
    const total = 8 + paddedSize;
    if (offset + 8 + size > buf.length) return null;

    if (fourcc === "EXIF" || fourcc === "XMP ") {
      strippedBytes += Math.min(total, buf.length - offset);
    } else {
      const slice = Buffer.from(buf.subarray(offset, Math.min(offset + total, buf.length)));
      if (fourcc === "VP8X" && slice.length >= 10) {
        // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) feature flags in VP8X
        slice[8] &= ~(0x08 | 0x04);
      }
      chunks.push(slice);
    }
    offset += total;
  }

  if (!chunks.length) return null;
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "ascii");
  return { buffer: Buffer.concat([header, body]), strippedBytes };
}

/**
 * Validates and sanitizes an unencrypted public image upload:
 *  - Signature/MIME validation (JPEG/PNG/WebP; rejects SVG/HTML/polyglot)
 *  - Size limit (<= 5 MB)
 *  - Dimension verification
 *  - EXIF / metadata removal
 */
function sanitizePublicImage(buffer, { allowGif = false } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, code: "empty_image", error: "Image is empty." };
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    return { ok: false, code: "image_too_large", error: "Image is larger than 5 MB." };
  }

  // Reject HTML/SVG/script polyglots in the leading header bytes
  const headText = buffer.subarray(0, Math.min(buffer.length, 512)).toString("utf8");
  if (UNSAFE_TEXT_SIGNATURES.some((re) => re.test(headText))) {
    return { ok: false, code: "unsafe_media_signature", error: "Unsupported or unsafe image content." };
  }

  const contentType = detectImageType(buffer);
  if (!contentType || (!ALLOWED_PUBLIC_IMAGE_TYPES.has(contentType) && !(allowGif && contentType === "image/gif"))) {
    return { ok: false, code: "unsupported_format", error: "Only JPEG, PNG, or WebP images are supported." };
  }

  if (contentType === "image/gif") {
    return { ok: true, contentType, buffer, strippedBytes: 0, dimensions: null, metadataStripped: false };
  }

  const dimensions = parseImageDimensions(buffer, contentType);
  if (!dimensions || dimensions.width > 12000 || dimensions.height > 12000) {
    return { ok: false, code: "invalid_image_structure", error: "Image header is unreadable or exceeds safe dimensions." };
  }

  let stripped = null;
  if (contentType === "image/jpeg") stripped = stripJpegMetadata(buffer);
  else if (contentType === "image/png") stripped = stripPngMetadata(buffer);
  else if (contentType === "image/webp") stripped = stripWebpMetadata(buffer);

  if (!stripped || !stripped.buffer || stripped.buffer.length === 0) {
    return { ok: false, code: "corrupt_image", error: "Image could not be safely decoded and sanitized." };
  }

  return {
    ok: true,
    contentType,
    buffer: stripped.buffer,
    strippedBytes: stripped.strippedBytes,
    metadataStripped: stripped.strippedBytes > 0,
    dimensions,
  };
}

module.exports = {
  isVideoStoriesEnabled,
  sanitizePublicImage,
  stripJpegMetadata,
  stripPngMetadata,
  stripWebpMetadata,
};
