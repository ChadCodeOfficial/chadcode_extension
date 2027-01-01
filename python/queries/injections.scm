; Python injections. Adapted from nvim-treesitter (Apache-2.0).

((comment) @injection.content
  (#set! injection.language "comment"))

; re.compile(r"...") / re.match / re.search / …: regular expressions
(call
  function: (attribute
    object: (identifier) @_re
    attribute: (identifier) @_fn)
  arguments: (argument_list
    .
    (string
      (string_content) @injection.content))
  (#eq? @_re "re")
  (#any-of? @_fn "compile" "search" "match" "fullmatch" "sub" "subn" "findall" "finditer" "split")
  (#set! injection.language "regex"))

; cursor.execute("SELECT …") / executemany / executescript: SQL
(call
  function: (attribute
    attribute: (identifier) @_fn)
  arguments: (argument_list
    .
    (string
      (string_content) @injection.content))
  (#any-of? @_fn "execute" "executemany" "executescript")
  (#set! injection.language "sql"))

; A string that starts with a `-- sql` / `/* sql */` style hint
((string
  (string_content) @injection.content)
  (#match? @injection.content "^\\s*(--|/\\*)\\s*sql\\b")
  (#set! injection.language "sql"))
