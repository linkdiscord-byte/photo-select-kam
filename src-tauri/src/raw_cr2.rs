use image::{DynamicImage, ImageFormat, ImageReader, RgbImage};
use rawloader::RawImageData;
use std::collections::HashSet;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;

const MAX_FILE_SIZE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_EMBEDDED_JPEG_BYTES: usize = 64 * 1024 * 1024;
const MAX_IFD_VISITS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodeStrategy {
    FastPreviewFirst,
    FullRawPreferred,
}

#[derive(Debug, Clone)]
pub struct DecodedPhoto {
    pub image: DynamicImage,
    pub decode_source: String,
    pub original_width: u32,
    pub original_height: u32,
}

#[derive(Debug, Clone)]
struct JpegCandidate {
    offset: u64,
    length: usize,
}

pub fn is_cr2_extension(ext: &str) -> bool {
    ext.eq_ignore_ascii_case("cr2")
}

pub fn is_supported_standard_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "bmp" | "tif" | "tiff" | "gif"
    )
}

pub fn is_supported_photo_extension(ext: &str) -> bool {
    is_supported_standard_extension(ext) || is_cr2_extension(ext)
}

pub fn decode_photo(path: &Path, strategy: DecodeStrategy) -> Result<DecodedPhoto, String> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");

    if is_cr2_extension(ext) {
        decode_cr2(path, strategy)
    } else {
        decode_standard_image(path)
    }
}

pub fn decode_standard_image(path: &Path) -> Result<DecodedPhoto, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Cannot read file metadata: {}", e))?;
    if meta.len() == 0 {
        return Err("Image file is empty (0 bytes)".into());
    }
    if meta.len() > MAX_FILE_SIZE_BYTES {
        return Err("Image file exceeds 512 MB safety limit".into());
    }

    let reader = ImageReader::open(path)
        .map_err(|e| format!("Failed to open image: {}", e))?
        .with_guessed_format()
        .map_err(|e| format!("Unrecognized image format: {}", e))?;

    let mut img = reader
        .decode()
        .map_err(|e| format!("Failed to decode image: {}", e))?;

    if let Some(orientation) = read_tiff_or_jpeg_orientation(path) {
        img = apply_exif_orientation(img, orientation);
    }

    let original_width = img.width();
    let original_height = img.height();

    Ok(DecodedPhoto {
        image: img,
        decode_source: "Direct".into(),
        original_width,
        original_height,
    })
}

pub fn decode_cr2(path: &Path, strategy: DecodeStrategy) -> Result<DecodedPhoto, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Cannot read CR2 metadata: {}", e))?;
    if meta.len() == 0 {
        return Err("CR2 file is empty (0 bytes)".into());
    }
    if meta.len() > MAX_FILE_SIZE_BYTES {
        return Err("CR2 file exceeds 512 MB safety limit".into());
    }

    if strategy == DecodeStrategy::FastPreviewFirst {
        match extract_largest_embedded_jpeg(path) {
            Ok((mut preview_img, orientation)) => {
                if let Some(orient) = orientation {
                    preview_img = apply_exif_orientation(preview_img, orient);
                }
                let original_width = preview_img.width();
                let original_height = preview_img.height();
                return Ok(DecodedPhoto {
                    image: preview_img,
                    decode_source: "Embedded JPEG Preview".into(),
                    original_width,
                    original_height,
                });
            }
            Err(preview_err) => {
                // Fall back to Stage B full RAW decoding if embedded preview is absent/corrupted
                return decode_cr2_full_raw(path).map_err(|raw_err| {
                    format!(
                        "CR2 decode failed (preview: {}; full RAW: {})",
                        preview_err, raw_err
                    )
                });
            }
        }
    }

    // FullRawPreferred: try full RAW first, fall back to embedded preview if unsupported variant
    match decode_cr2_full_raw(path) {
        Ok(decoded) => Ok(decoded),
        Err(raw_err) => match extract_largest_embedded_jpeg(path) {
            Ok((mut preview_img, orientation)) => {
                if let Some(orient) = orientation {
                    preview_img = apply_exif_orientation(preview_img, orient);
                }
                let original_width = preview_img.width();
                let original_height = preview_img.height();
                Ok(DecodedPhoto {
                    image: preview_img,
                    decode_source: "Embedded JPEG Preview".into(),
                    original_width,
                    original_height,
                })
            }
            Err(preview_err) => Err(format!(
                "CR2 decode failed (full RAW: {}; preview: {})",
                raw_err, preview_err
            )),
        },
    }
}

