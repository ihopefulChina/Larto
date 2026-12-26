//! Decode a bounded grayscale frame. The native decoder has no image loader,
//! file path, network access or knowledge of the target web page.
use base64::{engine::general_purpose::STANDARD, Engine};
use rxing::{helpers::detect_in_luma_with_hints, BarcodeFormat, DecodeHints};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    QrCode,
    BarCode,
    Datamatrix,
    Pdf417,
}

const BARS: &[BarcodeFormat] = &[
    BarcodeFormat::CODABAR,
    BarcodeFormat::CODE_39,
    BarcodeFormat::CODE_93,
    BarcodeFormat::CODE_128,
    BarcodeFormat::EAN_8,
    BarcodeFormat::EAN_13,
    BarcodeFormat::ITF,
    BarcodeFormat::UPC_A,
    BarcodeFormat::UPC_E,
];

impl Kind {
    fn formats(self) -> &'static [BarcodeFormat] {
        match self {
            Self::QrCode => &[BarcodeFormat::QR_CODE],
            Self::BarCode => BARS,
            Self::Datamatrix => &[BarcodeFormat::DATA_MATRIX],
            Self::Pdf417 => &[BarcodeFormat::PDF_417],
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Frame {
    width: u32,
    height: u32,
    kinds: Vec<Kind>,
    pixels: String,
}

#[derive(Debug, Serialize)]
pub struct Code {
    kind: Kind,
    text: String,
}

pub fn decode(frame: Frame) -> Result<Option<Code>, &'static str> {
    const INVALID: &str = "invalid scan frame";
    let Frame {
        width,
        height,
        kinds,
        pixels,
    } = frame;
    if !(8..=1280).contains(&width)
        || !(8..=1280).contains(&height)
        || !(1..=4).contains(&kinds.len())
        || kinds.iter().collect::<HashSet<_>>().len() != kinds.len()
    {
        return Err(INVALID);
    }
    let count = (width * height) as usize;
    if pixels.len() != count.div_ceil(3) * 4 {
        return Err(INVALID);
    }
    let data = STANDARD.decode(pixels).map_err(|_| INVALID)?;
    if data.len() != count {
        return Err(INVALID);
    }
    let mut hints = DecodeHints {
        PossibleFormats: Some(
            kinds
                .iter()
                .flat_map(|kind| kind.formats().iter().copied())
                .collect(),
        ),
        ..DecodeHints::default()
    };
    let Ok(found) = detect_in_luma_with_hints(data, width, height, None, &mut hints) else {
        return Ok(None);
    };
    let Some(kind) = kinds
        .into_iter()
        .find(|kind| kind.formats().contains(found.getBarcodeFormat()))
    else {
        return Ok(None);
    };
    let text = found.getText();
    if text.is_empty() || text.encode_utf16().count() > 8192 {
        return Ok(None);
    }
    Ok(Some(Code {
        kind,
        text: text.to_owned(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn blank() -> Frame {
        Frame {
            width: 48,
            height: 48,
            kinds: vec![Kind::QrCode],
            pixels: STANDARD.encode([255u8; 48 * 48]),
        }
    }

    #[test]
    fn scan_checks_dimensions_and_accepts_only_exact_gray_frames() {
        assert!(decode(blank()).unwrap().is_none());
        for frame in [
            Frame {
                width: u32::MAX,
                ..blank()
            },
            Frame {
                height: 0,
                ..blank()
            },
            Frame {
                width: 1281,
                ..blank()
            },
            Frame {
                pixels: STANDARD.encode([1u8; 48 * 48 - 1]),
                ..blank()
            },
            Frame {
                pixels: "!".repeat(3072),
                ..blank()
            },
            Frame {
                kinds: vec![],
                ..blank()
            },
            Frame {
                kinds: vec![Kind::BarCode; 2],
                ..blank()
            },
        ] {
            assert_eq!(decode(frame).unwrap_err(), "invalid scan frame");
        }
    }

    #[test]
    fn scan_maps_only_requested_families() {
        let mut seen = HashSet::new();
        for name in ["qrCode", "barCode", "datamatrix", "pdf417"] {
            let kind: Kind = serde_json::from_value(name.into()).unwrap();
            assert_eq!(serde_json::to_value(kind).unwrap(), name);
            for format in kind.formats() {
                assert!(seen.insert(format));
            }
        }
        assert_eq!(seen.len(), 12);
    }
}
