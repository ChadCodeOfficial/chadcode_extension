//! The Chad R plugin's program.
//!
//! Runs the current file with Rscript (a Chad task), keeps an R console in a
//! terminal and feeds it the selection, the current line or the whole file
//! (`source()`), installs CRAN packages, and tells Chad where the
//! `languageserver` package can be started (offering to install it when
//! it's missing). Publishes Rscript as `${var:r.rscript}`.
//!
//! Protocol: JSON-RPC 2.0 over stdin/stdout. Never print to stdout;
//! stderr goes to the Output panel (plugin:r).

use std::{
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
    time::Duration,
};

use chad_plugin_sdk::{
    plugin::{Error, Install, Offer, Plugin, Process, Result, Task, TerminalOptions, fail, spawn},
    shell::{self, which},
};
use regex::Regex;
use serde_json::{Map, Value, json};

pub const CHANNEL: &str = "R";
pub const VERSION: &str = "0.1.2";
const CONSOLE_KEY: &str = "console";
const LANGUAGESERVER: &str = "languageserver";
const DEFAULT_MIRROR: &str = "https://cloud.r-project.org";

/// CRAN's rule for package names: letters, digits and dots, at least two
/// characters, starting with a letter and not ending with a dot.
static PACKAGE_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z][A-Za-z0-9.]*[A-Za-z0-9]$").unwrap());
static NAME_SEPARATORS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\s,]+").unwrap());

type Cmd = fn(&Arc<App>, &Value, &Value) -> Result<()>;

pub struct App {
    pub p: Plugin,
}

// ---------------------------------------------------------------- R code

/// `text` as an R string literal (double quotes), safe to put in R code.
pub fn r_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{{{:x}}}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The console line that runs a whole file, printing each expression.
pub fn source_call(path: &str) -> String {
    format!("source({}, echo = TRUE)", r_string(path))
}

/// Package names typed by the user (`dplyr, ggplot2` or `dplyr ggplot2`);
/// an error names the first one that isn't a valid package name.
pub fn package_names(input: &str) -> Result<Vec<String>> {
    let names: Vec<String> = NAME_SEPARATORS.split(input.trim()).filter(|n| !n.is_empty()).map(str::to_owned).collect();
    if let Some(bad) = names.iter().find(|n| !PACKAGE_NAME.is_match(n)) {
        return fail(format!("`{bad}` isn't a package name"));
    }
    Ok(names)
}

/// R code installing `packages` from the user's CRAN mirror, or `mirror`
/// when R has none set.
pub fn install_code(packages: &[String], mirror: &str) -> String {
    let list: Vec<String> = packages.iter().map(|p| r_string(p)).collect();
    format!(
        "repos <- getOption(\"repos\"); if (is.null(repos) || identical(unname(repos[\"CRAN\"]), \"@CRAN@\")) repos <- {}; install.packages(c({}), repos = repos)",
        r_string(mirror),
        list.join(", ")
    )
}

/// The mirror setting when it's an https address, else CRAN's cloud
/// mirror (packages are code: never fetched over plain HTTP).
pub fn cran_mirror(setting: &str) -> &str {
    let setting = setting.trim();
    if setting.starts_with("https://") { setting } else { DEFAULT_MIRROR }
}

/// Code for the console: Unix line ends, no blank lines around it.
pub fn console_code(code: &str) -> String {
    code.replace("\r\n", "\n").trim_matches('\n').to_owned()
}

/// The first line after `line` with code on it (not blank, not only a
/// comment), as RStudio moves after running a line.
pub fn next_code_line(text: &str, line: usize) -> Option<usize> {
    text.split('\n')
        .enumerate()
        .skip(line + 1)
        .find(|(_, l)| {
            let l = l.trim();
            !l.is_empty() && !l.starts_with('#')
        })
        .map(|(i, _)| i)
}

// ---------------------------------------------------------------- finding R

fn base_name(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn current_file(context: &Value) -> Result<String> {
    context.get("file").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_owned).ok_or_else(|| Error::user("Save the file first"))
}

/// Folders R is often installed in but that may not be on PATH.
fn r_dirs() -> Vec<PathBuf> {
    vec!["/Library/Frameworks/R.framework/Resources/bin".into(), "/usr/local/bin".into(), "/usr/bin".into()]
}

