//! Merge the ordered web and bound identity lists without receiving account
//! data. Each triple contains request-local ordinals for the user, the
//! brand/tenant pair, and the credential. Zero denotes a missing value.
use serde::Serialize;
use std::collections::HashMap;

#[derive(Debug, PartialEq, Serialize)]
pub struct Selection {
    row: usize,
    credential: Option<usize>,
}

pub fn plan(rows: &[[usize; 3]]) -> Option<Vec<Selection>> {
    let mut seen = HashMap::new();
    let mut selected: Vec<Selection> = Vec::new();
    let mut conflicting = std::collections::HashSet::new();
    for (i, &[user, scope, key]) in rows.iter().enumerate() {
        if user == 0 || user > rows.len() || scope > rows.len() || key > rows.len() {
            return None;
        }
        let Some(&position) = seen.get(&user) else {
            seen.insert(user, selected.len());
            selected.push(Selection {
                row: i,
                credential: (key != 0).then_some(i),
            });
            continue;
        };
        // Never replace the first row or upgrade its login flag. Only fill
        // a missing key for an exact, known scope and a unique credential.
        let item: &mut Selection = &mut selected[position];
        let [_, original_scope, original_key] = rows[item.row];
        if original_key != 0
            || scope == 0
            || scope != original_scope
            || key == 0
            || conflicting.contains(&user)
        {
            continue;
        }
        match item.credential {
            None => item.credential = Some(i),
            Some(other) if rows[other][2] != key => {
                item.credential = None;
                conflicting.insert(user);
            }
            _ => {}
        }
    }
    Some(selected)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn positions(rows: &[[usize; 3]]) -> Vec<(usize, Option<usize>)> {
        plan(rows)
            .unwrap()
            .into_iter()
            .map(|item| (item.row, item.credential))
            .collect()
    }

    #[test]
    fn stable_order_and_scope() {
        assert_eq!(
            positions(&[
                [1, 1, 0],
                [2, 1, 1],
                [1, 2, 2],
                [1, 1, 3],
                [2, 1, 2],
                [1, 1, 3]
            ]),
            [(0, Some(3)), (1, Some(1))]
        );
        assert_eq!(
            positions(&[[1, 0, 0], [1, 0, 1], [2, 1, 0], [2, 2, 1]]),
            [(0, None), (2, None)]
        );
    }

    #[test]
    fn conflicting_supplements_stay_unresolved() {
        assert_eq!(
            positions(&[[1, 1, 0], [1, 1, 1], [1, 1, 2], [1, 1, 1]]),
            [(0, None)]
        );
        assert!(positions(&[]).is_empty());
        for bad in [[0, 0, 0], [2, 0, 0], [1, 2, 0], [1, 0, 2]] {
            assert!(plan(&[bad]).is_none());
        }
    }
}
