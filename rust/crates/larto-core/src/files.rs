//! H5 file operations are planned on sizes and options. No host paths, identities
//! or file contents are part of this protocol. Only the owner of a file can do I/O.
use serde::Deserialize;
use serde_json::{json, Value};

const MIB: u64 = 1024 * 1024;
const SINGLE_READ: u64 = 10 * MIB;
const PC_READ: u64 = 40 * MIB;
const STORAGE: u64 = 200 * MIB;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Ios,
    Android,
    Pc,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Read {
        platform: Platform,
        size: u64,
        position: u64,
        length: Option<u64>,
        encoding: Option<String>,
        active: u64,
    },
    Pick {
        platform: Platform,
        images: bool,
        limit: Option<u64>,
        system: bool,
        album: bool,
        original: bool,
        compressed: bool,
    },
    Media {
        platform: Platform,
        legacy: bool,
        images: bool,
        videos: bool,
        album: bool,
        limit: Option<u64>,
        duration: Option<u64>,
        original: bool,
        compressed: bool,
    },
    Video {
        width: u32,
        height: u32,
        millis: u64,
        size: u64,
        seconds: Option<u64>,
        compress: bool,
    },
    Store {
        used: u64,
        size: u64,
    },
}

fn error(errno: u32) -> Value {
    json!({"errno":errno})
}

