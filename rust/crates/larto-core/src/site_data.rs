//! The host owns the origin, session and cookie jar. Only selections, lengths and row references cross RPC.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    WebStorage,
    #[serde(rename = "indexedDB")]
    IndexedDb,
    CacheStorage,
    ServiceWorkers,
    FileSystems,
}

#[derive(Deserialize)]
#[serde(tag = "scope", rename_all = "camelCase", deny_unknown_fields)]
pub enum Selection {
    Cache {},
    All {},
    Origin { kinds: Vec<Kind> },
}

#[derive(Default, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    caches: bool,
    partition: bool,
    data_types: Vec<&'static str>,
    cache_storage: bool,
}

pub fn plan(selection: Selection) -> Option<Plan> {
    use Kind::*;
    let mut result = Plan::default();
    match selection {
        Selection::Cache {} => result.caches = true,
        Selection::All {} => {
            result.caches = true;
            result.partition = true;
        }
        Selection::Origin { kinds } => {
            // clearData(localStorage) covers sessionStorage too. Cache Storage is
            // only exposed by clearStorageData. Never include domain-wide cookies.
            for (kind, api) in [
                (WebStorage, "localStorage"),
                (IndexedDb, "indexedDB"),
                (ServiceWorkers, "serviceWorkers"),
                (FileSystems, "fileSystems"),
            ] {
                if kinds.contains(&kind) {
                    result.data_types.push(api);
                }
            }
            result.cache_storage = kinds.contains(&CacheStorage);
            if kinds.is_empty()
                || kinds.len() != result.data_types.len() + usize::from(result.cache_storage)
            {
                return None;
            }
        }
    }
    Some(result)
}

// DOM storage strings are UTF-16. These figures describe the payload,
// not disk usage or remaining Chromium quota. Keep stable ties in page order.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Inventory {
    local: Vec<(u32, u32)>,
    session: Vec<(u32, u32)>,
    comparison: Option<Comparison>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Comparison {
    local: Lineage,
    session: Lineage,
}

/// One entry for each live row. The isolated world checks exact key and
/// value equality, including the part beyond the visible preview.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Lineage {
    previous_count: usize,
    links: Vec<Option<(usize, bool)>>,
    complete: bool,
}

#[derive(Debug, Serialize)]
struct Changes {
    current: Vec<Option<usize>>,
    added: Vec<usize>,
    modified: Vec<usize>,
    removed: Vec<usize>,
    complete: bool,
}

impl Lineage {
    fn changes(self, count: usize) -> Option<Changes> {
        if self.previous_count > 4096 || self.links.len() != count {
            return None;
        }
        let mut result = Changes {
            current: vec![None; self.previous_count],
            added: Vec::new(),
            modified: Vec::new(),
            removed: Vec::new(),
            complete: self.complete,
        };
        for (index, link) in self.links.into_iter().enumerate() {
            if let Some((previous, changed)) = link {
                if result.current.get_mut(previous)?.replace(index).is_some() {
                    return None;
                }
                if self.complete && changed {
                    result.modified.push(index);
                }
            } else if self.complete {
                result.added.push(index);
            }
        }
        // Missing from a capped sample is not evidence of deletion.
        if self.complete {
            result.removed = result
                .current
                .iter()
                .enumerate()
                .filter_map(|(i, row)| row.is_none().then_some(i))
                .collect();
        }
        Some(result)
    }
}

#[derive(Serialize)]
pub struct Usage {
    local: AreaUsage,
    session: AreaUsage,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AreaUsage {
    bytes: u64,
    sizes: Vec<u64>,
    largest_first: Vec<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    changes: Option<Changes>,
}

fn measure(rows: Vec<(u32, u32)>) -> Option<AreaUsage> {
    if rows.len() > 4096 {
        return None;
    }
    let sizes: Vec<u64> = rows
        .into_iter()
        .map(|(k, v)| 2 * (u64::from(k) + u64::from(v)))
        .collect();
    let mut largest_first: Vec<_> = (0..sizes.len()).collect();
    largest_first.sort_by_key(|i| std::cmp::Reverse(sizes[*i]));
    Some(AreaUsage {
        bytes: sizes.iter().sum(),
        sizes,
        largest_first,
        changes: None,
    })
}

impl Inventory {
    pub fn usage(self) -> Option<Usage> {
        let mut local = measure(self.local)?;
        let mut session = measure(self.session)?;
        if let Some(previous) = self.comparison {
            local.changes = Some(previous.local.changes(local.sizes.len())?);
            session.changes = Some(previous.session.changes(session.sizes.len())?);
        }
        Some(Usage {
            bytes: local.bytes + session.bytes,
            local,
            session,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguish_reordering_and_same_length_edits_from_additions_and_removals() {
        for complete in [false, true] {
            let diff = Lineage {
                previous_count: 4,
                links: vec![Some((2, true)), None, Some((0, false))],
                complete,
            }
            .changes(3)
            .unwrap();
            assert_eq!(diff.current, vec![Some(2), None, Some(0), None]);
            if complete {
                assert_eq!(diff.modified, vec![0]);
                assert_eq!(diff.added, vec![1]);
                assert_eq!(diff.removed, vec![1, 3]);
            } else {
                assert!(
                    diff.added.is_empty() && diff.removed.is_empty() && diff.modified.is_empty()
                );
            }
        }
    }

    #[test]
    fn every_nonempty_origin_selection_stays_local() {
        use Kind::*;
        let all = [
            WebStorage,
            IndexedDb,
            CacheStorage,
            ServiceWorkers,
            FileSystems,
        ];
        for mask in 1u32..32 {
            let kinds = all
                .iter()
                .enumerate()
                .filter_map(|(i, kind)| (mask & (1 << i) != 0).then_some(*kind))
                .collect();
            let p = plan(Selection::Origin { kinds }).unwrap();
            assert!(!p.caches && !p.partition && !p.data_types.contains(&"cookies"));
            assert_eq!(p.cache_storage, mask & 4 != 0);
            assert_eq!(
                p.data_types.len() + usize::from(p.cache_storage),
                mask.count_ones() as usize
            );
        }
    }
}
