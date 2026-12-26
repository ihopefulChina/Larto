//! One startup snapshot. Chrome accepts language lists, the shell a BCP 47
//! tag and the bundled inspector a resource name. System keeps the actual
//! browser preferences even if the shell only supports a subset of languages.
use crate::settings::Language;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Request {
    system_locale: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    language: Language,
    locale: &'static str,
    accept_language: String,
    dev_tools: &'static str,
}

fn profile(language: Language, native: bool) -> Profile {
    let tag = language.wire_name();
    let base = tag.split('-').next().unwrap_or(tag);
    Profile {
        language,
        locale: if native { "" } else { tag },
        accept_language: if native {
            String::new()
        } else {
            format!("{tag},{base}")
        },
        dev_tools: if language == Language::ZhCn {
            "zh"
        } else {
            "en-US"
        },
    }
}

pub fn profiles(request: Request) -> Option<std::collections::BTreeMap<&'static str, Profile>> {
    use Language::*;
    let locale = request.system_locale;
    if locale.len() > 128
        || !locale
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    let system = if locale.split(['-', '_']).next()?.eq_ignore_ascii_case("zh") {
        ZhCn
    } else {
        EnUs
    };
    Some(
        [
            (System.wire_name(), profile(system, true)),
            (ZhCn.wire_name(), profile(ZhCn, false)),
            (EnUs.wire_name(), profile(EnUs, false)),
        ]
        .into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn system_preserves_native_preferences_and_explicit_choices_are_stable() {
        for (name, lang) in [
            ("zh-Hans-CN", "zh-CN"),
            ("ZH_TW", "zh-CN"),
            ("zh", "zh-CN"),
            ("en-GB", "en-US"),
            ("fr", "en-US"),
            ("", "en-US"),
        ] {
            let table = profiles(Request {
                system_locale: name.into(),
            })
            .unwrap();
            assert_eq!(table["system"].language.wire_name(), lang);
            assert_eq!(table["system"].accept_language, "");
            assert_eq!(table["system"].locale, "");
            assert_eq!(table["zh-CN"].dev_tools, "zh");
            assert_eq!(table["zh-CN"].accept_language, "zh-CN,zh");
            assert_eq!(table["en-US"].accept_language, "en-US,en");
        }
    }
}
