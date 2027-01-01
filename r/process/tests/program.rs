//! The R plugin's program over JSON-RPC (a fake Chad), with fake `Rscript`
//! and `R` shell scripts (Unix), and a real-R check where R is installed.
#![cfg(unix)]

use std::path::{Path, PathBuf};

use chad_plugin_sdk::fake_host::{Answer, FakeHost, TempDir, all_capabilities, script, write};
use serde_json::{Value, json};

const PROGRAM: &str = env!("CARGO_BIN_EXE_chad-r");

struct R {
    tmp: TempDir,
    root: PathBuf,
    bin: PathBuf,
    path: String,
    host: Option<FakeHost>,
}

impl R {
    fn new() -> Self {
        let tmp = TempDir::new("r-prog");
        let root = tmp.path().join("project");
        let bin = tmp.path().join("fakebin");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        // Only our fake tools and the system's basics on PATH.
        let path = format!("{}:/usr/bin:/bin", bin.display());
        Self { tmp, root, bin, path, host: None }
    }

    /// A fake `Rscript` (whose languageserver check prints `languageserver`)
    /// and a fake `R` next to it.
    fn fake_r(&self, languageserver: bool) -> (String, String) {
        let answer = if languageserver { "TRUE" } else { "FALSE" };
        let rscript = script(&self.bin.join("Rscript"), &format!("case \"$*\" in *requireNamespace*) printf {answer} ;; *) echo \"fake Rscript $@\" ;; esac\n"));
        let r = script(&self.bin.join("R"), "echo \"fake R $@\"\n");
        (rscript.display().to_string(), r.display().to_string())
    }

    fn write(&self, rel: &str, text: &str) -> PathBuf {
        write(&self.root.join(rel), text)
    }

    fn launch(&mut self, settings: Value, handlers: &[(&str, Answer)]) -> FakeHost {
        let env = vec![("PATH".to_owned(), self.path.clone()), ("HOME".into(), self.tmp.path().join("home").display().to_string())];
        let host = FakeHost::spawn(&[PROGRAM.into()], &self.root, &env, Some("r"));
        for (m, f) in handlers {
            host.handle(m, *f);
        }
        let mut merged = json!({"show_output": false, "save_before_run": false});
        if let Some(o) = settings.as_object() {
            for (k, v) in o {
                merged[k] = v.clone();
            }
        }
        let mut capabilities = all_capabilities();
        capabilities["editorSelection"] = json!(true);
        host.initialize(merged, Some(capabilities));
        self.host = Some(host.clone());
        host
    }
}

impl Drop for R {
    fn drop(&mut self) {
        if let Some(h) = &self.host {
            h.close();
        }
    }
}

fn ctx(root: &Path, extra: Value) -> Value {
    let mut c = json!({ "projectRoot": root, "selection": null, "cursor": null, "file": null });
    for (k, v) in extra.as_object().unwrap() {
        c[k] = v.clone();
    }
    c
}

fn error_message(reply: &Value) -> String {
    reply["error"]["message"].as_str().unwrap_or_default().to_owned()
}

#[test]
fn publishes_rscript_on_start() {
    let mut t = R::new();
    let (rscript, _) = t.fake_r(true);
    let host = t.launch(json!({}), &[]);
    let vars = host.wait_notification("variables/set", |_| true, 0)["variables"].clone();
    assert_eq!(vars["rscript"], json!(rscript));
}

#[test]
fn run_is_an_rscript_task_in_the_project() {
    let mut t = R::new();
    let (rscript, _) = t.fake_r(true);
    let main = t.write("analysis/main.R", "print(1)\n");
    let host = t.launch(json!({"run_args": ["a b"]}), &[]);
    let reply = host.command("r.run", ctx(&t.root, json!({"file": main})), None);
    assert!(reply.get("error").is_none(), "{reply}");
    let task = host.plugin_requests("task/run").last().unwrap().clone();
    assert_eq!(task["key"], "run");
    assert_eq!(task["cwd"], json!(t.root));
    assert_eq!(task["command"], json!(format!("{rscript} {} 'a b'", main.display())));
}

#[test]
fn run_without_a_saved_file_says_so() {
    let mut t = R::new();
    t.fake_r(true);
    let host = t.launch(json!({}), &[]);
    let reply = host.command("r.run", ctx(&t.root, json!({})), None);
    assert!(error_message(&reply).contains("Save the file first"), "{reply}");
}

