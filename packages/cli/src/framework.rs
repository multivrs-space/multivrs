use anyhow::{Result, bail};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Framework {
    Next,
    SwiftRust,
    Remix,
    Hono,
    H3,
    Node,
    Go,
    Python,
    Ruby,
    Vite,
    Static,
}

impl Framework {
    pub(crate) fn from_id(id: &str) -> Result<Self> {
        match id {
            "nextjs" => Ok(Self::Next),
            "swift-rust" => Ok(Self::SwiftRust),
            "remix" => Ok(Self::Remix),
            "hono" => Ok(Self::Hono),
            "h3" => Ok(Self::H3),
            "node" => Ok(Self::Node),
            "go" => Ok(Self::Go),
            "python" => Ok(Self::Python),
            "ruby" => Ok(Self::Ruby),
            "vite" => Ok(Self::Vite),
            "static" => Ok(Self::Static),
            other => bail!("Unsupported framework preset: {other}"),
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Next => "Next.js",
            Self::SwiftRust => "swift-rust",
            Self::Remix => "Remix",
            Self::Hono => "Hono",
            Self::H3 => "h3",
            Self::Node => "Node.js",
            Self::Go => "Go",
            Self::Python => "Python",
            Self::Ruby => "Ruby",
            Self::Vite => "Vite",
            Self::Static => "static",
        }
    }

    pub(crate) fn build_command(self) -> Option<String> {
        let bun = bun_binary();
        match self {
            // The publish step writes its own Wrangler config, so a project
            // without one shouldn't stop the build.
            Self::Next => Some(format!(
                "SKIP_WRANGLER_CONFIG_CHECK=yes NODE_ENV=production {bun} x @opennextjs/cloudflare build"
            )),
            Self::SwiftRust => Some(format!("NODE_ENV=production {bun} x swift-rust build")),
            Self::Remix => Some(format!("NODE_ENV=production {bun} run build && mkdir -p .multivrs-output/client && {bun} build build/server/index.js --target=bun --outfile .multivrs-output/server.js && cp -R build/client/. .multivrs-output/client")),
            Self::Hono | Self::H3 | Self::Node => Some(format!("mkdir -p .multivrs-output && ENTRY=server.ts; test -f server.ts || ENTRY=server.js; {bun} build $ENTRY --target=bun --outfile .multivrs-output/server.js")),
            Self::Go => Some("mkdir -p .multivrs-output && go build -o .multivrs-output/server .".to_string()),
            Self::Python => Some("mkdir -p .multivrs-output/vendor && python3 -m pip install -r requirements.txt --target .multivrs-output/vendor && cp app.py .multivrs-output/app.py".to_string()),
            Self::Ruby => Some("mkdir -p .multivrs-output && bundle config set path .multivrs-output/vendor/bundle && bundle install && cp app.rb Gemfile .multivrs-output/".to_string()),
            Self::Vite => Some(format!("NODE_ENV=production {bun} x vite build")),
            Self::Static => None,
        }
    }

    pub(crate) fn output_dir(self) -> &'static str {
        match self {
            Self::Next => ".open-next",
            Self::SwiftRust | Self::Vite => "dist",
            Self::Remix
            | Self::Hono
            | Self::H3
            | Self::Node
            | Self::Go
            | Self::Python
            | Self::Ruby => ".multivrs-output",
            Self::Static => ".",
        }
    }

    pub(crate) fn id(self) -> &'static str {
        match self {
            Self::Next => "nextjs",
            Self::SwiftRust => "swift-rust",
            Self::Remix => "remix",
            Self::Hono => "hono",
            Self::H3 => "h3",
            Self::Node => "node",
            Self::Go => "go",
            Self::Python => "python",
            Self::Ruby => "ruby",
            Self::Vite => "vite",
            Self::Static => "static",
        }
    }
}

pub(crate) fn resolve_output_dir(framework: Framework, root: &Path) -> Result<PathBuf> {
    Ok(root.join(framework.output_dir()))
}