impl App {
    /// Rscript: the setting, else PATH and the usual folders.
    fn rscript(&self) -> Result<String> {
        let configured = self.p.setting_str("rscript_path", "").trim().to_owned();
        if !configured.is_empty() {
            return match which(&configured, &[]) {
                Some(p) => Ok(p.to_string_lossy().into_owned()),
                None => fail(format!("Rscript not found: {configured} (setting rscript_path)")),
            };
        }
        match which("Rscript", &r_dirs()) {
            Some(p) => Ok(p.to_string_lossy().into_owned()),
            None => fail("R isn't installed: get it from https://cloud.r-project.org (or brew install r), or set the Rscript setting"),
        }
    }

    /// R for the console: next to Rscript, else on PATH.
    fn r_program(&self) -> Result<String> {
        let rscript = PathBuf::from(self.rscript()?);
        let sibling = rscript.with_file_name(if shell::IS_WINDOWS { "R.exe" } else { "R" });
        if sibling.is_file() {
            return Ok(sibling.to_string_lossy().into_owned());
        }
        which("R", &r_dirs()).map(|p| p.to_string_lossy().into_owned()).ok_or_else(|| Error::user(format!("R not found next to {}", rscript.display())))
    }

    /// Publish Rscript (`${var:r.rscript}`).
    fn refresh(&self) {
        let mut vars = Map::new();
        vars.insert("rscript".into(), json!(self.rscript().ok()));
        self.p.set_variables(vars, false);
    }

    fn languageserver_installed(&self, rscript: &str) -> bool {
        let check = format!("cat(requireNamespace({}, quietly = TRUE))", r_string(LANGUAGESERVER));
        // Not in the project: R would run the project's .Rprofile, and this
        // check happens on opening any R file.
        let away = std::env::temp_dir();
        let result = shell::run_quiet(&[rscript, "--no-echo", "-e", check.as_str()], Some(&away), None, Duration::from_secs(30), None);
        result.code == 0 && result.stdout.trim() == "TRUE"
    }

    fn install(&self, packages: &[String]) -> Result<Install> {
        let mirror = self.p.setting_str("cran_mirror", DEFAULT_MIRROR);
        let argv = vec![self.rscript()?, "-e".into(), install_code(packages, cran_mirror(&mirror))];
        Ok(Install { argv, cwd: Some(self.p.root()), env: vec![], label: Some(format!("install.packages: {}", packages.join(", "))) })
    }

    /// Install languageserver; when it's in, Chad asks for the tool again
    /// and starts the server.
    fn install_languageserver(&self) -> Result<()> {
        let install = self.install(&[LANGUAGESERVER.to_owned()])?;
        self.p.start_install(LANGUAGESERVER, &install, Some(Box::new(languageserver_installed)))
    }

    fn offer_languageserver(self: &Arc<Self>) {
        if !self.p.setting_bool("offer_languageserver", true) || !self.p.once("offer:languageserver") {
            return;
        }
        let app = self.clone();
        spawn(move || {
            let install = match app.install(&[LANGUAGESERVER.to_owned()]) {
                Ok(i) => i,
                Err(e) => return app.p.log(&format!("languageserver install: {e}")),
            };
            let offer = Offer {
                text: Some("The R `languageserver` package isn't installed."),
                why: Some("It gives completion, diagnostics and formatting in R files."),
                on_done: Some(Box::new(languageserver_installed)),
                ..Default::default()
            };
            if let Err(e) = app.p.offer_install(LANGUAGESERVER, &install, offer) {
                app.p.log(&format!("languageserver install: {e}"));
            }
        });
    }

    /// `provide/tool`: Rscript when it can start languageserver, else
    /// nothing (and an offer to install the package).
    fn provide_tool(self: &Arc<Self>, params: &Value) -> Result<Value> {
        if params["provider"]["for"] != LANGUAGESERVER {
            return Ok(Value::Null);
        }
        let Ok(rscript) = self.rscript() else { return Ok(Value::Null) };
        if self.languageserver_installed(&rscript) {
            return Ok(json!(rscript));
        }
        self.offer_languageserver();
        Ok(Value::Null)
    }

    // ------------------------------------------------------------ the console

    fn open_console(&self, context: &Value, restart: bool) -> Result<()> {
        let mut argv = vec![self.r_program()?];
        // Unset (an older Chad doesn't send defaults): the manifest's default.
        match self.p.setting("console_args") {
            Value::Null => argv.push("--no-save".into()),
            _ => argv.extend(self.p.list_setting("console_args")),
        }
        let opts = TerminalOptions { title: Some("R console".into()), cwd: Some(self.p.project_root(context)), restart, ..Default::default() };
        self.p.open_terminal(CONSOLE_KEY, Some(&argv), opts).map(drop)
    }

