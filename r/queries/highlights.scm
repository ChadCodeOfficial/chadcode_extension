; R highlights for Chad: r-lib/tree-sitter-r's queries/highlights.scm with
; nvim-treesitter capture names, plus roxygen comments, `$` / `@` members
; and common base functions. Later patterns win over earlier ones.

; Literals

(integer) @number
(float) @number.float
(complex) @number

(string) @string
(string (string_content (escape_sequence) @string.escape))

; Comments (roxygen `#'` blocks are documentation)

(comment) @comment

((comment) @comment.documentation
  (#match? @comment.documentation "^#'"))

; Operators

[
  "?" ":=" "=" "<-" "<<-" "->" "->>"
  "~" "|>" "||" "|" "&&" "&"
  "<" "<=" ">" ">=" "==" "!="
  "+" "-" "*" "/" "::" ":::"
  "**" "^" "$" "@" ":" "!"
  "special"
] @operator

; Punctuation

[
  "("  ")"
  "{"  "}"
  "["  "]"
  "[[" "]]"
] @punctuation.bracket

(comma) @punctuation.delimiter

; Variables

(identifier) @variable

; `df$column`, `obj@slot`
(extract_operator rhs: (identifier) @variable.member)

; Functions: definitions

(binary_operator
  lhs: (identifier) @function
  operator: "<-"
  rhs: (function_definition))

(binary_operator
  lhs: (identifier) @function
  operator: "="
  rhs: (function_definition))

(binary_operator
  lhs: (identifier) @function
  operator: "<<-"
  rhs: (function_definition))

; Functions: calls

(call function: (identifier) @function.call)

(call function: (extract_operator rhs: (identifier) @function.method.call))

((call function: (identifier) @function.builtin)
  (#any-of? @function.builtin
    "library" "require" "requireNamespace" "loadNamespace" "attachNamespace"
    "source" "sys.source"
    "stop" "warning" "message" "signalCondition" "stopifnot"
    "tryCatch" "try" "withCallingHandlers" "on.exit"
    "invisible" "missing" "match.arg" "nargs" "Recall"
    "UseMethod" "NextMethod" "standardGeneric"))

; `return()` is an ordinary call in the grammar, but reads as a keyword.
((call function: (identifier) @keyword.return)
  (#eq? @keyword.return "return"))

; Parameters and named arguments

(parameters (parameter name: (identifier) @variable.parameter))
(arguments (argument name: (identifier) @variable.parameter))

; Namespaces: `dplyr::filter`

(namespace_operator lhs: (identifier) @module)

(call function: (namespace_operator rhs: (identifier) @function.call))

; Keywords

(function_definition name: "function" @keyword.function)
(function_definition name: "\\" @keyword.function)

[
  "in"
  (next)
  (break)
] @keyword.repeat

[
  "if"
  "else"
] @keyword.conditional

[
  "while"
  "repeat"
  "for"
] @keyword.repeat

[
  (true)
  (false)
] @boolean

[
  (null)
  (inf)
  (nan)
  (na)
  (dots)
  (dot_dot_i)
] @constant.builtin

; Errors

(ERROR) @error