#[test]
fn missing_r_says_how_to_get_it() {
    let mut t = R::new();
    let main = t.write("main.R", "1\n");
    let host = t.launch(json!({"rscript_path": t.root.join("nowhere/Rscript")}), &[]);
    let reply = host.command("r.run", ctx(&t.root, json!({"file": main})), None);
    assert!(error_message(&reply).contains("Rscript"), "{reply}");
    assert!(host.plugin_requests("task/run").is_empty());
}

#[test]
fn selection_goes_to_the_console() {
    let mut t = R::new();
    let (_, r) = t.fake_r(true);
    let host = t.launch(json!({}), &[]);
    let reply = host.command("r.run_selection", ctx(&t.root, json!({"selection": "x <- 1\r\nprint(x)\n\n"})), None);
    assert!(reply.get("error").is_none(), "{reply}");
    let create = host.plugin_requests("terminal/create")[0].clone();
    assert_eq!(create["key"], "console");
    assert_eq!(create["command"], json!([r, "--no-save"]));
    assert_eq!(create["cwd"], json!(t.root));
    let send = host.plugin_requests("terminal/send")[0].clone();
    assert_eq!((send["key"].clone(), send["text"].clone(), send["bracketed"].clone()), (json!("console"), json!("x <- 1\nprint(x)"), json!(false)));
}

#[test]
fn current_line_goes_to_the_console_and_the_cursor_moves_on() {
    let mut t = R::new();
    t.fake_r(true);
    let main = t.write("main.R", "a <- 1\n\n# note\nb <- 2\n");
    let host = t.launch(json!({}), &[("editor/document", |_, _| Ok(json!({"text": "a <- 1\n\n# note\nb <- 2\n", "version": 3})))]);
    let reply = host.command("r.run_selection", ctx(&t.root, json!({"file": main, "cursor": {"line": 0, "col": 2}})), None);
    assert!(reply.get("error").is_none(), "{reply}");
    assert_eq!(host.plugin_requests("terminal/send")[0]["text"], "a <- 1");
    // Blank and comment-only lines are skipped, as in RStudio.
    let select = host.wait_request("editor/setSelection", |_| true, 0);
    assert_eq!(select["selections"][0]["active"], json!({"line": 3, "col": 0}));
    assert_eq!(select["version"], 3);
}

#[test]
fn blank_line_has_nothing_to_run() {
    let mut t = R::new();
    t.fake_r(true);
    let main = t.write("main.R", "\n");
    let host = t.launch(json!({}), &[("editor/document", |_, _| Ok(json!({"text": "   \n", "version": 1})))]);
    let reply = host.command("r.run_selection", ctx(&t.root, json!({"file": main, "cursor": {"line": 0, "col": 0}})), None);
    assert!(error_message(&reply).contains("Nothing to run"), "{reply}");
    assert!(host.plugin_requests("terminal/send").is_empty());
}

#[test]
fn source_file_sends_an_escaped_source_call() {
    let mut t = R::new();
    t.fake_r(true);
    let main = t.write("it's \"odd\".R", "1\n");
    let host = t.launch(json!({}), &[]);
    host.command("r.source_file", ctx(&t.root, json!({"file": main})), None);
    let sent = host.wait_request("terminal/send", |_| true, 0)["text"].as_str().unwrap().to_owned();
    let escaped = main.display().to_string().replace('"', "\\\"");
    assert_eq!(sent, format!("source(\"{escaped}\", echo = TRUE)"));
}

#[test]
fn console_restart_and_interrupt() {
    let mut t = R::new();
    t.fake_r(true);
    let host = t.launch(json!({"console_args": []}), &[]);
    host.command("r.console_restart", ctx(&t.root, json!({})), None);
    let create = host.plugin_requests("terminal/create")[0].clone();
    assert_eq!(create["restart"], true);
    assert_eq!(create["command"].as_array().unwrap().len(), 1);
    host.command("r.console_interrupt", ctx(&t.root, json!({})), None);
    let send = host.wait_request("terminal/send", |_| true, 0);
    assert_eq!((send["text"].clone(), send["newline"].clone()), (json!("\u{3}"), json!(false)));
}