impl Request {
    pub fn plan(self) -> Value {
        match self {
            Self::Read {
                platform,
                size,
                position,
                length,
                encoding,
                active,
            } => {
                if position > size || (size != 0 && position == size) {
                    return error(104);
                }
                let encoding = match encoding.as_deref() {
                    None => "arraybuffer",
                    Some("utf8" | "utf-8") => "utf8",
                    Some("base64") => "base64",
                    Some("hex") => "hex",
                    Some("ascii") if platform != Platform::Pc => "ascii",
                    Some("binary" | "latin1") if platform != Platform::Pc => "latin1",
                    Some("ucs2" | "ucs-2" | "utf16le" | "utf-16le") if platform != Platform::Pc => {
                        "utf16le"
                    }
                    _ => return error(104),
                };
                let requested = length.unwrap_or(size - position);
                if requested > SINGLE_READ {
                    return error(210);
                }
                let bytes = requested.min(size - position);
                if platform == Platform::Pc && bytes.saturating_add(active) > PC_READ {
                    return error(208);
                }
                json!({"offset":position,"bytes":bytes,"encoding":encoding})
            }
            Self::Pick {
                platform,
                images,
                limit,
                system,
                album,
                original,
                compressed,
            } => {
                if limit == Some(0)
                    || (images && (limit.unwrap_or(9) > 20 || (!original && !compressed)))
                {
                    return error(104);
                }
                if images && !album {
                    return error(103);
                }
                let max = if images {
                    Some(limit.unwrap_or(9))
                } else if platform != Platform::Pc && system {
                    Some(1)
                } else {
                    limit
                };
                let compress = images && compressed && (platform != Platform::Pc || !original);
                json!({"max":max,"compress":compress})
            }
            Self::Media {
                platform,
                legacy,
                images,
                videos,
                album,
                limit,
                duration,
                original,
                compressed,
            } => {
                let pc = platform == Platform::Pc;
                let max = if legacy { 1 } else { limit.unwrap_or(9) };
                if !(1..=20).contains(&max)
                    || (!images && !videos)
                    || (!original && !compressed)
                    || (legacy && (images || !videos))
                {
                    return error(104);
                }
                if !album && (!pc || legacy) {
                    return error(103);
                }
                // chooseMedia's duration applies to camera recording only. Legacy
                // chooseVideo also checks the chosen clip on mobile.
                let seconds = if pc {
                    None
                } else if legacy {
                    let value = duration.unwrap_or(60);
                    if value == 0 || (value > 180 && (platform == Platform::Android || compressed))
                    {
                        return error(104);
                    }
                    Some(value)
                } else {
                    if !(3..=60).contains(&duration.unwrap_or(60)) {
                        return error(104);
                    }
                    None
                };
                json!({"max":max, "seconds":seconds, "metadata":!pc,
                    "compressImages": images && compressed && (!pc || !original),
                    "compressVideo": videos && compressed && platform == Platform::Ios})
            }
            Self::Video {
                width,
                height,
                millis,
                size,
                seconds,
                compress,
            } => {
                if size == 0 {
                    return error(1301003);
                }
                if size > STORAGE {
                    return error(208);
                }
                if width == 0
                    || height == 0
                    || width > 8192
                    || height > 8192
                    || u64::from(width) * u64::from(height) > 34_000_000
                    || millis == 0
                {
                    return error(1301011);
                }
                if seconds.is_some_and(|s| millis > s.saturating_mul(1000)) {
                    return error(1301004);
                }
                // Avoid a lossy second encode for a clip already within budget.
                let target = (width * height * 3).clamp(128_000, 2_500_000);
                let bitrate =
                    (compress && size * 8000 / millis > u64::from(target)).then_some(target);
                json!({"bitrate":bitrate})
            }
            Self::Store { used, size } => {
                let total = used.saturating_add(size);
                if total > STORAGE {
                    error(208)
                } else {
                    json!({"total":total})
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_defaults_follow_the_platform_and_invoked_api() {
        let select = |platform, legacy: bool, compressed: bool, duration| {
            Request::Media {
                platform,
                legacy,
                images: !legacy,
                videos: true,
                limit: None,
                album: true,
                duration,
                original: !compressed,
                compressed,
            }
            .plan()
        };
        use Platform::*;
        assert_eq!(
            select(Ios, true, true, None),
            json!({"max":1, "seconds":60, "metadata":true, "compressImages":false, "compressVideo":true})
        );
        assert_eq!(
            select(Pc, false, true, None),
            json!({"max":9, "seconds":null, "metadata":false, "compressImages":true, "compressVideo":false})
        );
        assert_eq!(select(Android, true, false, Some(181)), error(104));
        assert_eq!(select(Ios, true, false, Some(181))["seconds"], 181);
        assert_eq!(select(Android, false, true, Some(2)), error(104));
        assert_eq!(
            select(Android, false, true, Some(60))["seconds"],
            Value::Null
        );
    }

    #[test]
    fn video_checks_are_bounded_and_do_not_reencode_small_inputs() {
        let plan = |width, size, millis| {
            Request::Video {
                width,
                height: 720,
                size,
                millis,
                seconds: Some(60),
                compress: true,
            }
            .plan()
        };
        assert_eq!(plan(1280, 0, 1), error(1301003));
        assert_eq!(plan(1280, STORAGE + 1, 1), error(208));
        assert_eq!(plan(u32::MAX, 1000, 1), error(1301011));
        assert_eq!(plan(1280, 1000, 60_001), error(1301004));
        assert_eq!(plan(1280, 1000, 60_000), json!({"bitrate":null}));
        assert_eq!(plan(1280, 5 * MIB, 3000), json!({"bitrate":2_500_000}));
    }

    #[test]
    fn bounds_reads_before_allocation() {
        let plan = |size, position, length, active| {
            Request::Read {
                platform: Platform::Pc,
                size,
                position,
                length,
                active,
                encoding: None,
            }
            .plan()
        };
        assert_eq!(
            plan(10, 8, Some(10), 0),
            json!({"offset":8,"bytes":2,"encoding":"arraybuffer"})
        );
        assert_eq!(plan(1, 1, None, 0), error(104));
        assert_eq!(plan(1, 0, Some(u64::MAX), 0), error(210));
        assert_eq!(plan(1, 0, None, u64::MAX), error(208));
        assert_eq!(plan(0, 0, None, 0)["bytes"], 0);
        assert_eq!(
            plan(SINGLE_READ, 0, None, PC_READ - SINGLE_READ)["bytes"],
            SINGLE_READ
        );
    }

    #[test]
    fn picker_defaults_and_quotas() {
        let pick = |platform, images, limit| {
            Request::Pick {
                platform,
                images,
                limit,
                system: true,
                album: true,
                original: true,
                compressed: true,
            }
            .plan()
        };
        assert_eq!(
            pick(Platform::Ios, true, None),
            json!({"max":9,"compress":true})
        );
        assert_eq!(
            pick(Platform::Pc, true, Some(20)),
            json!({"max":20,"compress":false})
        );
        assert_eq!(pick(Platform::Android, true, Some(21)), error(104));
        assert_eq!(pick(Platform::Ios, false, Some(12))["max"], 1);
        assert_eq!(pick(Platform::Pc, false, None)["max"], Value::Null);
        assert_eq!(
            Request::Store {
                used: 0,
                size: STORAGE
            }
            .plan()["total"],
            STORAGE
        );
        assert_eq!(
            Request::Store {
                used: 1,
                size: u64::MAX
            }
            .plan(),
            error(208)
        );
    }
}