/// Stage A: Parses TIFF/CR2 IFDs safely without loading the whole RAW sensor payload into RAM,
/// locates all embedded JPEG previews, validates magic bytes, and decodes the largest valid JPEG.
pub fn extract_largest_embedded_jpeg(path: &Path) -> Result<(DynamicImage, Option<u16>), String> {
    let file = File::open(path).map_err(|e| format!("Failed to open CR2 file: {}", e))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("Failed to stat CR2 file: {}", e))?
        .len();

    if file_len < 16 {
        return Err("File too small to be a valid TIFF/CR2 container".into());
    }

    let mut reader = BufReader::new(file);
    let mut header = [0u8; 8];
    reader
        .read_exact(&mut header)
        .map_err(|e| format!("Failed to read TIFF header: {}", e))?;

    let little_endian = match &header[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return Err("Invalid TIFF/CR2 byte-order header".into()),
    };

    let magic = read_u16_slice(&header[2..4], little_endian);
    if magic != 42 {
        return Err("Invalid TIFF magic number (expected 42)".into());
    }

    let first_ifd_offset = read_u32_slice(&header[4..8], little_endian) as u64;
    if first_ifd_offset == 0 || first_ifd_offset >= file_len {
        return Err("Invalid IFD0 offset in CR2 header".into());
    }

    let mut queue: Vec<u64> = vec![first_ifd_offset];
    let mut visited: HashSet<u64> = HashSet::new();
    let mut candidates: Vec<JpegCandidate> = Vec::new();
    let mut primary_orientation: Option<u16> = None;

    while let Some(ifd_offset) = queue.pop() {
        if visited.len() >= MAX_IFD_VISITS {
            break;
        }
        if ifd_offset == 0 || ifd_offset + 2 > file_len || !visited.insert(ifd_offset) {
            continue;
        }

        if reader.seek(SeekFrom::Start(ifd_offset)).is_err() {
            continue;
        }

        let mut count_buf = [0u8; 2];
        if reader.read_exact(&mut count_buf).is_err() {
            continue;
        }
        let entry_count = read_u16_slice(&count_buf, little_endian) as usize;
        if entry_count == 0 || entry_count > 512 {
            continue;
        }

        let entries_bytes_len = entry_count * 12;
        if ifd_offset + 2 + (entries_bytes_len as u64) + 4 > file_len {
            continue;
        }

        let mut entries_buf = vec![0u8; entries_bytes_len + 4];
        if reader.read_exact(&mut entries_buf).is_err() {
            continue;
        }

        let mut strip_offset: Option<u64> = None;
        let mut strip_length: Option<usize> = None;
        let mut jpeg_offset: Option<u64> = None;
        let mut jpeg_length: Option<usize> = None;

        for i in 0..entry_count {
            let base = i * 12;
            let tag = read_u16_slice(&entries_buf[base..base + 2], little_endian);
            let field_type = read_u16_slice(&entries_buf[base + 2..base + 4], little_endian);
            let count = read_u32_slice(&entries_buf[base + 4..base + 8], little_endian);
            let val_bytes = &entries_buf[base + 8..base + 12];

            match tag {
                // Orientation
                0x0112 if count == 1 && primary_orientation.is_none() => {
                    let val = read_ifd_scalar(val_bytes, field_type, little_endian);
                    if (1..=8).contains(&val) {
                        primary_orientation = Some(val as u16);
                    }
                }
                // StripOffsets (used by Canon CR2 IFD0 for full-size preview JPEG)
                0x0111 if count == 1 => {
                    strip_offset = Some(read_ifd_scalar(val_bytes, field_type, little_endian));
                }
                // StripByteCounts
                0x0117 if count == 1 => {
                    let len = read_ifd_scalar(val_bytes, field_type, little_endian);
                    if len <= MAX_EMBEDDED_JPEG_BYTES as u64 {
                        strip_length = Some(len as usize);
                    }
                }
                // JPEGInterchangeFormat (used by EXIF/IFD1 thumbnail)
                0x0201 if count == 1 => {
                    jpeg_offset = Some(read_ifd_scalar(val_bytes, field_type, little_endian));
                }
                // JPEGInterchangeFormatLength
                0x0202 if count == 1 => {
                    let len = read_ifd_scalar(val_bytes, field_type, little_endian);
                    if len <= MAX_EMBEDDED_JPEG_BYTES as u64 {
                        jpeg_length = Some(len as usize);
                    }
                }
                // ExifIFDPointer or SubIFDs
                0x8769 | 0x014A if count == 1 => {
                    let sub_off = read_ifd_scalar(val_bytes, field_type, little_endian);
                    if sub_off > 0 && sub_off < file_len {
                        queue.push(sub_off);
                    }
                }
                _ => {}
            }
        }

        let next_ifd =
            read_u32_slice(&entries_buf[entries_bytes_len..entries_bytes_len + 4], little_endian)
                as u64;
        if next_ifd > 0 && next_ifd < file_len {
            queue.push(next_ifd);
        }

        if let (Some(off), Some(len)) = (strip_offset, strip_length) {
            if len >= 128 && off.saturating_add(len as u64) <= file_len {
                candidates.push(JpegCandidate {
                    offset: off,
                    length: len,
                });
            }
        }

        if let (Some(off), Some(len)) = (jpeg_offset, jpeg_length) {
            if len >= 128 && off.saturating_add(len as u64) <= file_len {
                candidates.push(JpegCandidate {
                    offset: off,
                    length: len,
                });
            }
        }
    }

    // Prefer largest embedded JPEG first (typically IFD0 full-res preview over IFD1 160x120 thumb)
    candidates.sort_by(|a, b| b.length.cmp(&a.length));

    for cand in candidates {
        if reader.seek(SeekFrom::Start(cand.offset)).is_err() {
            continue;
        }
        let mut magic_buf = [0u8; 2];
        if reader.read_exact(&mut magic_buf).is_err() {
            continue;
        }
        if magic_buf != [0xFF, 0xD8] {
            continue;
        }

        let mut jpeg_bytes = vec![0u8; cand.length];
        jpeg_bytes[0] = 0xFF;
        jpeg_bytes[1] = 0xD8;
        if reader.read_exact(&mut jpeg_bytes[2..]).is_err() {
            continue;
        }

        if let Ok(decoded) = image::load_from_memory_with_format(&jpeg_bytes, ImageFormat::Jpeg) {
            if decoded.width() > 0 && decoded.height() > 0 {
                return Ok((decoded, primary_orientation));
            }
        }
    }

    Err("No valid embedded JPEG preview found in CR2 file".into())
}

