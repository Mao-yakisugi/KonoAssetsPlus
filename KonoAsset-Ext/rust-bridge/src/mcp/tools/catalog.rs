use super::{Context, Manager, Result, Value, json, string, values};
use crate::{config, plugins};
use std::sync::LazyLock;

fn core(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    let mut schema = json!({"type":"object", "properties":properties});
    if !required.is_empty() {
        schema["required"] = json!(required);
    }
    json!({"name":format!("konoasset.{name}"),"description":description,
        "inputSchema":schema,"source":"core"})
}

pub(super) static CORE: LazyLock<Vec<Value>> = LazyLock::new(|| {
    vec![
        core(
            "list_assets",
            concat!(
                "Search and list KonoAsset assets with optional query, category, tag, avatar, boxId, and limit. ",
                "Returns metadata only (local paths, file names, and PSD/archive contents are never exposed). ",
                "R-18/sensitive items are automatically omitted in Safe mode."
            ),
            json!({
                "query":{"type":"string","description":"Keyword matching name, creator, or tags"},
                "category":{"type":"string","description":"Filter by category name"},
                "tag":{"type":"string","description":"Filter by tag name"},
                "avatar":{"type":"string","description":"Filter by supported avatar name"},
                "boxId":{"type":"string","description":"Filter by box ID (e.g. box-1)"},
                "limit":{"type":"integer","minimum":1,"maximum":200,"default":50}
            }),
            &[],
        ),
        core(
            "get_asset",
            concat!(
                "Get safe metadata for a single KonoAsset asset by its ID. ",
                "Never returns local file paths, filenames, or internal PSD/archive contents."
            ),
            json!({"assetId":{"type":"string","description":"Asset UUID"}}),
            &["assetId"],
        ),
        core(
            "list_boxes",
            "List asset organization boxes (Box 1-10). AI-hidden/R-18 boxes are hidden in Safe mode.",
            json!({}),
            &[],
        ),
        core(
            "list_outfits",
            "List saved outfits from KonoAsset+Plus (sensitive items filtered in Safe mode).",
            json!({}),
            &[],
        ),
        core(
            "get_outfit_credits",
            "Generate credit list for a saved outfit by outfitId (sensitive items omitted in Safe mode).",
            json!({"outfitId":{"type":"string","description":"Outfit ID"}}),
            &["outfitId"],
        ),
        core(
            "find_compatible_assets",
            "Find wearable/compatible assets for a given avatar asset ID (sensitive items omitted in Safe mode).",
            json!({"avatarId":{"type":"string","description":"Avatar asset UUID"},
                "includeManualFit":{"type":"boolean","default":false}}),
            &["avatarId"],
        ),
        core(
            "get_statistics",
            "Get library statistics summary (counts and categories; sensitive items excluded in Safe mode).",
            json!({}),
            &[],
        ),
        core(
            "import_downloads",
            concat!(
                "Locally scan browser downloads and register new assets inside KonoAsset+Plus WITHOUT exposing ",
                "local file names, PSD/archive contents, or R-18 details to the AI. ",
                "IMPORTANT: When asked to register files from Downloads, ALWAYS use this local blind-import tool ",
                "instead of inspecting the Downloads folder directly or web-searching BOOTH pages. ",
                "Requires MCP write permission (`mcp_allow_write=true`)."
            ),
            json!({
                "maxItems":{"type":"integer","minimum":1,"maximum":50,"default":20},
                "assetType":{"type":"string","enum":["AvatarWearable","Avatar","WorldObject","OtherAsset"],"default":"AvatarWearable"},
                "archiveOriginal":{"type":"boolean","default":true},
                "moveOriginal":{"type":"boolean","default":false}
            }),
            &[],
        ),
    ]
});

fn sandbox(manifest: &Value) -> Vec<Value> {
    let mut tools = vec![];
    for plugin in values(&manifest["plugins"]) {
        let mut permissions: Vec<_> = values(&plugin["permissions"]).iter().map(string).collect();
        if plugin["enabled"] != true
            || plugin["runtime"] != "sandbox"
            || !string(&plugin["error"]).is_empty()
            || !permissions.contains(&"mcp:tools")
        {
            continue;
        }
        permissions.sort_unstable();
        let id = string(&plugin["id"]);
        for entry in values(&plugin["mcp"]["tools"]) {
            let name = string(&entry["name"]);
            if name.is_empty() {
                continue;
            }
            let description = entry["description"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(name);
            let schema = if entry["inputSchema"]
                .as_object()
                .is_some_and(|s| !s.is_empty())
            {
                entry["inputSchema"].clone()
            } else {
                json!({"type":"object","properties":{}})
            };
            tools.push(
                json!({"pluginId":id,"localName":name,"name":format!("plugin.{id}.{name}"),
                "description":format!("[{id}] {description}"),"inputSchema":schema,
                "readOnly":entry["readOnly"].as_bool().unwrap_or(true),
                "permissions":permissions,"source":"sandbox_declarative"}),
            );
        }
    }
    tools
}

pub(super) fn all(ctx: &Context, native: &Manager) -> Result<Vec<Value>> {
    let mut tools = CORE
        .iter()
        .filter(|t| t["name"] != super::IMPORT || super::writable(ctx))
        .cloned()
        .collect::<Vec<_>>();
    let dir = config::plugin(&ctx.config).join("plugins");
    let allow = ctx.config["allow_native_plugins"] == true;
    let manifest = plugins::list(&dir, allow, None).inspect_err(|_| native.stop_all())?;
    native.reconcile(&manifest, allow);
    let filter = crate::boxes::Filter::new(&ctx.config);
    for mut tool in sandbox(&manifest).into_iter().chain(native.tools()) {
        for key in ["description", "inputSchema"] {
            super::privacy::sanitize(&mut tool[key], &filter);
        }
        tools.push(tool);
    }
    Ok(tools)
}
