"""Written from Chad's component registry by `just sdk-types`: don't edit."""

import json

RULES = json.loads(r"""
{
  "ackKinds": [
    "click",
    "submit",
    "button",
    "action",
    "drop",
    "check"
  ],
  "common": [
    "type",
    "id",
    "tooltip",
    "disabled",
    "grow",
    "fallback",
    "children",
    "when",
    "autofocus",
    "menu",
    "keys"
  ],
  "components": {
    "avatar": {
      "children": false,
      "notIn": [
        "floating"
      ],
      "props": [
        "name",
        "size",
        "src"
      ]
    },
    "banner": {
      "children": false,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "actions",
        "dismiss",
        "icon",
        "role",
        "text"
      ],
      "slots": [
        {
          "many": true,
          "prop": "actions"
        }
      ]
    },
    "breadcrumbs": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "items"
      ]
    },
    "button": {
      "children": false,
      "notIn": [
        "notification",
        "menu"
      ],
      "props": [
        "active",
        "args",
        "busy",
        "command",
        "confirm",
        "icon",
        "iconRole",
        "keys",
        "kind",
        "label",
        "role"
      ]
    },
    "canvas": {
      "children": false,
      "notIn": [
        "settings",
        "modal",
        "hover",
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "commands",
        "label",
        "rows",
        "viewBox",
        "zoom"
      ]
    },
    "card": {
      "children": true,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "chips",
        "icon",
        "subtitle",
        "title"
      ]
    },
    "checkbox": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "bind",
        "error",
        "label",
        "value",
        "width"
      ]
    },
    "chip": {
      "children": false,
      "props": [
        "args",
        "color",
        "command",
        "icon",
        "role",
        "style",
        "text"
      ]
    },
    "code": {
      "children": false,
      "notIn": [
        "menu",
        "floating"
      ],
      "props": [
        "lang",
        "lineNumbers",
        "text",
        "wrap"
      ]
    },
    "color": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "alpha",
        "bind",
        "clearable",
        "contrast",
        "error",
        "formats",
        "hideLabel",
        "label",
        "live",
        "mode",
        "palette",
        "value",
        "width"
      ]
    },
    "column": {
      "children": true,
      "notIn": [
        "menu",
        "floating"
      ],
      "props": [
        "align",
        "gap",
        "pad"
      ]
    },
    "comment": {
      "children": true,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "actions",
        "author",
        "avatar",
        "tag",
        "text",
        "when"
      ],
      "slots": [
        {
          "many": true,
          "prop": "actions"
        }
      ]
    },
    "date": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "bind",
        "clearable",
        "error",
        "hideLabel",
        "label",
        "max",
        "min",
        "time",
        "value",
        "width"
      ]
    },
    "details": {
      "children": false,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "items"
      ]
    },
    "diff": {
      "children": false,
      "notIn": [
        "menu",
        "floating"
      ],
      "props": [
        "context",
        "lang",
        "new",
        "old",
        "patch"
      ]
    },
    "event": {
      "children": false,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "actor",
        "icon",
        "role",
        "text",
        "when"
      ]
    },
    "field": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "control",
        "error",
        "help",
        "label",
        "required"
      ],
      "slots": [
        {
          "many": false,
          "prop": "control"
        }
      ]
    },
    "form": {
      "children": true,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "busy",
        "cancel",
        "closeOnSubmit",
        "error",
        "submit",
        "submitDisabled"
      ]
    },
    "grid": {
      "children": true,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "columns",
        "gap",
        "minWidth"
      ]
    },
    "image": {
      "children": false,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "alt",
        "fit",
        "src",
        "width"
      ]
    },
    "input": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "bind",
        "clear",
        "clearable",
        "counter",
        "debounceMs",
        "error",
        "files",
        "hideLabel",
        "icon",
        "label",
        "links",
        "loading",
        "maxLength",
        "maxRows",
        "multiline",
        "password",
        "placeholder",
        "preview",
        "readonly",
        "reveal",
        "rows",
        "validate",
        "value",
        "width"
      ]
    },
    "item": {
      "children": false,
      "notIn": [
        "floating"
      ],
      "props": [
        "args",
        "badge",
        "busy",
        "buttons",
        "chips",
        "command",
        "detail",
        "icon",
        "iconRole",
        "keys",
        "label",
        "role",
        "title"
      ],
      "slots": [
        {
          "many": true,
          "prop": "buttons"
        }
      ]
    },
    "keys": {
      "children": false,
      "props": [
        "command",
        "keys"
      ]
    },
    "list": {
      "children": false,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "card",
        "dense",
        "draggable",
        "drop",
        "empty",
        "filter",
        "find",
        "items",
        "label",
        "moveMenu",
        "revision",
        "rows",
        "select",
        "selected",
        "total"
      ]
    },
    "markdown": {
      "children": false,
      "notIn": [
        "floating"
      ],
      "props": [
        "size",
        "text"
      ]
    },
    "number": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "bind",
        "clearable",
        "error",
        "hideLabel",
        "label",
        "max",
        "min",
        "placeholder",
        "step",
        "unit",
        "value",
        "width"
      ]
    },
    "page": {
      "children": true,
      "notIn": [
        "side",
        "bottom",
        "settings",
        "modal",
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "actions",
        "aside",
        "chips",
        "fill",
        "hints",
        "icon",
        "meta",
        "refreshing",
        "status",
        "subtitle",
        "title"
      ],
      "slots": [
        {
          "many": true,
          "prop": "actions"
        },
        {
          "many": true,
          "prop": "aside"
        }
      ]
    },
    "popover": {
      "children": true,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "open",
        "trigger"
      ],
      "slots": [
        {
          "many": false,
          "prop": "trigger"
        }
      ]
    },
    "progress": {
      "children": false,
      "props": [
        "label",
        "role",
        "value"
      ]
    },
    "radio": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "bind",
        "error",
        "hideLabel",
        "label",
        "options",
        "style",
        "value",
        "width"
      ]
    },
    "row": {
      "children": true,
      "notIn": [
        "floating"
      ],
      "props": [
        "align",
        "gap",
        "justify",
        "stack",
        "wrap"
      ]
    },
    "scroll": {
      "children": true,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "rows"
      ]
    },
    "section": {
      "children": true,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "actions",
        "collapsed",
        "collapsible",
        "count",
        "icon",
        "title"
      ],
      "slots": [
        {
          "many": true,
          "prop": "actions"
        }
      ]
    },
    "select": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "bind",
        "clearable",
        "create",
        "error",
        "hideLabel",
        "label",
        "loading",
        "multiple",
        "options",
        "placeholder",
        "searchable",
        "value",
        "width"
      ]
    },
    "separator": {
      "children": false,
      "notIn": [
        "menu"
      ],
      "props": [
        "label"
      ]
    },
    "setting": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "control",
        "error",
        "help",
        "label",
        "required"
      ],
      "slots": [
        {
          "many": false,
          "prop": "control"
        }
      ]
    },
    "slider": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "bind",
        "error",
        "hideLabel",
        "label",
        "live",
        "max",
        "min",
        "step",
        "value",
        "width"
      ]
    },
    "spacer": {
      "children": false,
      "props": []
    },
    "split": {
      "children": true,
      "notIn": [
        "settings",
        "modal",
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "direction",
        "min",
        "sizes"
      ]
    },
    "stat": {
      "children": false,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "delta",
        "icon",
        "label",
        "role",
        "value"
      ]
    },
    "state": {
      "children": false,
      "notIn": [
        "menu",
        "floating"
      ],
      "props": [
        "actions",
        "detail",
        "icon",
        "kind",
        "text"
      ],
      "slots": [
        {
          "many": true,
          "prop": "actions"
        }
      ]
    },
    "switch": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render",
        "floating"
      ],
      "props": [
        "bind",
        "error",
        "label",
        "value",
        "width"
      ]
    },
    "table": {
      "children": false,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "columns",
        "dense",
        "draggable",
        "drop",
        "empty",
        "filter",
        "find",
        "items",
        "label",
        "moveMenu",
        "resizable",
        "revision",
        "rows",
        "select",
        "selected",
        "sort",
        "total"
      ]
    },
    "tabs": {
      "children": true,
      "notIn": [
        "settings",
        "hover",
        "notification",
        "menu",
        "render",
        "floating"
      ],
      "props": [
        "selected",
        "tabs"
      ]
    },
    "text": {
      "children": false,
      "notIn": [
        "floating"
      ],
      "props": [
        "lines",
        "mono",
        "role",
        "selectable",
        "size",
        "text",
        "truncate"
      ]
    },
    "timeline": {
      "children": true,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": []
    },
    "toolbar": {
      "children": false,
      "notIn": [
        "hover",
        "notification",
        "menu",
        "transcript",
        "render"
      ],
      "props": [
        "hints",
        "items"
      ],
      "slots": [
        {
          "many": true,
          "prop": "items"
        }
      ]
    },
    "tree": {
      "children": false,
      "notIn": [
        "notification",
        "menu",
        "floating"
      ],
      "props": [
        "dense",
        "draggable",
        "drop",
        "empty",
        "expanded",
        "filter",
        "find",
        "items",
        "label",
        "moveMenu",
        "revision",
        "rows",
        "select",
        "selected",
        "total"
      ]
    }
  },
  "features": [
    "eventResult",
    "refused",
    "reveal",
    "toast",
    "invalidate",
    "restore",
    "eventInfo",
    "confirm",
    "badgeRole",
    "size",
    "origin"
  ],
  "keyedPlaces": [
    "tab",
    "modal"
  ],
  "limits": {
    "badge": 8,
    "canvasBytes": 1048576,
    "canvasCommands": 20000,
    "canvasImages": 200,
    "depth": 32,
    "groupDepth": 32,
    "markdown": 102400,
    "messageBytes": 1048576,
    "nodes": 5000,
    "panels": 20,
    "text": 65536,
    "updatesPerSecond": 30
  },
  "toolbarItems": [
    "button",
    "chip",
    "input",
    "keys",
    "spacer",
    "separator",
    "popover"
  ]
}
""")
