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
                "query":{"type":"string","description":"Plain keyword matching name, creator, category, tags, or avatars (use dedicated 'tag'/'category'/'avatar'/'boxId' parameters instead of REST prefix syntax)"},
                "category":{"type":"string","description":"Filter by exact category name"},
                "tag":{"type":"string","description":"Filter by tag name (substring match)"},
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

pub(super) fn all(ctx: &Context, native: &Manager, scope: Option<&str>) -> Result<Vec<Value>> {
    let allow_import = match scope {
        Some(s) => super::writable(ctx, s),
        None => ctx.config["mcp_allow_write"] == true,
    };
    let mut tools = CORE
        .iter()
        .filter(|t| t["name"] != super::IMPORT || allow_import)
        .cloned()
        .collect::<Vec<_>>();
    let dir = config::plugin(&ctx.config).join("plugins");
    let allow = ctx.config["allow_native_plugins"] == true;
    let manifest = plugins::list(&dir, allow, None).inspect_err(|_| native.stop_all())?;
    native.reconcile(&manifest, allow);
    let filter = crate::boxes::Filter::new(&ctx.config);
    let native_read_only = |plugin_id: &str, local_name: &str| -> bool {
        values(&manifest["plugins"])
            .iter()
            .find(|p| string(&p["id"]) == plugin_id)
            .is_some_and(|p| {
                values(&p["mcp"]["tools"])
                    .iter()
                    .any(|entry| string(&entry["name"]) == local_name && entry["readOnly"] == true)
            })
    };
    let native_tools = native.tools().into_iter().map(|mut tool| {
        let ro = native_read_only(string(&tool["pluginId"]), string(&tool["localName"]));
        tool["readOnly"] = json!(ro);
        tool
    });
    for mut tool in filter_visible_tools(
        ctx,
        scope,
        sandbox(&manifest).into_iter().chain(native_tools),
    ) {
        for key in ["description", "inputSchema"] {
            super::privacy::sanitize(&mut tool[key], &filter);
        }
        tools.push(tool);
    }
    Ok(tools)
}

fn filter_visible_tools(
    ctx: &Context,
    scope: Option<&str>,
    tools: impl IntoIterator<Item = Value>,
) -> Vec<Value> {
    tools
        .into_iter()
        .filter(|tool| {
            if let Some(active_scope) = scope
                && tool["source"] == "native_mcp"
                && !super::native_tool_allowed(ctx, active_scope, tool)
            {
                return false;
            }
            true
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_ctx(root: &std::path::Path, config: Value) -> Context {
        Context {
            path: root.join("config.json"),
            config,
            library_root: root.to_path_buf(),
            library_id: None,
            managed: false,
            db: None,
            desktop: Default::default(),
            watch_cache: Default::default(),
            settings_changed: tokio::sync::watch::channel(()).0,
            read_snapshot: Default::default(),
        }
    }

    #[test]
    fn filter_visible_tools_hides_unapproved_readonly_native_tool_for_standard_scope() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut cfg = crate::config::defaults();
        cfg["konoasset_data_dir"] = json!(dir.path());
        cfg["plugin_data_dir"] = json!(dir.path());
        cfg["mcp_trusted_native_readonly_tools"] = json!([]);
        let ctx = make_ctx(dir.path(), cfg.clone());

        let native_tool = json!({
            "name": "plugin.demo.inspect",
            "source": "native_mcp",
            "readOnly": true
        });
        let hidden = filter_visible_tools(&ctx, Some("standard"), [native_tool.clone()]);
        assert!(hidden.is_empty());
        assert!(!super::super::native_tool_allowed(
            &ctx,
            "standard",
            &native_tool
        ));

        let mut approved = cfg;
        approved["mcp_trusted_native_readonly_tools"] = json!(["plugin.demo.inspect"]);
        let ctx_approved = make_ctx(dir.path(), approved);

        let visible = filter_visible_tools(&ctx_approved, Some("standard"), [native_tool.clone()]);
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0]["name"], "plugin.demo.inspect");
        assert!(super::super::native_tool_allowed(
            &ctx_approved,
            "standard",
            &native_tool
        ));
    }
}
