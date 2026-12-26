//! Batch preview consumes request-local (group, value) IDs only. The group
//! identifies the same site, bridge method and title. A value includes the
//! complete normalized row, with JS response property order preserved.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::num::NonZeroU32;

type Id = NonZeroU32;
type Row = (Id, Id);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MockBatch {
    saved: Vec<Row>,
    draft: Vec<Row>,
}

#[derive(Serialize, Debug, Default, Eq, PartialEq)]
pub struct BatchChanges {
    // Positions in the draft except removed, which points to the saved list.
    added: Vec<usize>,
    updated: Vec<usize>,
    removed: Vec<usize>,
    reordered: bool,
    append: Vec<usize>,
}

impl MockBatch {
    pub fn plan(self) -> Option<BatchChanges> {
        let mut owner = HashMap::new();
        for &(group, value) in self.saved.iter().chain(&self.draft) {
            if *owner.entry(value).or_insert(group) != group {
                return None;
            }
        }

        // Match identical rows first, including repeated rows. A modified
        // namesake must never steal an exact match from a later row.
        let mut changes = BatchChanges::default();
        let mut seen = HashSet::new();
        let mut exact = HashMap::<Id, VecDeque<usize>>::new();
        for (index, &(_, value)) in self.saved.iter().enumerate() {
            exact.entry(value).or_default().push_back(index);
            seen.insert(value);
        }
        let mut pairs = vec![None; self.draft.len()];
        let mut matched = vec![false; self.saved.len()];
        for (index, &(_, value)) in self.draft.iter().enumerate() {
            if seen.insert(value) {
                changes.append.push(index);
            }
            if let Some(old) = exact.get_mut(&value).and_then(VecDeque::pop_front) {
                pairs[index] = Some(old);
                matched[old] = true;
            }
        }

        let mut groups = HashMap::<Id, VecDeque<usize>>::new();
        for (index, &(group, _)) in self.saved.iter().enumerate() {
            if !matched[index] {
                groups.entry(group).or_default().push_back(index);
            }
        }
        let mut last = None;
        for (index, &(group, _)) in self.draft.iter().enumerate() {
            let old = if let Some(old) = pairs[index] {
                old
            } else if let Some(old) = groups.get_mut(&group).and_then(VecDeque::pop_front) {
                changes.updated.push(index);
                matched[old] = true;
                old
            } else {
                changes.added.push(index);
                continue;
            };
            changes.reordered |= last.is_some_and(|previous| old < previous);
            last = Some(old);
        }
        changes.removed = (0..matched.len()).filter(|&i| !matched[i]).collect();
        Some(changes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn exact_matches_precede_edits_and_append_skips_duplicates() {
        let input: MockBatch = serde_json::from_value(json!({
            "saved":[[1,1],[1,2],[2,3],[3,4]],
            "draft":[[1,5],[1,1],[1,5],[2,3],[4,6]]
        }))
        .unwrap();
        assert_eq!(
            input.plan(),
            Some(BatchChanges {
                added: vec![2, 4],
                updated: vec![0],
                removed: vec![3],
                reordered: true,
                append: vec![0, 4]
            })
        );
    }
    #[test]
    fn insertions_and_removals_are_not_reordering() {
        let input: MockBatch = serde_json::from_value(json!({
            "saved":[[1,1],[1,1],[2,2]],
            "draft":[[3,3],[1,1],[2,2]]
        }))
        .unwrap();
        assert_eq!(
            input.plan(),
            Some(BatchChanges {
                added: vec![0],
                removed: vec![1],
                append: vec![0],
                ..Default::default()
            })
        );
    }
}
