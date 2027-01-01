//! Tree-sitter grammar(s) of the chad-code `r` plugin: `r`.
//!
//! Built as a shared library (see `build.sh`) and loaded at runtime with
//! `chad_syntax::load_grammar(path, "chad_grammar_r")`. The exported symbol
//! is deliberately not called `tree_sitter_r`: that name already belongs to
//! the grammar's C object linked in here. `language_r` gives in-process
//! access (tests).

use tree_sitter_language::LanguageFn;

/// Raw `TSLanguage` pointer of the `r` grammar (C ABI entry point).
#[unsafe(no_mangle)]
pub extern "C" fn chad_grammar_r() -> *const () {
    // SAFETY: the grammar crate's language function takes no arguments and
    // returns a pointer to a static `TSLanguage`.
    unsafe { tree_sitter_r::LANGUAGE.into_raw()() }
}

/// The `r` grammar for in-process use (`tree_sitter::Language::new`).
pub fn language_r() -> LanguageFn {
    tree_sitter_r::LANGUAGE
}
