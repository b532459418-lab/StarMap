use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use starmap_application::LibrarySession;
use starmap_domain::map_doc::{MapStyleDiagnostic, KNOWN_PRESETS, KNOWN_THEMES};
use starmap_domain::{
    resolve_style_preset, DomainError, PositionPrecision, ResolvedPositionStatus,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MapProjection {
    Planar2d,
    Globe3d,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewportBbox {
    pub min_lat: f64,
    pub max_lat: f64,
    pub min_lon: f64,
    pub max_lon: f64,
    pub zoom: f64,
    pub projection: MapProjection,
}

impl ViewportBbox {
    /// Checks point inclusion with antimeridian (+180 / -180) wraparound support.
    pub fn contains(&self, lat: f64, lon: f64) -> bool {
        if lat < self.min_lat || lat > self.max_lat {
            return false;
        }
        if self.min_lon <= self.max_lon {
            lon >= self.min_lon && lon <= self.max_lon
        } else {
            // Wraps across antimeridian (e.g. min_lon = 170.0, max_lon = -170.0)
            lon >= self.min_lon || lon <= self.max_lon
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveSceneRequest {
    pub map_id: String,
    pub viewport: ViewportBbox,
    pub frame_generation: u64,
    #[serde(default)]
    pub last_accepted_generation: u64,
    pub world_release_id: String,
    pub style_catalog_version: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneFeature {
    pub feature_id: String,
    pub entry_id: String,
    pub layer_id: String,
    pub layer_ref_id: String,
    pub lat: f64,
    pub lon: f64,
    pub precision: PositionPrecision,
    pub effective_preset_id: String,
    pub requested_preset_id: String,
    pub fallback_applied: bool,
    pub shape: String,
    pub color_role: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedMapScene {
    pub map_id: String,
    pub map_revision: u64,
    pub library_revision: u64,
    pub frame_generation: u64,
    pub world_release_id: String,
    pub projection: MapProjection,
    pub requested_theme_id: String,
    pub effective_theme_id: String,
    pub theme_fallback_applied: bool,
    pub features: Vec<SceneFeature>,
    pub diagnostics: Vec<MapStyleDiagnostic>,
    pub parity_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickCandidate {
    pub feature_id: String,
    pub entry_id: String,
    pub layer_id: String,
    pub label: String,
    pub distance_deg: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickSceneResult {
    pub frame_generation: u64,
    pub hits: Vec<PickCandidate>,
    pub mutated_store: bool,
}

fn preset_visual_tokens(effective_preset: &str) -> (&'static str, &'static str) {
    match effective_preset {
        "pin.architectural.minimal" => ("circle", "accent_primary"),
        "pin.reading.warm" => ("diamond", "accent_warm"),
        "pin.cinema.slate" => ("square", "accent_slate"),
        "pin.birding.amber" => ("triangle", "accent_amber"),
        _ => ("circle", "neutral"),
    }
}

/// Resolves a MapDocument into deterministic renderable SceneFeatures for both Planar 2D and Globe 3D.
/// Rejects stale frame generations so late responses cannot overwrite newer selections (§4.1).
pub fn resolve_map_scene(
    session: &LibrarySession,
    req: &ResolveSceneRequest,
) -> Result<ResolvedMapScene, DomainError> {
    if req.frame_generation < req.last_accepted_generation {
        return Err(DomainError::Cancelled {
            task_id: format!("stale-frame-gen-{}", req.frame_generation),
        });
    }

    let doc = session
        .map_documents
        .get(&req.map_id)
        .ok_or_else(|| DomainError::NotFound {
            id: req.map_id.clone(),
        })?;

    let mut diagnostics = Vec::new();
    let (effective_theme_id, theme_fallback_applied) =
        if KNOWN_THEMES.contains(&doc.theme_id.as_str()) {
            (doc.theme_id.clone(), false)
        } else {
            diagnostics.push(MapStyleDiagnostic {
                target_id: doc.map_id.clone(),
                requested: doc.theme_id.clone(),
                effective: "editorial_light".to_string(),
                fallback_applied: true,
            });
            ("editorial_light".to_string(), true)
        };

    let mut features = Vec::new();
    for lref in &doc.layer_refs {
        if !lref.visible {
            continue;
        }
        let style_res = resolve_style_preset(&lref.preset_id, KNOWN_PRESETS);
        if style_res.fallback_applied {
            diagnostics.push(MapStyleDiagnostic {
                target_id: lref.ref_id.clone(),
                requested: style_res.requested_preset_id.clone(),
                effective: style_res.effective_preset_id.clone(),
                fallback_applied: true,
            });
        }
        let (shape, color_role) = preset_visual_tokens(&style_res.effective_preset_id);
        let Some(layer) = session.layers.get(&lref.layer_id) else {
            continue;
        };
        let label_key = lref.label_field_override.as_deref().unwrap_or("f_title");

        for entry in session.entries.values() {
            if entry.layer_id != lref.layer_id {
                continue;
            }
            let direct = LibrarySession::direct_point(layer, entry);
            let resolved;
            let points = if let Some(ref point) = direct {
                std::slice::from_ref(point)
            } else {
                resolved = match session.resolve_entry_position(&entry.entry_id) {
                    Ok(p) if p.status == ResolvedPositionStatus::Placed => p,
                    _ => continue,
                };
                resolved.points.as_slice()
            };
            for (pt_idx, pt) in points.iter().enumerate() {
                if !req.viewport.contains(pt.lat, pt.lon) {
                    continue;
                }
                features.push(SceneFeature {
                    feature_id: format!("{}::{}::{}", lref.ref_id, entry.entry_id, pt_idx),
                    entry_id: entry.entry_id.clone(),
                    layer_id: entry.layer_id.clone(),
                    layer_ref_id: lref.ref_id.clone(),
                    lat: pt.lat,
                    lon: pt.lon,
                    precision: pt.precision,
                    effective_preset_id: style_res.effective_preset_id.clone(),
                    requested_preset_id: style_res.requested_preset_id.clone(),
                    fallback_applied: style_res.fallback_applied,
                    shape: shape.to_string(),
                    color_role: color_role.to_string(),
                    label: entry
                        .values
                        .get(label_key)
                        .and_then(|v| v.as_str())
                        .unwrap_or(&entry.entry_id)
                        .to_owned(),
                });
            }
        }
    }

    // Canonical deterministic ordering for cross-platform & 2D/3D parity verification (S18/S28)
    features.sort_by(|a, b| a.feature_id.cmp(&b.feature_id));

    let parity_payload: Vec<serde_json::Value> = features
        .iter()
        .map(|f| {
            serde_json::json!({
                "id": &f.feature_id,
                "lat": (f.lat * 1e6).round() as i64,
                "lon": (f.lon * 1e6).round() as i64,
                "preset": &f.effective_preset_id,
                "label": &f.label,
            })
        })
        .collect();
    let hash_bytes = Sha256::digest(serde_json::to_vec(&parity_payload).unwrap_or_default());
    let parity_sha256: String = hash_bytes.iter().map(|b| format!("{:02x}", b)).collect();

    Ok(ResolvedMapScene {
        map_id: doc.map_id.clone(),
        map_revision: doc.revision,
        library_revision: session.library_revision,
        frame_generation: req.frame_generation,
        world_release_id: req.world_release_id.clone(),
        projection: req.viewport.projection,
        requested_theme_id: doc.theme_id.clone(),
        effective_theme_id,
        theme_fallback_applied,
        features,
        diagnostics,
        parity_sha256,
    })
}

/// Pure read-only spatial pick against a resolved scene.
/// Clicking empty space returns zero hits and NEVER mutates library state (§4.1).
pub fn pick_scene_feature(
    scene: &ResolvedMapScene,
    query_lat: f64,
    query_lon: f64,
    hit_radius_deg: f64,
) -> PickSceneResult {
    let r = hit_radius_deg.max(0.0);
    let mut hits = Vec::new();
    for f in &scene.features {
        let dlat = f.lat - query_lat;
        let mut dlon = (f.lon - query_lon).abs();
        if dlon > 180.0 {
            dlon = 360.0 - dlon;
        }
        let dist = (dlat * dlat + dlon * dlon).sqrt();
        if dist <= r {
            hits.push(PickCandidate {
                feature_id: f.feature_id.clone(),
                entry_id: f.entry_id.clone(),
                layer_id: f.layer_id.clone(),
                label: f.label.clone(),
                distance_deg: dist,
            });
        }
    }
    hits.sort_by(|a, b| {
        a.distance_deg
            .partial_cmp(&b.distance_deg)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.feature_id.cmp(&b.feature_id))
    });
    PickSceneResult {
        frame_generation: scene.frame_generation,
        hits,
        mutated_store: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use starmap_application::{OpenLibraryRequest, SaveEntryRequest};
    use starmap_domain::map_doc::{MapDocument, MapLayerRef};
    use starmap_domain::{Distribution, LayerDef, SpatialMapping, SpatialMode, BRIDGE_CONTRACT_VERSION};
    use std::collections::BTreeMap;

    fn seed_session() -> LibrarySession {
        let mut sess = LibrarySession::open(OpenLibraryRequest {
            library_id: "lib-g1".into(),
            host_bridge_version: BRIDGE_CONTRACT_VERSION,
            distribution: Distribution::Community,
            db_path: None,
        })
        .unwrap();
        sess.create_layer(LayerDef {
            layer_id: "custom:architecture".into(),
            name: BTreeMap::from([("en".into(), "Architecture".into())]),
            definition_revision: 1,
            spatial_mapping: SpatialMapping {
                mode: SpatialMode::DirectOrBinding,
                primary_geometry_field: Some("f_point".into()),
                fallback_relation: None,
                allow_unplaced: true,
            },
            fields: vec![],
        })
        .unwrap();
        sess.save_entry(SaveEntryRequest {
            request_id: "r1".into(),
            layer_id: "custom:architecture".into(),
            entry_id: "e1".into(),
            entity_id: None,
            expected_revision: None,
            patch: BTreeMap::from([
                ("f_title".into(), serde_json::json!("Riverbend Library")),
                ("f_point".into(), serde_json::json!({"lat": 35.681236, "lon": 139.767125, "precision": "exact"})),
            ]),
            task_id: None,
        })
        .unwrap();
        sess.save_entry(SaveEntryRequest {
            request_id: "r2".into(),
            layer_id: "custom:architecture".into(),
            entry_id: "e2".into(),
            entity_id: None,
            expected_revision: None,
            patch: BTreeMap::from([
                ("f_title".into(), serde_json::json!("Antimeridian Outpost")),
                ("f_point".into(), serde_json::json!({"lat": 18.1416, "lon": 179.9994, "precision": "exact"})),
            ]),
            task_id: None,
        })
        .unwrap();
        sess.upsert_map_document(MapDocument {
            map_id: "map-1".into(),
            title: "Main Map".into(),
            revision: 1,
            theme_id: "future_theme_v99".into(),
            layer_refs: vec![MapLayerRef {
                ref_id: "lref-1".into(),
                layer_id: "custom:architecture".into(),
                preset_id: "future.unknown.preset".into(),
                visible: true,
                label_field_override: None,
            }],
            blocks: vec![],
        })
        .unwrap();
        sess
    }

    #[test]
    fn planar_2d_and_globe_3d_have_zero_parity_drift_and_reject_stale_frames() {
        let sess = seed_session();
        let req_2d = ResolveSceneRequest {
            map_id: "map-1".into(),
            viewport: ViewportBbox {
                min_lat: -85.0,
                max_lat: 85.0,
                min_lon: -180.0,
                max_lon: 180.0,
                zoom: 3.0,
                projection: MapProjection::Planar2d,
            },
            frame_generation: 5,
            last_accepted_generation: 4,
            world_release_id: "W42".into(),
            style_catalog_version: 1,
        };
        let req_3d = ResolveSceneRequest {
            viewport: ViewportBbox {
                projection: MapProjection::Globe3d,
                ..req_2d.viewport.clone()
            },
            frame_generation: 6,
            last_accepted_generation: 5,
            ..req_2d.clone()
        };

        let s2d = resolve_map_scene(&sess, &req_2d).unwrap();
        let s3d = resolve_map_scene(&sess, &req_3d).unwrap();
        assert_eq!(s2d.features.len(), 2);
        assert_eq!(s2d.parity_sha256, s3d.parity_sha256);
        assert!(s2d.theme_fallback_applied);
        assert_eq!(s2d.effective_theme_id, "editorial_light");
        assert!(s2d.features[0].fallback_applied);

        // Stale frame rejected
        let stale = ResolveSceneRequest {
            frame_generation: 3,
            last_accepted_generation: 6,
            ..req_2d
        };
        assert!(matches!(resolve_map_scene(&sess, &stale), Err(DomainError::Cancelled { .. })));
    }

    #[test]
    fn antimeridian_viewport_and_readonly_pick() {
        let sess = seed_session();
        let req = ResolveSceneRequest {
            map_id: "map-1".into(),
            viewport: ViewportBbox {
                min_lat: 10.0,
                max_lat: 25.0,
                min_lon: 175.0,
                max_lon: -175.0, // crosses antimeridian!
                zoom: 6.0,
                projection: MapProjection::Planar2d,
            },
            frame_generation: 1,
            last_accepted_generation: 0,
            world_release_id: "W42".into(),
            style_catalog_version: 1,
        };
        let scene = resolve_map_scene(&sess, &req).unwrap();
        assert_eq!(scene.features.len(), 1);
        assert_eq!(scene.features[0].entry_id, "e2");

        let hit = pick_scene_feature(&scene, 18.14, 179.99, 0.1);
        assert_eq!(hit.hits.len(), 1);
        assert!(!hit.mutated_store);

        let empty = pick_scene_feature(&scene, 0.0, 0.0, 0.1);
        assert!(empty.hits.is_empty());
        assert!(!empty.mutated_store);
    }
}