    /// Run `code` in the console (opened if needed); on a Chad without
    /// terminals, with Rscript into the Output panel.
    fn send_to_console(&self, context: &Value, code: &str) -> Result<()> {
        let code = console_code(code);
        if code.trim().is_empty() {
            return fail("Nothing to run");
        }
        if !self.p.cap("terminals") {
            let argv = vec![self.rscript()?, "-e".into(), code];
            return self.p.run_process(Process::new("Running in R", argv, &self.p.project_root(context))).map(drop);
        }
        self.open_console(context, false)?;
        // R reads an expression over several lines by itself (`+`), so the
        // code is typed line by line, the same in every R version.
        self.p.send_to_terminal(CONSOLE_KEY, &code, true, Some(false)).map(drop)
    }

    /// Move the cursor to the next line with code after the one just run.
    fn move_past(&self, path: &str, text: &str, line: usize, version: Option<Value>) {
        if !self.p.cap("editorSelection") {
            return;
        }
        let Some(next) = next_code_line(text, line) else { return };
        let at = json!({ "line": next, "col": 0 });
        let mut params = json!({ "path": path, "selections": [{ "anchor": at, "active": at }], "reveal": "nearest" });
        if let Some(v) = version {
            params["version"] = v;
        }
        if let Err(e) = self.p.request("editor/setSelection", params) {
            self.p.log(&format!("move cursor: {e}"));
        }
    }
}

/// After installing languageserver: Chad asks `provide/tool` again.
fn languageserver_installed(p: &Plugin, code: Option<i64>) {
    if code == Some(0) {
        p.provider_changed("tool", Some(LANGUAGESERVER));
    }
}

// ---------------------------------------------------------------- commands

fn cmd_run(app: &Arc<App>, context: &Value, _: &Value) -> Result<()> {
    let path = current_file(context)?;
    let mut argv = vec![app.rscript()?, path.clone()];
    argv.extend(app.p.list_setting("run_args"));
    app.p.save_all(Some("save_before_run"));
    let task = Task::new("run", &format!("Rscript {}", base_name(&path)), argv).cwd(app.p.project_root(context)).stop_command("tasks.stop");
    app.p.run_task(task).map(drop)
}

fn cmd_run_selection(app: &Arc<App>, context: &Value, _: &Value) -> Result<()> {
    if let Some(code) = context.get("selection").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        return app.send_to_console(context, code);
    }
    let path = current_file(context)?;
    let line = context["cursor"]["line"].as_u64().unwrap_or(0) as usize;
    let (text, version) = app.p.document_text(&path)?;
    let code = text.split('\n').nth(line).unwrap_or_default().to_owned();
    app.send_to_console(context, &code)?;
    app.move_past(&path, &text, line, version);
    Ok(())
}

fn cmd_source_file(app: &Arc<App>, context: &Value, _: &Value) -> Result<()> {
    let path = current_file(context)?;
    app.p.save_all(Some("save_before_run"));
    app.send_to_console(context, &source_call(&path))
}

fn cmd_console(app: &Arc<App>, context: &Value, _: &Value) -> Result<()> {
    app.open_console(context, false)
}

fn cmd_console_restart(app: &Arc<App>, context: &Value, _: &Value) -> Result<()> {
    app.open_console(context, true)
}

fn cmd_console_interrupt(app: &Arc<App>, _: &Value, _: &Value) -> Result<()> {
    app.p.send_to_terminal(CONSOLE_KEY, "\u{3}", false, None).map(drop).map_err(|_| Error::user("The R console isn't open"))
}

fn cmd_install_package(app: &Arc<App>, _: &Value, args: &Value) -> Result<()> {
    let input = match args.as_str().filter(|a| !a.trim().is_empty()) {
        Some(a) => a.to_owned(),
        None => app.p.input("Install R packages", "", Some("dplyr, ggplot2"))?,
    };
    let packages = package_names(&input)?;
    if packages.is_empty() {
        return Ok(());
    }
    let install = app.install(&packages)?;
    app.p.start_install(&packages.join(", "), &install, None)
}

fn cmd_install_languageserver(app: &Arc<App>, _: &Value, _: &Value) -> Result<()> {
    app.install_languageserver()
}

fn cmd_version(app: &Arc<App>, context: &Value, _: &Value) -> Result<()> {
    let argv = vec![app.rscript()?, "--version".into()];
    app.p.run_process(Process::new("Rscript --version", argv, &app.p.project_root(context))).map(drop)
}

