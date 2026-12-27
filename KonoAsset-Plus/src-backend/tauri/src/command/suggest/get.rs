use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

use model::{AssetDescription, AvatarWearable};
use serde::Serialize;
use storage::asset_storage::AssetStorage;
use tauri::{State, async_runtime::Mutex};
use uuid::Uuid;

#[derive(Serialize, Clone, Debug, PartialEq, Eq, specta::Type)]
pub struct PrioritizedEntry {
    priority: u32,
    value: String,
}

type Counts = HashMap<String, u32>;

fn is_allowed(allowed_ids: Option<&HashSet<Uuid>>, id: Uuid) -> bool {
    allowed_ids.is_none_or(|ids| ids.contains(&id))
}

fn into_entries(counts: Counts) -> Vec<PrioritizedEntry> {
    counts
        .into_iter()
        .map(|(value, priority)| PrioritizedEntry { priority, value })
        .collect()
}

fn count_trimmed(counts: &mut Counts, value: &str, allowed: bool) {
    let value = value.trim();
    if !value.is_empty() {
        *counts.entry(value.to_owned()).or_default() += u32::from(allowed);
    }
}

fn count_creator(counts: &mut Counts, description: AssetDescription, allowed: bool) {
    // 作成者だけは対象外の候補を除き、ほかの候補は優先度が0でも残す。
    if allowed {
        count_trimmed(counts, &description.creator, allowed);
    }
}

fn count_tags(counts: &mut Counts, description: AssetDescription, allowed: bool) {
    // タグは空白や空文字をそのまま残し、同じタグが複数あればその回数分を数える。
    for tag in description.tags {
        *counts.entry(tag).or_default() += u32::from(allowed);
    }
}

async fn count_descriptions(
    store: &AssetStorage,
    allowed_ids: Option<&HashSet<Uuid>>,
    count: fn(&mut Counts, AssetDescription, bool),
) -> Vec<PrioritizedEntry> {
    let mut counts = Counts::new();
    let mut add = |id, description| count(&mut counts, description, is_allowed(allowed_ids, id));

    for asset in store.get_avatar_store().get_all().await {
        add(asset.id, asset.description);
    }
    for asset in store.get_avatar_wearable_store().get_all().await {
        add(asset.id, asset.description);
    }
    for asset in store.get_world_object_store().get_all().await {
        add(asset.id, asset.description);
    }
    for asset in store.get_other_asset_store().get_all().await {
        add(asset.id, asset.description);
    }
    into_entries(counts)
}

#[tauri::command]
#[specta::specta]
pub async fn get_creator_names(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    allowed_ids: Option<HashSet<Uuid>>,
) -> Result<Vec<PrioritizedEntry>, String> {
    let store = basic_store.lock().await;
    Ok(count_descriptions(&store, allowed_ids.as_ref(), count_creator).await)
}

#[tauri::command]
#[specta::specta]
pub async fn get_all_asset_tags(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    allowed_ids: Option<HashSet<Uuid>>,
) -> Result<Vec<PrioritizedEntry>, String> {
    let store = basic_store.lock().await;
    Ok(count_descriptions(&store, allowed_ids.as_ref(), count_tags).await)
}

fn count_categories(
    categories: impl Iterator<Item = (Uuid, String)>,
    allowed_ids: Option<&HashSet<Uuid>>,
) -> Vec<PrioritizedEntry> {
    let mut counts = Counts::new();
    for (id, category) in categories {
        count_trimmed(&mut counts, &category, is_allowed(allowed_ids, id));
    }
    into_entries(counts)
}

fn count_supported_avatars(
    wearables: HashSet<AvatarWearable>,
    allowed_ids: Option<&HashSet<Uuid>>,
) -> Vec<PrioritizedEntry> {
    let mut counts = Counts::new();
    for wearable in wearables {
        let allowed = is_allowed(allowed_ids, wearable.id);
        for name in wearable.supported_avatars {
            count_trimmed(&mut counts, &name, allowed);
        }
    }
    into_entries(counts)
}

#[tauri::command]
#[specta::specta]
pub async fn get_avatar_wearable_categories(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    allowed_ids: Option<HashSet<Uuid>>,
) -> Result<Vec<PrioritizedEntry>, String> {
    let assets = basic_store
        .lock()
        .await
        .get_avatar_wearable_store()
        .get_all()
        .await;
    let categories = assets.into_iter().map(|asset| (asset.id, asset.category));
    Ok(count_categories(categories, allowed_ids.as_ref()))
}

#[tauri::command]
#[specta::specta]
pub async fn get_world_object_categories(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    allowed_ids: Option<HashSet<Uuid>>,
) -> Result<Vec<PrioritizedEntry>, String> {
    let assets = basic_store
        .lock()
        .await
        .get_world_object_store()
        .get_all()
        .await;
    let categories = assets.into_iter().map(|asset| (asset.id, asset.category));
    Ok(count_categories(categories, allowed_ids.as_ref()))
}

