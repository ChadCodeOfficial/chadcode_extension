//! Tree-sitter grammar(s) of the chad-code `python` plugin: `python`.
//!
//! Built as a shared library (see `scripts/build-plugins.sh`) and loaded at
//! runtime with `chad_syntax::load_grammar(path, "chad_grammar_<name>")`.
//! The exported symbols are deliberately not called `tree_sitter_<name>`:
//! that name already belongs to the grammar's C object linked in here.
//! The `language_<name>` functions give in-process access (tests).

use tree_sitter_language::LanguageFn;

/// Raw `TSLanguage` pointer of the `python` grammar (C ABI entry point).
#[unsafe(no_mangle)]
pub extern "C" fn chad_grammar_python() -> *const () {
    // SAFETY: the grammar crate's language function takes no arguments and
    // returns a pointer to a static `TSLanguage`.
    unsafe { tree_sitter_python::LANGUAGE.into_raw()() }
}

/// The `python` grammar for in-process use (`tree_sitter::Language::new`).
pub fn language_python() -> LanguageFn {
    tree_sitter_python::LANGUAGE
}