pub const COMMANDS: &[(&str, Cmd)] = &[
    ("r.run", cmd_run),
    ("r.run_selection", cmd_run_selection),
    ("r.source_file", cmd_source_file),
    ("r.console", cmd_console),
    ("r.console_restart", cmd_console_restart),
    ("r.console_interrupt", cmd_console_interrupt),
    ("r.install_package", cmd_install_package),
    ("r.install_languageserver", cmd_install_languageserver),
    ("r.version", cmd_version),
];

fn register(app: &Arc<App>) {
    let p = &app.p;
    for (id, f) in COMMANDS {
        let (a, f) = (app.clone(), *f);
        p.command(id, false, move |_, ctx, args| f(&a, ctx, args));
    }
    let a = app.clone();
    p.provide("tool", move |_, params| a.provide_tool(params));
    let a = app.clone();
    p.on_initialize(true, move |_| a.refresh());
    let a = app.clone();
    p.on_settings(move |_| {
        let a = a.clone();
        spawn(move || a.refresh());
    });
}

fn main() {
    let plugin = Plugin::new("r", VERSION).channel(CHANNEL).title("R");
    let app = Arc::new(App { p: plugin.clone() });
    register(&app);
    plugin.run();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn r_strings_are_escaped() {
        assert_eq!(r_string("plain"), "\"plain\"");
        assert_eq!(r_string(r#"C:\a "b".R"#), r#""C:\\a \"b\".R""#);
        assert_eq!(r_string("a\nb\tc\r"), r#""a\nb\tc\r""#);
        assert_eq!(r_string("bell\u{7}"), r#""bell\u{7}""#);
        assert_eq!(source_call("/p/it's.R"), r#"source("/p/it's.R", echo = TRUE)"#);
    }

    #[test]
    fn package_names_follow_cran_rules() {
        assert_eq!(package_names(" dplyr, data.table  ggplot2 ").unwrap(), vec!["dplyr", "data.table", "ggplot2"]);
        assert_eq!(package_names("   ").unwrap(), Vec::<String>::new());
        for bad in ["x", "2fast", "ends.", "a_b", "dplyr\")", "../x", "pkg;", "bad`name"] {
            assert!(package_names(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn install_code_uses_the_users_mirror_first() {
        let code = install_code(&["dplyr".into(), "ggplot2".into()], "https://cran.example.org");
        assert_eq!(
            code,
            r#"repos <- getOption("repos"); if (is.null(repos) || identical(unname(repos["CRAN"]), "@CRAN@")) repos <- "https://cran.example.org"; install.packages(c("dplyr", "ggplot2"), repos = repos)"#
        );
        assert!(!code.contains('\n') && !code.contains('\''));
    }

    #[test]
    fn mirror_must_be_a_web_address() {
        assert_eq!(cran_mirror(" https://cran.r-project.org "), "https://cran.r-project.org");
        assert_eq!(cran_mirror("\"); system(\"x"), DEFAULT_MIRROR);
        // Packages are code: never fetched over plain HTTP.
        assert_eq!(cran_mirror("http://cran.example.org"), DEFAULT_MIRROR);
        // A quote in an https address can't end the R string.
        assert!(install_code(&["a1".into()], cran_mirror("https://x\"); system(\"id")).contains(r#"repos <- "https://x\"); system(\"id";"#));
        assert_eq!(cran_mirror(""), DEFAULT_MIRROR);
    }

    #[test]
    fn console_code_and_next_line() {
        assert_eq!(console_code("\r\nx <- 1\r\ny\n\n"), "x <- 1\ny");
        let text = "a <- 1\n\n  # note\nb <- 2\n";
        assert_eq!(next_code_line(text, 0), Some(3));
        assert_eq!(next_code_line(text, 3), None);
    }

    fn manifest() -> String {
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugin.toml")).unwrap()
    }

    #[test]
    fn commands_exist_in_the_program() {
        let text = manifest();
        let ids = |prefix: &str| -> std::collections::BTreeSet<String> { text.lines().filter_map(|l| l.strip_prefix(prefix)?.strip_suffix('"')).filter(|id| id.starts_with("r.")).map(str::to_owned).collect() };
        let declared = ids("id = \"");
        let program: std::collections::BTreeSet<String> = COMMANDS.iter().map(|(c, _)| c.to_string()).collect();
        assert_eq!(declared, program);
        assert!(ids("command = \"").is_subset(&declared));
        assert_eq!(text.lines().find_map(|l| l.strip_prefix("version = \"")?.strip_suffix('"')).unwrap(), VERSION);
        assert!(text.contains("command = [\"bin/${platform.os}-${platform.arch}/chad-r${platform.exe}\"]"));
    }
}
