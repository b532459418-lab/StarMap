use crate::EntryRecord;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RollupOp {
    Count,
    Sum,
    Avg,
    Min,
    Max,
    DistinctCount,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollupResult {
    pub target_id: String,
    pub op: RollupOp,
    pub matched_records: usize,
    pub numeric_value: Option<f64>,
}

/// Computes deterministic cross-layer relation rollups without duplicating source entries.
pub fn compute_relation_rollup(
    source_entries: &[EntryRecord],
    relation_field: &str,
    target_id: &str,
    op: RollupOp,
    value_field: Option<&str>,
) -> RollupResult {
    let matched: Vec<&EntryRecord> = source_entries
        .iter()
        .filter(|e| match e.values.get(relation_field) {
            Some(serde_json::Value::String(s)) => s == target_id,
            Some(serde_json::Value::Array(arr)) => {
                arr.iter().any(|v| v.as_str() == Some(target_id))
            }
            _ => false,
        })
        .collect();

    let count = matched.len();
    let numeric_value = match op {
        RollupOp::Count => Some(count as f64),
        RollupOp::DistinctCount => {
            let mut uniq = HashSet::new();
            for rec in &matched {
                if let Some(vf) = value_field {
                    if let Some(v) = rec.values.get(vf) {
                        if !v.is_null() {
                            uniq.insert(v.to_string());
                        }
                    }
                } else {
                    uniq.insert(rec.entry_id.clone());
                }
            }
            Some(uniq.len() as f64)
        }
        RollupOp::Sum | RollupOp::Avg | RollupOp::Min | RollupOp::Max => {
            let nums: Vec<f64> = matched
                .iter()
                .filter_map(|rec| value_field.and_then(|vf| rec.values.get(vf)))
                .filter_map(|v| v.as_f64())
                .collect();
            if nums.is_empty() {
                None
            } else {
                match op {
                    RollupOp::Sum => Some(nums.iter().sum()),
                    RollupOp::Avg => Some(nums.iter().sum::<f64>() / (nums.len() as f64)),
                    RollupOp::Min => nums.iter().copied().reduce(f64::min),
                    RollupOp::Max => nums.iter().copied().reduce(f64::max),
                    _ => unreachable!(),
                }
            }
        }
    };

    RollupResult {
        target_id: target_id.to_string(),
        op,
        matched_records: count,
        numeric_value,
    }
}

pub fn compute_observation_counts(
    observation_entries: &[EntryRecord],
    relation_field: &str,
    entity_ids: &[String],
) -> BTreeMap<String, usize> {
    let mut out = BTreeMap::new();
    for eid in entity_ids {
        let res = compute_relation_rollup(
            observation_entries,
            relation_field,
            eid,
            RollupOp::Count,
            None,
        );
        out.insert(eid.clone(), res.matched_records);
    }
    out
}
