use super::{Context, Result, Value, clean, defaults::*, flag, json, string, values};
use crate::{config, protection::check_path};
use anyhow::{bail, ensure};
use std::{fs, path::Path};

fn load(plugin: &Path, filename: &str, defaults: &str) -> Result<Vec<Value>> {
    let path = plugin.join(filename);
    check_path(plugin, &path)?;
    let value: Value = match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::from_str(defaults)?,
        Err(e) => return Err(e.into()),
    };
    let Value::Array(items) = value else {
        bail!("{filename} must be a list")
    };
    Ok(items)
}

fn save(plugin: &Path, filename: &str, items: Vec<Value>) -> Result<Vec<Value>> {
    let path = plugin.join(filename);
    check_path(plugin, &path)?;
    fs::create_dir_all(plugin)?;
    let mut temp = tempfile::NamedTempFile::new_in(plugin)?;
    serde_json::to_writer_pretty(&mut temp, &items)?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(items)
}

pub(crate) fn load_rules(plugin: &Path) -> Result<Vec<Value>> {
    load(plugin, "category_rules.json", DEFAULT_CATEGORY_RULES)
}
pub(crate) fn load_groups(plugin: &Path) -> Result<Vec<Value>> {
    load(plugin, "shared_bodies.json", DEFAULT_SHARED_BODY_GROUPS)
}
pub(crate) fn save_rules(plugin: &Path, rules: &[Value]) -> Result<Vec<Value>> {
    let mut cleaned = vec![];
    for rule in rules {
        let cat = string(&rule["category"]).trim();
        if cat.is_empty() {
            continue;
        }
        let group = match string(&rule["group"]) {
            "" => cat.split('・').next().unwrap_or(cat),
            g => g.trim(),
        };
        let exts: Vec<_> = clean(&rule["extensions"])
            .iter()
            .map(|e| e.to_lowercase())
            .collect();
        cleaned.push(json!({"category":cat,"group":group,"keywords":clean(&rule["keywords"]),"extensions":exts}));
    }
    save(plugin, "category_rules.json", cleaned)
}
pub(crate) fn save_groups(plugin: &Path, groups: &[Value]) -> Result<Vec<Value>> {
    let mut cleaned = vec![];
    for group in groups {
        let name = string(&group["name"]).trim();
        if name.is_empty() {
            continue;
        }
        let mut members = vec![];
        for member in values(&group["members"]) {
            let name = member
                .as_str()
                .unwrap_or_else(|| string(&member["name"]))
                .trim();
            if name.is_empty() {
                continue;
            }
            let mut aliases = clean(&member["aliases"]);
            if !aliases.iter().any(|s| s == name) {
                aliases.insert(0, name.into())
            }
            members.push(json!({"name":name,"aliases":aliases}));
        }
        let aliases = if values(&group["groupAliases"]).is_empty() {
            vec![name.to_owned()]
        } else {
            clean(&group["groupAliases"])
        };
        cleaned.push(
            json!({"name":name,"creator":string(&group["creator"]).trim(),
            "autoExpand":flag(group,"autoExpand",true),"caution":string(&group["caution"]).trim(),
            "groupAliases":aliases,"members":members}),
        );
    }
    save(plugin, "shared_bodies.json", cleaned)
}

pub(super) fn handle(ctx: &Context, body: Option<&Value>, rules: bool) -> Result<Value> {
    let plugin = config::plugin(&ctx.config);
    let key = if rules { "rules" } else { "groups" };
    let items = if let Some(body) = body {
        let defaults: Vec<Value>;
        let input = if flag(body, "reset", false) {
            defaults = serde_json::from_str(if rules {
                DEFAULT_CATEGORY_RULES
            } else {
                DEFAULT_SHARED_BODY_GROUPS
            })?;
            &defaults
        } else {
            ensure!(body[key].is_array(), "{key} must be a list");
            values(&body[key])
        };
        if rules {
            save_rules(&plugin, input)?
        } else {
            save_groups(&plugin, input)?
        }
    } else if rules {
        load_rules(&plugin)?
    } else {
        load_groups(&plugin)?
    };
    Ok(json!({(key):items}))
}