pub(crate) fn detect_framework(root: &Path) -> Result<Framework> {
    let package_json = fs::read_to_string(root.join("package.json")).unwrap_or_default();
    if package_json.contains("\"swift-rust\"") || root.join("swift-rust.config.ts").exists() {
        return Ok(Framework::SwiftRust);
    }
    if package_json.contains("\"next\"") {
        return Ok(Framework::Next);
    }
    if package_json.contains("\"@remix-run/dev\"") || root.join("remix.config.ts").exists() {
        return Ok(Framework::Remix);
    }
    if package_json.contains("\"hono\"") {
        return Ok(Framework::Hono);
    }
    if package_json.contains("\"h3\"") {
        return Ok(Framework::H3);
    }
    if package_json.contains("\"vite\"") || root.join("vite.config.ts").exists() {
        return Ok(Framework::Vite);
    }
    if root.join("go.mod").exists() {
        return Ok(Framework::Go);
    }
    if root.join("requirements.txt").exists() || root.join("pyproject.toml").exists() {
        return Ok(Framework::Python);
    }
    if root.join("Gemfile").exists() {
        return Ok(Framework::Ruby);
    }
    if root.join("server.ts").exists() || root.join("server.js").exists() {
        return Ok(Framework::Node);
    }
    if root.join("index.html").exists() {
        return Ok(Framework::Static);
    }
    bail!("Could not detect a deployable framework.");
}

/// An install command and the directory to run it in.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Install {
    pub(crate) command: String,
    pub(crate) dir: PathBuf,
}

const LOCKFILES: [&str; 5] = [
    "bun.lock",
    "bun.lockb",
    "pnpm-lock.yaml",
    "yarn.lock",
    "package-lock.json",
];

/// How to install `root`'s dependencies. An app inside a monorepo has no
/// lockfile of its own: it installs from the workspace root above it.
pub(crate) fn detect_install(root: &Path) -> Option<Install> {
    if let Some(workspace) = workspace_root(root) {
        let member = root.strip_prefix(&workspace).ok()?;
        let command = detect_install_command(&workspace)?;
        // Only bun's filter is checked against real monorepos; the others install everything.
        let uses_bun = workspace.join("bun.lock").exists() || workspace.join("bun.lockb").exists();
        let command = if uses_bun && !member.as_os_str().is_empty() {
            let filter = format!("./{}", member.to_string_lossy());
            format!("{command} --filter {}", shell_quote(&filter))
        } else {
            command
        };
        return Some(Install {
            command,
            dir: workspace,
        });
    }
    detect_install_command(root).map(|command| Install {
        command,
        dir: root.to_path_buf(),
    })
}

/// The nearest workspace root above `root` holding a lockfile, when `root`
/// has none. Never looks past the repository's top folder.
fn workspace_root(root: &Path) -> Option<PathBuf> {
    if has_lockfile(root) {
        return None;
    }
    let mut dir = root;
    while !dir.join(".git").exists() {
        dir = dir.parent()?;
        if has_lockfile(dir) && is_workspace_root(dir) {
            return Some(dir.to_path_buf());
        }
    }
    None
}

fn has_lockfile(dir: &Path) -> bool {
    LOCKFILES.iter().any(|name| dir.join(name).exists())
}