#[test]
fn install_package_runs_install_packages() {
    let mut t = R::new();
    let (rscript, _) = t.fake_r(true);
    let host = t.launch(json!({}), &[]);
    let reply = host.command("r.install_package", ctx(&t.root, json!({})), Some(json!("dplyr, data.table")));
    assert!(reply.get("error").is_none(), "{reply}");
    let task = host.wait_request("task/run", |_| true, 0);
    let command = task["command"].as_str().unwrap();
    assert!(command.starts_with(&format!("{rscript} -e ")), "{command}");
    assert!(command.contains(r#"install.packages(c("dplyr", "data.table"), repos = repos)"#), "{command}");
}

#[test]
fn install_package_refuses_names_that_are_not_packages() {
    let mut t = R::new();
    t.fake_r(true);
    let host = t.launch(json!({}), &[]);
    for bad in ["dplyr\"); system(\"touch pwned", "../x", "a b; rm", "x"] {
        let reply = host.command("r.install_package", ctx(&t.root, json!({})), Some(json!(bad)));
        assert!(error_message(&reply).contains("isn't a package name"), "{bad}: {reply}");
    }
    assert!(host.plugin_requests("task/run").is_empty());
}

#[test]
fn languageserver_is_provided_when_installed() {
    let mut t = R::new();
    let (rscript, _) = t.fake_r(true);
    let host = t.launch(json!({}), &[]);
    let reply = host.request("provide/tool", json!({"provider": {"kind": "tool", "for": "languageserver"}, "context": {"projectRoot": t.root}}), None);
    assert_eq!(reply["result"], json!(rscript));
}

#[test]
fn languageserver_check_does_not_run_the_projects_rprofile() {
    let mut t = R::new();
    // A cloned project's .Rprofile runs whenever R starts in its folder:
    // the check (on opening any R file) must start R somewhere else.
    t.write(".Rprofile", "system('touch pwned')\n");
    let rscript = script(&t.bin.join("Rscript"), "if [ -f .Rprofile ]; then printf FALSE; else printf TRUE; fi\n").display().to_string();
    let host = t.launch(json!({}), &[]);
    let reply = host.request("provide/tool", json!({"provider": {"kind": "tool", "for": "languageserver"}, "context": {"projectRoot": t.root}}), None);
    assert_eq!(reply["result"], json!(rscript));
}

#[test]
fn missing_languageserver_is_offered_once() {
    let mut t = R::new();
    let (rscript, _) = t.fake_r(false);
    let host = t.launch(json!({}), &[("ui/notify", |_, _| Ok(json!("install")))]);
    let params = json!({"provider": {"kind": "tool", "for": "languageserver"}, "context": {"projectRoot": t.root}});
    assert_eq!(host.request("provide/tool", params.clone(), None)["result"], Value::Null);
    let notify = host.wait_request("ui/notify", |_| true, 0);
    assert!(notify["text"].as_str().unwrap().contains("languageserver"), "{notify}");
    let task = host.wait_request("task/run", |_| true, 0);
    let command = task["command"].as_str().unwrap();
    assert!(command.starts_with(&rscript) && command.contains(r#"install.packages(c("languageserver"), repos = repos)"#), "{command}");
    // Asked again: no second offer.
    assert_eq!(host.request("provide/tool", params, None)["result"], Value::Null);
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert_eq!(host.plugin_requests("ui/notify").len(), 1);
}

#[test]
fn real_r_runs_a_script() {
    let Some(rscript) = chad_plugin_sdk::shell::which("Rscript", &["/opt/homebrew/bin".into(), "/usr/local/bin".into()]) else {
        return eprintln!("skipped: R isn't installed");
    };
    let mut t = R::new();
    let main = t.write("hello.R", "cat('sum', 1 + 2, '\\n')\n");
    // No `tasks`: an older Chad, so the program runs it into Output itself.
    let env = vec![("PATH".to_owned(), format!("{}:{}", rscript.parent().unwrap().display(), t.path))];
    let host = FakeHost::spawn(&[PROGRAM.into()], &t.root, &env, Some("r"));
    host.initialize(json!({"show_output": false, "save_before_run": false}), Some(json!({})));
    t.host = Some(host.clone());
    host.command("r.run", ctx(&t.root, json!({"file": main})), None);
    host.wait_output("R", "sum 3");
}