/// Stage B: Full RAW sensor decoding fallback via pure-Rust `rawloader`.
/// Performs black-level subtraction, white-balance normalization, bilinear Bayer demosaicing,
/// crop application, and sRGB gamma encoding without touching the original file.
pub fn decode_cr2_full_raw(path: &Path) -> Result<DecodedPhoto, String> {
    let raw = rawloader::decode_file(path)
        .map_err(|e| format!("rawloader decode error: {}", e))?;

    if raw.width == 0 || raw.height == 0 {
        return Err("Decoded RAW image has zero dimensions".into());
    }

    let raw_w = raw.width;
    let raw_h = raw.height;
    let total_pixels = raw_w
        .checked_mul(raw_h)
        .ok_or_else(|| "RAW image dimensions overflow".to_string())?;

    let float_pixels: Vec<f32> = match &raw.data {
        RawImageData::Integer(data) => {
            if data.len() < total_pixels {
                return Err("Truncated RAW integer pixel buffer".into());
            }
            data[..total_pixels].iter().map(|&v| v as f32).collect()
        }
        RawImageData::Float(data) => {
            if data.len() < total_pixels {
                return Err("Truncated RAW float pixel buffer".into());
            }
            data[..total_pixels].to_vec()
        }
    };

    // Normalize white balance coefficients relative to green (channel 1)
    let wb_ref = if raw.wb_coeffs[1] > 0.0 && raw.wb_coeffs[1].is_finite() {
        raw.wb_coeffs[1]
    } else {
        1.0
    };
    let wb = [
        sanitize_wb(raw.wb_coeffs[0], wb_ref),
        sanitize_wb(raw.wb_coeffs[1], wb_ref),
        sanitize_wb(raw.wb_coeffs[2], wb_ref),
        sanitize_wb(raw.wb_coeffs[3], wb_ref),
    ];

    // Linearize sensor pixels in-place
    let mut normalized = vec![0.0f32; total_pixels];
    for y in 0..raw_h {
        for x in 0..raw_w {
            let idx = y * raw_w + x;
            let c = raw.cfa.color_at(y, x).min(3);
            let black = raw.blacklevels[c] as f32;
            let white = raw.whitelevels[c] as f32;
            let range = (white - black).max(1.0);
            let v = ((float_pixels[idx] - black) / range) * wb[c];
            normalized[idx] = v.clamp(0.0, 1.0);
        }
    }

    // Apply active crop bounds safely: crops = [top, right, bottom, left]
    let top = raw.crops[0];
    let right = raw.crops[1];
    let bottom = raw.crops[2];
    let left = raw.crops[3];

    let (start_x, start_y, out_w, out_h) = if top + bottom < raw_h && left + right < raw_w {
        (left, top, raw_w - left - right, raw_h - top - bottom)
    } else {
        (0, 0, raw_w, raw_h)
    };

    if out_w < 2 || out_h < 2 {
        return Err("Cropped RAW region is too small".into());
    }

    let mut rgb_bytes = vec![0u8; out_w * out_h * 3];

    for oy in 0..out_h {
        let y = start_y + oy;
        for ox in 0..out_w {
            let x = start_x + ox;
            let center_color = raw.cfa.color_at(y, x);
            let mut sums = [0.0f32; 3];
            let mut counts = [0u32; 3];

            let y0 = y.saturating_sub(1);
            let y1 = (y + 1).min(raw_h - 1);
            let x0 = x.saturating_sub(1);
            let x1 = (x + 1).min(raw_w - 1);

            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    let c = map_cfa_to_rgb(raw.cfa.color_at(ny, nx));
                    sums[c] += normalized[ny * raw_w + nx];
                    counts[c] += 1;
                }
            }

            let center_rgb = map_cfa_to_rgb(center_color);
            let center_val = normalized[y * raw_w + x];

            let r_lin = if center_rgb == 0 {
                center_val
            } else if counts[0] > 0 {
                sums[0] / (counts[0] as f32)
            } else {
                center_val
            };
            let g_lin = if center_rgb == 1 {
                center_val
            } else if counts[1] > 0 {
                sums[1] / (counts[1] as f32)
            } else {
                center_val
            };
            let b_lin = if center_rgb == 2 {
                center_val
            } else if counts[2] > 0 {
                sums[2] / (counts[2] as f32)
            } else {
                center_val
            };

            let out_idx = (oy * out_w + ox) * 3;
            rgb_bytes[out_idx] = linear_to_srgb_u8(r_lin);
            rgb_bytes[out_idx + 1] = linear_to_srgb_u8(g_lin);
            rgb_bytes[out_idx + 2] = linear_to_srgb_u8(b_lin);
        }
    }

    let rgb_img = RgbImage::from_raw(out_w as u32, out_h as u32, rgb_bytes)
        .ok_or_else(|| "Failed to construct RGB image from RAW pixels".to_string())?;
    let mut dynamic_img = DynamicImage::ImageRgb8(rgb_img);

    if let Some(orient) = read_tiff_or_jpeg_orientation(path) {
        dynamic_img = apply_exif_orientation(dynamic_img, orient);
    }

    let final_w = dynamic_img.width();
    let final_h = dynamic_img.height();

    Ok(DecodedPhoto {
        image: dynamic_img,
        decode_source: "Full RAW Decode".into(),
        original_width: final_w,
        original_height: final_h,
    })
}

