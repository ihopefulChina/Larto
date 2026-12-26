//! A data pattern can look like a fourth finder even in a perfect PNG.
//! Rank legal masks only. Never modify data cells or the error correction level.
use rxing::{
    qrcode::{
        common::ErrorCorrectionLevel,
        encoder::{qrcode_encoder, QRCode},
    },
    EncodeHints,
};

#[derive(Clone, Copy)]
struct Stripe {
    line: usize,
    start: usize,
    end: usize,
    width: usize,
}

impl Stripe {
    fn center(self, reverse: bool) -> usize {
        (self.start + self.end - usize::from(reverse)) / 2
    }
}

// Find dark/light/dark/light/dark stripes close to 1:1:3:1:1.
// Store the central dark interval so we can cross-check perpendicular stripes.
fn stripes(grid: &[Vec<u8>], vertical: bool) -> Vec<Stripe> {
    let size = grid.len();
    let mut found = Vec::new();
    for line in 0..size {
        let mut runs = [0usize; 5];
        let mut black = false;
        for i in 0..=size {
            let next = i < size
                && (if vertical {
                    grid[i][line]
                } else {
                    grid[line][i]
                }) != 0;
            if next != black {
                if black && runs[0] > 0 {
                    let [a, b, c, d, e] = runs;
                    let width = a + b + c + d + e;
                    // Allow less than half a module of variation per unit.
                    if [a, b, d, e]
                        .iter()
                        .all(|&n| width < 14 * n && 14 * n < 3 * width)
                        && 3 * width < 14 * c
                        && 14 * c < 9 * width
                    {
                        let end = i - e - d;
                        found.push(Stripe {
                            line,
                            start: end - c,
                            end,
                            width,
                        });
                    }
                }
                runs.rotate_left(1);
                runs[4] = 0;
                black = next;
            }
            runs[4] += 1;
        }
    }
    found
}

// Check across, down, then across again at the refined center. Ignore the
// actual finders. A change of direction affects rounding for even runs.
fn extra(rows: &[Stripe], cols: &[Stripe], last: usize, reverse_x: bool, reverse_y: bool) -> bool {
    for row in rows {
        let x = row.center(reverse_x);
        for col in cols {
            if col.line != x
                || !(col.start..col.end).contains(&row.line)
                || 5 * row.width.abs_diff(col.width) >= 2 * row.width
            {
                continue;
            }
            let y = col.center(reverse_y);
            if (x == 3 && (y == 3 || y == last)) || (x == last && y == 3) {
                continue;
            }
            if rows.iter().any(|r| {
                r.line == y
                    && (r.start..r.end).contains(&x)
                    && 5 * row.width.abs_diff(r.width) < row.width
            }) {
                return true;
            }
        }
    }
    false
}

fn risk(grid: &[Vec<u8>]) -> (bool, usize) {
    let last = grid.len() - 4;
    let rows = stripes(grid, false);
    let cols = stripes(grid, true);
    let upright = extra(&rows, &cols, last, false, false);
    let rotated = [
        extra(&cols, &rows, last, true, false),
        extra(&rows, &cols, last, true, true),
        extra(&cols, &rows, last, false, true),
    ];
    (upright, rotated.into_iter().filter(|&r| r).count())
}

pub(super) fn choose(schema: &str, default: QRCode) -> QRCode {
    let Some(matrix) = default.getMatrix() else {
        return default;
    };
    let initial = risk(matrix.getArray());
    if initial == (false, 0) {
        return default;
    }
    let original_mask = default.getMaskPattern();
    let mut score = (initial, qrcode_encoder::calculateMaskPenalty(matrix));
    let mut best = default;
    for mask in 0..8 {
        if mask == original_mask {
            continue;
        }
        let hints = EncodeHints {
            QrMaskPattern: Some(mask.to_string()),
            ..Default::default()
        };
        let Ok(candidate) =
            qrcode_encoder::encode_with_hints(schema, ErrorCorrectionLevel::M, &hints)
        else {
            continue;
        };
        let Some(grid) = candidate.getMatrix() else {
            continue;
        };
        let rating = risk(grid.getArray());
        if rating > score.0 {
            continue;
        }
        let candidate_score = (rating, qrcode_encoder::calculateMaskPenalty(grid));
        if candidate_score < score {
            score = candidate_score;
            best = candidate;
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reselects_a_mask_for_a_false_finder_without_changing_version() {
        let schema = "lark://client/web?isDev=1&url=https%3A%2F%2Fa.cn%2F";
        let before = qrcode_encoder::encode(schema, ErrorCorrectionLevel::M).unwrap();
        let original = before.getMatrix().as_ref().unwrap();
        assert!(risk(original.getArray()).0);
        let width = original.getWidth();
        let after = choose(schema, before);
        let matrix = after.getMatrix().as_ref().unwrap();
        assert_eq!(width, matrix.getWidth());
        assert_eq!(risk(matrix.getArray()), (false, 0));
    }

    #[test]
    fn filters_the_extra_finder_on_a_version_40_preview() {
        let schema = format!(
            "lark://client/web?isDev=1&url=http%3A%2F%2F127.0.0.1%3A51812%2Fapi%3Fq%3D{}",
            "a".repeat(2220)
        );
        let before = qrcode_encoder::encode(&schema, ErrorCorrectionLevel::M).unwrap();
        let after = choose(&schema, before);
        let matrix = after.getMatrix().as_ref().unwrap();
        assert_eq!(matrix.getWidth(), 177);
        assert!(!risk(matrix.getArray()).0);
    }

    #[test]
    fn real_finders_are_ignored_but_a_fourth_is_flagged() {
        let mut grid = vec![vec![0; 33]; 33];
        for (x, y) in [(3, 3), (3, 29), (29, 3), (18, 18)] {
            for (j, row) in grid.iter_mut().enumerate() {
                for (i, cell) in row.iter_mut().enumerate() {
                    let r = i.abs_diff(x).max(j.abs_diff(y));
                    if r <= 3 {
                        *cell = u8::from(r != 2);
                    }
                }
            }
            assert_eq!(risk(&grid), if x == 18 { (true, 3) } else { (false, 0) });
        }
    }
}
