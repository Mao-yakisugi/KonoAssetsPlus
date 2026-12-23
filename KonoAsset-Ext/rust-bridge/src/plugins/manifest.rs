use super::*;
use sha2::{Digest, Sha256};

pub(super) fn valid_key(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.bytes().enumerate().all(|(i, c)| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || i > 0 && matches!(c, b'_' | b'-')
        })
}

pub(super) fn id(value: &str) -> Result<&str> {
    let s = value.trim();
    ensure!(
        s.len() >= 2 && valid_key(s, 49) && safe_name(s),
        "Invalid plugin id: '{s}' (must match ^[a-z0-9][a-z0-9_-]{{1,48}}$)"
    );
    Ok(s)
}

fn safe_name(s: &str) -> bool {
    let first = s
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_lowercase();
    !s.is_empty()
        && !s.ends_with(['.', ' '])
        && !s.contains([':', '\\', '\0', '/'])
        && !matches!(
            first.as_str(),
            "con" | "nul" | "prn" | "aux" | "conin$" | "conout$"
        )
        && !["com", "lpt"].iter().any(|p| {
            first.strip_prefix(p).is_some_and(|n| {
                n.len() == 1 && n.as_bytes()[0].is_ascii_digit() || matches!(n, "¹" | "²" | "³")
            })
        })
}

pub(super) fn relative(name: &str) -> Result<&str> {
    let rel = name.trim();
    ensure!(
        rel.split('/').all(safe_name),
        "Path traversal or invalid segment: '{name}'"
    );
    Ok(rel)
}

pub(super) fn hidden(rel: &str) -> bool {
    rel.split('/')
        .any(|s| s.starts_with('.') || matches!(s, "__pycache__" | "__MACOSX"))
}

pub(super) fn ext(p: &Path) -> String {
    p.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

pub(super) fn executable(path: &Path) -> Result<()> {
    let name = filename(path);
    ensure!(
        !matches!(
            name.to_ascii_lowercase().as_str(),
            "cmd.exe"
                | "powershell.exe"
                | "pwsh.exe"
                | "wscript.exe"
                | "cscript.exe"
                | "mshta.exe"
                | "rundll32.exe"
                | "regsvr32.exe"
        ),
        "Disallowed executable name: {name}"
    );
    Ok(())
}

pub(super) fn resolve_file(
    dir: &Path,
    path: &str,
    runner: Option<&str>,
) -> Result<(String, PathBuf)> {
    let decoded = crate::percent_decode(path);
    let rel = relative(&decoded)?;
    let file = dir.join(rel);
    let suffix = ext(&file);
    let allowed = match runner {
        Some("python") => suffix == "py",
        Some("node") => matches!(suffix.as_str(), "js" | "mjs" | "cjs"),
        Some("executable") => suffix == "exe",
        None => media::mime(&suffix).is_some(),
        _ => false,
    };
    ensure!(allowed, "Disallowed file extension: '.{suffix}'");
    check_path(dir, &file)?;
    Ok((rel.to_owned(), file))
}

pub(super) fn walk(dir: &Path, mut visit: impl FnMut(&str, &Path) -> Result<()>) -> Result<()> {
    check_path(dir, dir)?;
    let mut pending = vec![dir.to_owned()];
    while let Some(path) = pending.pop() {
        for entry in fs::read_dir(path)? {
            let p = entry?.path();
            check_path(dir, &p)?;
            if p.is_dir() {
                pending.push(p);
            } else {
                let rel = p
                    .strip_prefix(dir)?
                    .to_str()
                    .context("Invalid UTF-8 path")?
                    .replace('\\', "/");
                visit(&rel, &p)?;
            }
        }
    }
    Ok(())
}

pub(super) fn hash(dir: &Path) -> Result<String> {
    let mut files = BTreeMap::new();
    walk(dir, |rel, p| {
        if !hidden(rel) && ext(p) != "pyc" {
            files.insert(rel.to_owned(), p.to_owned());
        }
        Ok(())
    })?;
    let mut h = Sha256::new();
    for (name, path) in files {
        h.update(name.as_bytes());
        h.update([0]);
        std::io::copy(&mut fs::File::open(path)?, &mut h)?;
        h.update([0]);
    }
    Ok(format!("sha256:{:x}", h.finalize()))
}

fn risk(p: &str) -> Option<&'static str> {
    Some(match p {
        "theme" | "ui:settings" | "toast" | "i18n" => "low",
        "storage" | "assets:read" | "outfits:read" | "mcp:tools" => "medium",
        "assets:write" | "network:local" => "high",
        "backend:process" | "mcp:server" => "critical",
        _ => return None,
    })
}

pub(super) fn details(m: &Value) -> Vec<Value> {
    m["permissions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| {
            let p = text(v);
            json!({"id":p,"risk":risk(p),"descKey":format!("plugin.permDesc.{p}")})
        })
        .collect()
}

