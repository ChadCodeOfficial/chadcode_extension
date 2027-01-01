; Python highlights. Adapted from nvim-treesitter (Apache-2.0)
; queries/python/highlights.scm for the tree-sitter-python 0.25 grammar.
; For the same node a later pattern wins, so general rules come first.

; ---------------------------------------------------------------- names

(identifier) @variable

((identifier) @type
  (#match? @type "^[A-Z].*[a-z]"))

((identifier) @constant
  (#match? @constant "^[A-Z][A-Z_0-9]*$"))

((identifier) @constant.builtin
  (#match? @constant.builtin "^__[a-zA-Z0-9_]*__$"))

((identifier) @constant.builtin
  (#any-of? @constant.builtin
    "NotImplemented" "Ellipsis" "quit" "exit" "copyright" "credits" "license"))

"_" @constant.builtin

((attribute
  attribute: (identifier) @variable.member)
  (#match? @variable.member "^[a-z_].*$"))

((assignment
  left: (identifier) @type.definition
  (type
    (identifier) @_annotation))
  (#eq? @_annotation "TypeAlias"))

((assignment
  left: (identifier) @type.definition
  right: (call
    function: (identifier) @_func))
  (#any-of? @_func "TypeVar" "NewType" "ParamSpec" "TypeVarTuple"))

(type_alias_statement
  "type" @keyword.type)

; ---------------------------------------------------------------- functions

(call
  function: (identifier) @function.call)

(call
  function: (attribute
    attribute: (identifier) @function.method.call))

((call
  function: (identifier) @constructor)
  (#match? @constructor "^[A-Z]"))

((call
  function: (attribute
    attribute: (identifier) @constructor))
  (#match? @constructor "^[A-Z]"))

((call
  function: (identifier) @function.builtin)
  (#any-of? @function.builtin
    "abs" "aiter" "all" "anext" "any" "ascii" "bin" "bool" "breakpoint" "bytearray" "bytes"
    "callable" "chr" "classmethod" "compile" "complex" "delattr" "dict" "dir" "divmod"
    "enumerate" "eval" "exec" "filter" "float" "format" "frozenset" "getattr" "globals"
    "hasattr" "hash" "help" "hex" "id" "input" "int" "isinstance" "issubclass" "iter" "len"
    "list" "locals" "map" "max" "memoryview" "min" "next" "object" "oct" "open" "ord" "pow"
    "print" "property" "range" "repr" "reversed" "round" "set" "setattr" "slice" "sorted"
    "staticmethod" "str" "sum" "super" "tuple" "type" "vars" "zip" "__import__"))

(function_definition
  name: (identifier) @function)

(class_definition
  body: (block
    (function_definition
      name: (identifier) @function.method)))

(class_definition
  body: (block
    (decorated_definition
      (function_definition
        name: (identifier) @function.method))))

((class_definition
  body: (block
    (function_definition
      name: (identifier) @constructor)))
  (#any-of? @constructor "__new__" "__init__"))

; Decorators

(decorator
  (identifier) @attribute)

(decorator
  (attribute
    attribute: (identifier) @attribute))

(decorator
  (call
    (identifier) @attribute))

(decorator
  (call
    (attribute
      attribute: (identifier) @attribute)))

((decorator
  (identifier) @attribute.builtin)
  (#any-of? @attribute.builtin "classmethod" "property" "staticmethod"))

; ---------------------------------------------------------------- parameters

(parameters
  (identifier) @variable.parameter)

(lambda_parameters
  (identifier) @variable.parameter)

(lambda_parameters
  (tuple_pattern
    (identifier) @variable.parameter))

(keyword_argument
  name: (identifier) @variable.parameter)

(default_parameter
  name: (identifier) @variable.parameter)

(typed_parameter
  (identifier) @variable.parameter)

(typed_default_parameter
  name: (identifier) @variable.parameter)

(parameters
  (list_splat_pattern
    (identifier) @variable.parameter))

(parameters
  (dictionary_splat_pattern
    (identifier) @variable.parameter))

(typed_parameter
  (list_splat_pattern
    (identifier) @variable.parameter))

(typed_parameter
  (dictionary_splat_pattern
    (identifier) @variable.parameter))

((identifier) @variable.builtin
  (#any-of? @variable.builtin "self" "cls"))

; ---------------------------------------------------------------- types

(type
  (identifier) @type)

(type
  (subscript
    (identifier) @type))

(type
  (generic_type
    (identifier) @type))

((type
  (identifier) @type.builtin)
  (#any-of? @type.builtin
    "bool" "bytearray" "bytes" "complex" "dict" "float" "frozenset" "int" "list"
    "memoryview" "object" "range" "set" "slice" "str" "tuple" "type"))

(class_definition
  name: (identifier) @type)

(class_definition
  superclasses: (argument_list
    (identifier) @type))

((call
  function: (identifier) @_isinstance
  arguments: (argument_list
    (_)
    (identifier) @type))
  (#eq? @_isinstance "isinstance"))

((identifier) @type.builtin
  (#any-of? @type.builtin
    ; https://docs.python.org/3/library/exceptions.html
    "BaseException" "Exception" "ArithmeticError" "BufferError" "LookupError" "AssertionError"
    "AttributeError" "EOFError" "FloatingPointError" "GeneratorExit" "ImportError"
    "ModuleNotFoundError" "IndexError" "KeyError" "KeyboardInterrupt" "MemoryError" "NameError"
    "NotImplementedError" "OSError" "OverflowError" "RecursionError" "ReferenceError"
    "RuntimeError" "StopIteration" "StopAsyncIteration" "SyntaxError" "IndentationError"
    "TabError" "SystemError" "SystemExit" "TypeError" "UnboundLocalError" "UnicodeError"
    "UnicodeEncodeError" "UnicodeDecodeError" "UnicodeTranslateError" "ValueError"
    "ZeroDivisionError" "EnvironmentError" "IOError" "WindowsError" "BlockingIOError"
    "ChildProcessError" "ConnectionError" "BrokenPipeError" "ConnectionAbortedError"
    "ConnectionRefusedError" "ConnectionResetError" "FileExistsError" "FileNotFoundError"
    "InterruptedError" "IsADirectoryError" "NotADirectoryError" "PermissionError"
    "ProcessLookupError" "TimeoutError" "Warning" "UserWarning" "DeprecationWarning"
    "PendingDeprecationWarning" "SyntaxWarning" "RuntimeWarning" "FutureWarning"
    "ImportWarning" "UnicodeWarning" "BytesWarning" "ResourceWarning" "EncodingWarning"
    "BaseExceptionGroup" "ExceptionGroup"))

; ---------------------------------------------------------------- imports

(import_statement
  name: (dotted_name
    (identifier) @module))

(import_statement
  name: (aliased_import
    name: (dotted_name
      (identifier) @module)
    alias: (identifier) @module))

(import_from_statement
  module_name: (dotted_name
    (identifier) @module))

(import_from_statement
  module_name: (relative_import
    (dotted_name
      (identifier) @module)))

; ---------------------------------------------------------------- literals

(none) @constant.builtin

[
  (true)
  (false)
] @boolean

(integer) @number

(float) @number.float

(comment) @comment

((comment) @keyword.directive
  (#match? @keyword.directive "^#!/"))

(string) @string

[
  (escape_sequence)
  (escape_interpolation)
] @string.escape

; Docstrings: the first string of a module, class or function body.
(module
  .
  (comment)*
  .
  (expression_statement
    (string) @string.documentation))

(class_definition
  body: (block
    .
    (expression_statement
      (string) @string.documentation)))

(function_definition
  body: (block
    .
    (expression_statement
      (string) @string.documentation)))

(interpolation
  (identifier) @variable)

(format_specifier) @string.special

(type_conversion) @function.macro

; ---------------------------------------------------------------- operators

[
  "-" "-=" ":=" "!=" "*" "**" "**=" "*=" "/" "//" "//=" "/=" "&" "&=" "%" "%=" "^" "^="
  "+" "+=" "<" "<<" "<<=" "<=" "<>" "=" "==" ">" ">=" ">>" ">>=" "@" "@=" "|" "|=" "~"
  "->"
] @operator

(decorator
  "@" @attribute)

; ---------------------------------------------------------------- keywords

[
  "and"
  "in"
  "is"
  "not"
  "or"
  "is not"
  "not in"
  "del"
] @keyword.operator

[
  "def"
  "lambda"
] @keyword.function

[
  "assert"
  "exec"
  "global"
  "nonlocal"
  "pass"
  "print"
  "with"
  "as"
] @keyword

"class" @keyword.type

[
  "async"
  "await"
] @keyword.coroutine

[
  "return"
  "yield"
] @keyword.return

(yield
  "from" @keyword.return)

(future_import_statement
  "from" @keyword.import
  "__future__" @module.builtin)

(import_from_statement
  "from" @keyword.import)

"import" @keyword.import

(aliased_import
  "as" @keyword.import)

(wildcard_import
  "*" @character.special)

[
  "if"
  "elif"
  "else"
  "match"
  "case"
] @keyword.conditional

(conditional_expression
  [
    "if"
    "else"
  ] @keyword.conditional.ternary)

[
  "for"
  "while"
  "break"
  "continue"
] @keyword.repeat

(for_in_clause
  "in" @keyword.repeat)

[
  "try"
  "except"
  "raise"
  "finally"
] @keyword.exception

(raise_statement
  "from" @keyword.exception)

(try_statement
  (else_clause
    "else" @keyword.exception))

; ---------------------------------------------------------------- punctuation

[
  "("
  ")"
  "["
  "]"
  "{"
  "}"
] @punctuation.bracket

[
  ","
  "."
  ":"
  ";"
  (ellipsis)
] @punctuation.delimiter

(line_continuation) @punctuation.special

; f-string braces: after the brackets above, so they win.
(interpolation
  "{" @punctuation.special
  "}" @punctuation.special)
