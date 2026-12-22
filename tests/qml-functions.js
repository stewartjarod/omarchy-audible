"use strict"
// Runs functions of a .qml file in node, against a stand-in for the item they belong to. Not a QML
// engine: no bindings, signals or timers, only the JavaScript of the functions that are asked for.
//
//   const svc = { downloads: {}, run() {} }                      // the properties they read and write
//   loadQml("Service.qml", svc, ["play", "download"])            // now svc.play("...") runs the real code
//
// Every name the code uses must be in the stand-in (or be a JavaScript global): a missing one throws, so
// a renamed property or a new dependency fails the test instead of passing by accident.
const fs = require("fs")
const path = require("path")

const ROOT = path.join(__dirname, "..")

// A .js model of the plugin, evaluated the way QML would import it.
function loadModel(file) {
  const src = fs.readFileSync(path.join(ROOT, file), "utf8").replace(/^\.pragma library\s*$/m, "")
  const mod = { exports: {} }
  new Function("module", "exports", src)(mod, mod.exports)
  return mod.exports
}

function scopeFor(item) {
  return new Proxy(item, {
    has: (t, k) => typeof k === "string",
    get(t, k) {
      if (k === Symbol.unscopables) return undefined
      if (k in t) return t[k]
      if (k in globalThis) return globalThis[k]
      throw new ReferenceError(String(k) + " is not in the test's stand-in")
    },
    set(t, k, v) {
      if (!(k in t)) throw new ReferenceError(String(k) + " is not in the test's stand-in")
      t[k] = v
      return true
    }
  })
}

// `function name(...) {...}`: one line, or up to the closing brace at the same indentation.
function functionSource(src, name) {
  const m = new RegExp("^( *)function " + name + "\\(.*$", "m").exec(src)
  if (!m) throw new Error("no function " + name)
  if (/\}\s*(\/\/.*)?$/.test(m[0])) return m[0]
  const close = "\n" + m[1] + "}\n"
  return src.slice(m.index, src.indexOf(close, m.index) + close.length)
}

// Functions go in under their own name; a `property var name: <expression>` on one line is evaluated.
function loadQml(file, item, names) {
  const src = fs.readFileSync(path.join(ROOT, file), "utf8")
  const id = /^  id: (\w+)$/m.exec(src)[1]
  const scope = scopeFor(item)
  item[id] = scope
  for (const name of names) {
    const prop = new RegExp("^ *(?:readonly )?property var " + name + ": (.*?)(?: +//.*)?$", "m").exec(src)
    const code = prop ? prop[1] : functionSource(src, name)
    item[name] = new Function("scope", "with (scope) { return (" + code + "\n) }")(scope)
  }
  return item
}

module.exports = { loadModel, loadQml }