fn tools(raw: &Value, perms: &[&str], warnings: &mut Vec<String>) -> Result<Value> {
    ensure!(
        raw.is_null() || raw.is_object(),
        "manifest.mcp must be an object"
    );
    let items = &raw["tools"];
    ensure!(
        items.is_null() || items.is_array(),
        "manifest.mcp.tools must be an array"
    );
    let mut tools = vec![];
    let mut seen = HashSet::new();
    for item in items.as_array().into_iter().flatten().take(32) {
        ensure!(
            item.is_object(),
            "Each manifest.mcp.tools entry must be an object"
        );
        let name = text(&item["name"]);
        ensure!(valid_key(name, 48), "Invalid MCP tool name: '{name}'");
        ensure!(seen.insert(name), "Duplicate MCP tool name: '{name}'");
        let mut description = text(&item["description"])
            .chars()
            .take(300)
            .collect::<String>();
        if description.is_empty() {
            description = format!("Plugin tool {name}");
        }
        let schema = &item["inputSchema"];
        ensure!(
            schema.is_null() || schema.is_object(),
            "MCP tool '{name}' inputSchema must be an object"
        );
        tools.push(json!({"name":name,"description":description,"readOnly":item["readOnly"].as_bool().unwrap_or(true),
            "inputSchema":if schema.is_null(){json!({"type":"object","properties":{}})}else{schema.clone()}}));
    }
    if !tools.is_empty() && !perms.contains(&"mcp:tools") {
        warnings.push(
            "manifest.mcp.tools declared without 'mcp:tools' permission; tools will stay inactive"
                .into(),
        );
    }
    Ok(json!({"tools":tools}))
}

fn backend(dir: &Path, b: &Value, perms: &[&str]) -> Result<Value> {
    ensure!(
        b.is_object(),
        "Native plugin requires manifest.backend object"
    );
    ensure!(
        perms.contains(&"backend:process"),
        "Native plugin requires 'backend:process' permission"
    );
    let runner = text(&b["runner"]).to_ascii_lowercase();
    ensure!(
        matches!(runner.as_str(), "python" | "node" | "executable"),
        "Unsupported backend.runner: '{runner}' (allowed: executable, node, python)"
    );
    let name = text(&b["entry"]);
    ensure!(!name.is_empty(), "manifest.backend.entry is required");
    let (entry, path) = resolve_file(dir, name, Some(&runner))?;
    ensure!(
        path.is_file(),
        "manifest.backend.entry file not found: {entry}"
    );
    ensure!(
        !hidden(&entry),
        "Backend entry must be covered by plugin hash"
    );
    executable(&path)?;
    let args = &b["args"];
    ensure!(
        args.is_null() || args.as_array().is_some_and(|a| a.len() <= 16),
        "manifest.backend.args must be an array of at most 16 strings"
    );
    let mut command = if runner == "executable" {
        entry.clone()
    } else {
        format!("{runner} {entry}")
    };
    for arg in args.as_array().into_iter().flatten() {
        let a = arg
            .as_str()
            .filter(|s| !s.contains(['\0', '\r', '\n']))
            .context("Invalid argument in manifest.backend.args")?;
        ensure!(
            a.chars().count() <= 256,
            "Argument too long in manifest.backend.args"
        );
        command.push(' ');
        command.push_str(a);
    }
    let transport = default(&b["transport"], "stdio").to_ascii_lowercase();
    ensure!(
        matches!(transport.as_str(), "stdio" | "none"),
        "Unsupported backend.transport: '{transport}'"
    );
    ensure!(
        transport != "stdio" || perms.contains(&"mcp:server"),
        "backend.transport='stdio' requires 'mcp:server' permission"
    );
    let timeout = match b.get("startupTimeoutSec") {
        None => 10,
        Some(v) => v
            .as_i64()
            .or_else(|| text(v).parse().ok())
            .context("manifest.backend.startupTimeoutSec must be an integer")?
            .clamp(1, 60),
    };
    Ok(
        json!({"runner":runner,"entry":entry,"args":args.as_array().cloned().unwrap_or_default(),"transport":transport,
        "startupTimeoutSec":timeout,"commandPreview":command}),
    )
}

fn source<'a>(raw: &'a Value, warnings: &mut Vec<String>) -> (&'a str, &'static str) {
    let Some(s) = ["homepage", "repository", "url"]
        .iter()
        .map(|k| text(&raw[k]))
        .find(|v| !v.is_empty())
    else {
        return ("", "");
    };
    let authority = s
        .split_once("://")
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("https"))
        .map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or_default())
        .unwrap_or_default();
    let host = authority
        .split(':')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if s.chars().count() > 512 || s.chars().any(|c| c.is_ascii_control()) {
        warnings.push("Invalid homepage URL ignored".into());
    } else if authority.is_empty() || authority.contains(['@', '\\', ' ']) {
        warnings.push("manifest.homepage must be a valid https:// URL; ignored".into());
    } else if !host.contains('.') {
        warnings.push("Invalid homepage hostname ignored".into());
    } else {
        return (
            s,
            if host == "github.com" || host.ends_with(".github.io") {
                "github"
            } else if host == "booth.pm" || host.ends_with(".booth.pm") {
                "booth"
            } else {
                "web"
            },
        );
    }
    ("", "")
}