fn sanitize_wb(coeff: f32, wb_ref: f32) -> f32 {
    if coeff > 0.0 && coeff.is_finite() {
        (coeff / wb_ref).clamp(0.2, 6.0)
    } else {
        1.0
    }
}

fn map_cfa_to_rgb(cfa_color: usize) -> usize {
    match cfa_color {
        0 => 0,     // Red
        1 | 3 => 1, // Green / Emerald
        2 => 2,     // Blue
        _ => 1,
    }
}

fn linear_to_srgb_u8(v: f32) -> u8 {
    let clamped = v.clamp(0.0, 1.0);
    let srgb = if clamped <= 0.0031308 {
        12.92 * clamped
    } else {
        1.055 * clamped.powf(1.0 / 2.4) - 0.055
    };
    (srgb * 255.0).round().clamp(0.0, 255.0) as u8
}

fn read_u16_slice(bytes: &[u8], little_endian: bool) -> u16 {
    if little_endian {
        u16::from_le_bytes([bytes[0], bytes[1]])
    } else {
        u16::from_be_bytes([bytes[0], bytes[1]])
    }
}

fn read_u32_slice(bytes: &[u8], little_endian: bool) -> u32 {
    if little_endian {
        u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
    } else {
        u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
    }
}

fn read_ifd_scalar(val_bytes: &[u8], field_type: u16, little_endian: bool) -> u64 {
    match field_type {
        // SHORT (2 bytes)
        3 => {
            if little_endian {
                u16::from_le_bytes([val_bytes[0], val_bytes[1]]) as u64
            } else {
                u16::from_be_bytes([val_bytes[0], val_bytes[1]]) as u64
            }
        }
        // LONG (4 bytes) or default
        _ => read_u32_slice(val_bytes, little_endian) as u64,
    }
}