#[tauri::command]
#[specta::specta]
pub async fn get_other_asset_categories(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    allowed_ids: Option<HashSet<Uuid>>,
) -> Result<Vec<PrioritizedEntry>, String> {
    let assets = basic_store
        .lock()
        .await
        .get_other_asset_store()
        .get_all()
        .await;
    let categories = assets.into_iter().map(|asset| (asset.id, asset.category));
    Ok(count_categories(categories, allowed_ids.as_ref()))
}

#[tauri::command]
#[specta::specta]
pub async fn get_avatar_wearable_supported_avatars(
    basic_store: State<'_, Arc<Mutex<AssetStorage>>>,
    allowed_ids: Option<HashSet<Uuid>>,
) -> Result<Vec<PrioritizedEntry>, String> {
    let wearables = basic_store
        .lock()
        .await
        .get_avatar_wearable_store()
        .get_all()
        .await;
    Ok(count_supported_avatars(wearables, allowed_ids.as_ref()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use model::{Avatar, OtherAsset, WorldObject};

    fn description(creator: &str, tags: &[&str]) -> AssetDescription {
        AssetDescription {
            name: "asset".into(),
            creator: creator.into(),
            image_filename: None,
            tags: tags.iter().map(|tag| tag.to_string()).collect(),
            memo: None,
            booth_item_id: None,
            dependencies: Vec::new(),
            created_at: 0,
            published_at: None,
        }
    }

    fn assert_entries(entries: Vec<PrioritizedEntry>, expected: &[(&str, u32)]) {
        assert_eq!(entries.len(), expected.len(), "{entries:?}");
        for &(value, priority) in expected {
            assert!(
                entries.contains(&PrioritizedEntry {
                    value: value.into(),
                    priority
                }),
                "{entries:?}"
            );
        }
    }

    const AVATAR: Uuid = Uuid::from_u128(1);
    const WEARABLE: Uuid = Uuid::from_u128(2);
    const OTHER: Uuid = Uuid::from_u128(3);

    async fn populate(store: &AssetStorage) {
        store
            .get_avatar_store()
            .add_asset_and_save(Avatar {
                id: AVATAR,
                description: description(" A ", &[" a ", "", "a", "a"]),
            })
            .await
            .unwrap();
        for (id, creator, category, supported) in [
            (WEARABLE, "A", " coat ", vec![" A ", "A", " "]),
            (Uuid::from_u128(4), "B", " hat ", vec!["B"]),
        ] {
            store
                .get_avatar_wearable_store()
                .add_asset_and_save(AvatarWearable {
                    id,
                    description: description(creator, &["a"]),
                    category: category.into(),
                    supported_avatars: supported.into_iter().map(String::from).collect(),
                })
                .await
                .unwrap();
        }
        store
            .get_world_object_store()
            .add_asset_and_save(WorldObject {
                id: Uuid::from_u128(5),
                description: description("C", &["c"]),
                category: " room ".into(),
            })
            .await
            .unwrap();
        store
            .get_other_asset_store()
            .add_asset_and_save(OtherAsset {
                id: OTHER,
                description: description("  ", &["d"]),
                category: " ".into(),
            })
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn creator_and_tag_counts_include_all_four_stores() {
        let dir = tempfile::tempdir().unwrap();
        let store = AssetStorage::create(dir.path()).unwrap();
        populate(&store).await;
        let allowed = HashSet::from([AVATAR, WEARABLE, OTHER]);
        let filtered = Some(&allowed);
        assert_entries(
            count_descriptions(&store, None, count_creator).await,
            &[("A", 2), ("B", 1), ("C", 1)],
        );
        assert_entries(
            count_descriptions(&store, filtered, count_creator).await,
            &[("A", 2)],
        );
        assert_entries(
            count_descriptions(&store, Some(&HashSet::new()), count_creator).await,
            &[],
        );
        assert_entries(
            count_descriptions(&store, filtered, count_tags).await,
            &[(" a ", 1), ("", 1), ("a", 3), ("c", 0), ("d", 1)],
        );
    }

    #[tokio::test]
    async fn categories_and_supported_avatars_trim_names_and_keep_zero_counts() {
        let dir = tempfile::tempdir().unwrap();
        let store = AssetStorage::create(dir.path()).unwrap();
        populate(&store).await;
        let allowed = HashSet::from([WEARABLE, OTHER]);
        let filtered = Some(&allowed);
        let wearables = store.get_avatar_wearable_store().get_all().await;
        let categories = wearables
            .into_iter()
            .map(|asset| (asset.id, asset.category));
        assert_entries(
            count_categories(categories, filtered),
            &[("coat", 1), ("hat", 0)],
        );

        let worlds = store.get_world_object_store().get_all().await;
        let categories = worlds.into_iter().map(|asset| (asset.id, asset.category));
        assert_entries(count_categories(categories, filtered), &[("room", 0)]);

        let others = store.get_other_asset_store().get_all().await;
        let categories = others.into_iter().map(|asset| (asset.id, asset.category));
        assert_entries(count_categories(categories, filtered), &[]);

        let wearables = store.get_avatar_wearable_store().get_all().await;
        assert_entries(
            count_supported_avatars(wearables, filtered),
            &[("A", 2), ("B", 0)],
        );
    }
}