pub(super) fn provenance(m: &Value, official: bool) -> Value {
    let author = !text(&m["author"]).is_empty();
    let homepage = !text(&m["homepage"]).is_empty();
    let kind = text(&m["sourceKind"]);
    let preferred = matches!(kind, "github" | "booth");
    let mut missing = vec![];
    if !official {
        if !author {
            missing.push("author");
        }
        if !homepage {
            missing.push("homepage");
        } else if !preferred {
            missing.push("github_or_booth");
        }
    }
    json!({"level":if official{"official"}else if author&&preferred{"standard"}else{"low_trust"},
        "official":official,"hasAuthor":author,"hasHomepage":homepage,"sourceKind":kind,"isPreferredSource":preferred,"missing":missing})
}

pub(super) fn raw(dir: &Path) -> Result<Value> {
    let path = dir.join("manifest.json");
    check_path(dir, &path).context("Linked plugin directories and manifests are not allowed")?;
    ensure!(path.is_file(), "manifest.json not found");
    let raw: Value = serde_json::from_slice(&fs::read(path)?)
        .map_err(|e| anyhow::anyhow!("Invalid JSON in manifest.json: {e}"))?;
    ensure!(raw.is_object(), "manifest.json root must be an object");
    Ok(raw)
}

pub(super) fn parse(dir: &Path) -> Result<(Value, Vec<String>)> {
    let r = raw(dir)?;
    let missing = ["id", "name", "version"]
        .into_iter()
        .filter(|key| text(&r[key]).is_empty())
        .collect::<Vec<_>>();
    ensure!(
        missing.is_empty(),
        "Missing required manifest fields: {}",
        missing.join(", ")
    );
    let pid = id(text(&r["id"]))?;
    let mut warnings = vec![];
    let folder = filename(dir);
    if folder != pid {
        warnings.push(format!(
            "Directory name '{folder}' does not match manifest id '{pid}'"
        ));
    }
    let api = default(&r["apiVersion"], "1.0.0");
    ensure!(
        matches!(api, "1" | "1.0" | "1.0.0"),
        "Unsupported API version: {api}"
    );
    let runtime = default(&r["runtime"], "sandbox").to_ascii_lowercase();
    ensure!(
        matches!(runtime.as_str(), "sandbox" | "native"),
        "Unsupported runtime: '{runtime}' (allowed: sandbox, native)"
    );
    let mut perms = vec![];
    if let Some(items) = r["permissions"].as_array() {
        for p in items.iter().map(text).filter(|p| !p.is_empty()) {
            if risk(p).is_none() {
                warnings.push(format!("Unknown permission ignored: {p}"));
            } else if !perms.contains(&p) {
                perms.push(p);
            }
        }
    } else if !r["permissions"].is_null() {
        warnings.push("manifest.permissions is not an array; ignored".into());
    }
    if runtime == "sandbox" {
        let native = perms
            .iter()
            .copied()
            .filter(|p| matches!(*p, "backend:process" | "mcp:server" | "network:local"))
            .collect::<Vec<_>>();
        ensure!(
            native.is_empty(),
            "Permissions {} require runtime='native'",
            native.join(", ")
        );
    }
    let mut injects = json!({});
    ensure!(
        r["injects"].is_null() || r["injects"].is_object(),
        "manifest.injects must be an object"
    );
    for (k, suffix) in [("renderer", "js"), ("css", "css")] {
        let val = text(&r["injects"][k]);
        if !val.is_empty() {
            let (name, path) = resolve_file(dir, val, None)?;
            ensure!(path.is_file(), "injects.{k} file not found: {name}");
            ensure!(
                ext(&path) == suffix,
                "injects.{k} must have extension .{suffix}"
            );
            injects[k] = json!(name);
        }
    }
    let mut icon = None;
    if !text(&r["icon"]).is_empty() {
        let (name, path) = resolve_file(dir, text(&r["icon"]), None)?;
        if !matches!(ext(&path).as_str(), "png" | "jpg" | "jpeg" | "webp" | "svg") {
            warnings.push(format!("Unsupported icon extension ignored: {name}"));
        } else if !path.is_file() {
            warnings.push(format!("Icon file not found: {name}"));
        } else {
            icon = Some(name);
        }
    }
    let mcp = tools(&r["mcp"], &perms, &mut warnings)?;
    let backend = if runtime == "native" {
        backend(dir, &r["backend"], &perms)?
    } else {
        ensure!(
            r["backend"].is_null(),
            "manifest.backend is only allowed when runtime='native'"
        );
        Value::Null
    };
    let (homepage, kind) = source(&r, &mut warnings);
    Ok((
        json!({"id":pid,"apiVersion":api,"runtime":runtime,"name":text(&r["name"]),"version":text(&r["version"]),
        "author":text(&r["author"]),"homepage":homepage,"sourceKind":kind,"description":text(&r["description"]),
        "minAppVersion":text(&r["minAppVersion"]),"icon":icon,"injects":injects,"permissions":perms,"mcp":mcp,"backend":backend}),
        warnings,
    ))
}