fn read_tiff_or_jpeg_orientation(path: &Path) -> Option<u16> {
    let mut file = File::open(path).ok()?;
    let mut head = [0u8; 4];
    file.read_exact(&mut head).ok()?;
    file.seek(SeekFrom::Start(0)).ok()?;

    // Direct TIFF / CR2
    if &head[0..2] == b"II" || &head[0..2] == b"MM" {
        return read_orientation_from_tiff_stream(&mut file, 0);
    }

    // JPEG EXIF APP1 marker
    if head[0..2] == [0xFF, 0xD8] {
        let len = file.metadata().ok()?.len() as usize;
        if len < 4 {
            return None;
        }
        let mut buf = vec![0u8; 65536usize.min(len)];
        file.read_exact(&mut buf).ok()?;
        let mut pos = 2usize;
        while pos + 4 < buf.len() {
            if buf[pos] != 0xFF {
                break;
            }
            let marker = buf[pos + 1];
            if marker == 0xDA || marker == 0xD9 {
                break;
            }
            let seg_len = u16::from_be_bytes([buf[pos + 2], buf[pos + 3]]) as usize;
            if seg_len < 2 || pos + 2 + seg_len > buf.len() {
                break;
            }
            if marker == 0xE1 && seg_len > 8 && &buf[pos + 4..pos + 10] == b"Exif\0\0" {
                let mut cursor = std::io::Cursor::new(&buf[pos + 10..pos + 2 + seg_len]);
                return read_orientation_from_tiff_stream(&mut cursor, 0);
            }
            pos += 2 + seg_len;
        }
    }

    None
}

fn read_orientation_from_tiff_stream<R: Read + Seek>(reader: &mut R, base_offset: u64) -> Option<u16> {
    reader.seek(SeekFrom::Start(base_offset)).ok()?;
    let mut header = [0u8; 8];
    reader.read_exact(&mut header).ok()?;
    let little_endian = match &header[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    if read_u16_slice(&header[2..4], little_endian) != 42 {
        return None;
    }
    let ifd0_off = read_u32_slice(&header[4..8], little_endian) as u64;
    reader.seek(SeekFrom::Start(base_offset + ifd0_off)).ok()?;
    let mut count_buf = [0u8; 2];
    reader.read_exact(&mut count_buf).ok()?;
    let entry_count = read_u16_slice(&count_buf, little_endian).min(256u16) as usize;
    let mut entries = vec![0u8; entry_count * 12];
    reader.read_exact(&mut entries).ok()?;

    for i in 0..entry_count {
        let base = i * 12;
        let tag = read_u16_slice(&entries[base..base + 2], little_endian);
        if tag == 0x0112 {
            let ftype = read_u16_slice(&entries[base + 2..base + 4], little_endian);
            let val = read_ifd_scalar(&entries[base + 8..base + 12], ftype, little_endian);
            if (1..=8).contains(&val) {
                return Some(val as u16);
            }
        }
    }
    None
}

fn apply_exif_orientation(img: DynamicImage, orientation: u16) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}