fn is_workspace_root(dir: &Path) -> bool {
    dir.join("pnpm-workspace.yaml").exists()
        || fs::read_to_string(dir.join("package.json"))
            .is_ok_and(|text| text.contains("\"workspaces\""))
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

pub(crate) fn detect_install_command(root: &Path) -> Option<String> {
    let bun = bun_binary();
    if root.join("bun.lock").exists() || root.join("bun.lockb").exists() {
        return Some(format!(
            "NODE_ENV=development {bun} install --frozen-lockfile"
        ));
    }
    if root.join("pnpm-lock.yaml").exists() {
        return Some("pnpm install --frozen-lockfile --prod=false".to_string());
    }
    if root.join("yarn.lock").exists() {
        return Some("NODE_ENV=development yarn install --frozen-lockfile".to_string());
    }
    if root.join("package-lock.json").exists() {
        return Some("npm ci --include=dev".to_string());
    }
    if root.join("package.json").exists() {
        return Some("npm install --include=dev".to_string());
    }
    None
}

pub(crate) fn bun_binary() -> String {
    std::env::var("MULTIVRS_BUN_BINARY")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(|value| shell_quote(&value))
        .unwrap_or_else(|| "bun".to_string())
}

#[cfg(test)]
mod tests {
    use super::{Framework, detect_framework, detect_install, detect_install_command};
    use std::fs;
    use tempfile::tempdir;

    /// A repository with a bun workspace root and an app at apps/site.
    fn bun_monorepo() -> tempfile::TempDir {
        let repo = tempdir().expect("temp directory");
        fs::create_dir(repo.path().join(".git")).expect("git folder");
        fs::write(repo.path().join("bun.lock"), "").expect("lock file");
        fs::write(
            repo.path().join("package.json"),
            r#"{"workspaces":["apps/*","packages/*"]}"#,
        )
        .expect("package file");
        fs::create_dir_all(repo.path().join("apps/site")).expect("app folder");
        fs::write(
            repo.path().join("apps/site/package.json"),
            r#"{"dependencies":{"@repo/core":"workspace:*"}}"#,
        )
        .expect("app package file");
        repo
    }

    #[test]
    fn monorepo_app_installs_from_the_workspace_root() {
        let repo = bun_monorepo();
        let install = detect_install(&repo.path().join("apps/site")).expect("install");
        assert_eq!(install.dir, repo.path());
        assert!(install.command.contains(" install --frozen-lockfile"));
        assert!(install.command.ends_with("--filter './apps/site'"));
    }

    #[test]
    fn app_with_its_own_lockfile_installs_in_place() {
        let repo = bun_monorepo();
        let app = repo.path().join("apps/site");
        fs::write(app.join("package-lock.json"), "").expect("lock file");
        let install = detect_install(&app).expect("install");
        assert_eq!(install.dir, app);
        assert_eq!(install.command, "npm ci --include=dev");
    }

    #[test]
    fn workspace_root_installs_without_a_filter() {
        let repo = bun_monorepo();
        let install = detect_install(repo.path()).expect("install");
        assert_eq!(install.dir, repo.path());
        assert!(!install.command.contains("--filter"));
    }

    #[test]
    fn pnpm_monorepo_installs_everything_from_the_root() {
        let repo = tempdir().expect("temp directory");
        fs::create_dir(repo.path().join(".git")).expect("git folder");
        fs::write(repo.path().join("pnpm-lock.yaml"), "").expect("lock file");
        fs::write(
            repo.path().join("pnpm-workspace.yaml"),
            "packages: [apps/*]",
        )
        .expect("workspace");
        fs::create_dir_all(repo.path().join("apps/site")).expect("app folder");
        fs::write(repo.path().join("apps/site/package.json"), "{}").expect("package file");
        let install = detect_install(&repo.path().join("apps/site")).expect("install");
        assert_eq!(install.dir, repo.path());
        assert_eq!(
            install.command,
            "pnpm install --frozen-lockfile --prod=false"
        );
    }

    #[test]
    fn never_looks_above_the_repository() {
        let outer = tempdir().expect("temp directory");
        fs::write(outer.path().join("bun.lock"), "").expect("lock file");
        fs::write(outer.path().join("package.json"), r#"{"workspaces":["*"]}"#)
            .expect("package file");
        let repo = outer.path().join("repo");
        fs::create_dir_all(repo.join(".git")).expect("git folder");
        fs::write(repo.join("package.json"), "{}").expect("package file");
        let install = detect_install(&repo).expect("install");
        assert_eq!(install.dir, repo);
        assert_eq!(install.command, "npm install --include=dev");
    }

    #[test]
    fn lockfile_above_without_workspaces_is_not_the_install_root() {
        let repo = tempdir().expect("temp directory");
        fs::create_dir(repo.path().join(".git")).expect("git folder");
        fs::write(repo.path().join("bun.lock"), "").expect("lock file");
        fs::write(repo.path().join("package.json"), "{}").expect("package file");
        fs::create_dir_all(repo.path().join("site")).expect("app folder");
        fs::write(repo.path().join("site/package.json"), "{}").expect("package file");
        let install = detect_install(&repo.path().join("site")).expect("install");
        assert_eq!(install.dir, repo.path().join("site"));
    }

    #[test]
    fn bun_installs_include_build_dependencies() {
        let root = tempdir().expect("temp directory");
        fs::write(root.path().join("bun.lock"), "").expect("lock file");
        let command = detect_install_command(root.path()).expect("install command");
        assert!(command.contains("NODE_ENV=development"));
        assert!(command.contains("--frozen-lockfile"));
    }

    #[test]
    fn next_build_uses_open_next_runtime() {
        let command = Framework::Next.build_command().expect("build command");
        assert!(command.contains("@opennextjs/cloudflare build"));
        assert_eq!(Framework::Next.output_dir(), ".open-next");
    }

    #[test]
    fn detects_swift_rust_before_vite() {
        let root = tempdir().expect("temp directory");
        fs::write(
            root.path().join("package.json"),
            r#"{"dependencies":{"swift-rust":"1.0.0","vite":"1.0.0"}}"#,
        )
        .expect("package file");
        assert_eq!(
            detect_framework(root.path()).expect("framework"),
            Framework::SwiftRust
        );
    }

    #[test]
    fn detects_swift_rust_before_next() {
        let root = tempdir().expect("temp directory");
        fs::write(
            root.path().join("package.json"),
            r#"{"dependencies":{"swift-rust":"1.0.0","next":"15.0.0"}}"#,
        )
        .expect("package file");
        assert_eq!(
            detect_framework(root.path()).expect("framework"),
            Framework::SwiftRust
        );
    }
}
