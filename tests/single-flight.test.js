"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const { loadModel } = require("./qml-functions.js")

const F = loadModel("SingleFlight.js")

// A job whose runs are ended by hand: runs[i]() ends run i.
function job() {
  const runs = []
  return { runs, f: F.create((over) => runs.push(over)) }
}

test("the first request runs at once and answers when the run is over", () => {
  const { runs, f } = job(), log = []
  f.request(() => log.push("a"))
  assert.equal(runs.length, 1)
  assert.deepEqual(log, [])
  runs[0]()
  assert.deepEqual(log, ["a"])
  assert.equal(runs.length, 1)
})

test("requests during a run share one more run, which answers them", () => {
  const { runs, f } = job(), log = []
  f.request(() => log.push("first"))
  f.request(() => log.push("b")); f.request(); f.request(() => log.push("c"))
  assert.equal(runs.length, 1)
  runs[0]()
  assert.deepEqual(log, ["first"])
  assert.equal(runs.length, 2)
  runs[1]()
  assert.deepEqual(log, ["first", "b", "c"])
  assert.equal(runs.length, 2)
})

test("a tick runs when idle and is dropped during a run", () => {
  const { runs, f } = job()
  f.tick(); f.tick(); f.tick()
  runs[0]()
  assert.equal(runs.length, 1)
  f.tick()
  assert.equal(runs.length, 2)
})

test("over counts once per run, even when it is called late", () => {
  const { runs, f } = job()
  let n = 0
  f.request(() => n++)
  f.request(() => n++)
  runs[0](); runs[0](); runs[0]()
  assert.equal(n, 1)
  assert.equal(runs.length, 2)
  runs[1]()
  assert.equal(n, 2)
})

test("a callback may ask again: it gets a new run, together with those already waiting", () => {
  const { runs, f } = job(), log = []
  f.request(() => f.request(() => log.push("again")))
  f.request(() => log.push("waiting"))
  runs[0]()
  assert.equal(runs.length, 2)
  runs[1]()
  assert.deepEqual(log.sort(), ["again", "waiting"])
  assert.equal(runs.length, 2)
})

test("a run that throws, or ends before it returns, does not block the next", (t) => {
  t.mock.method(console, "warn", () => {})
  let mode = "throw", n = 0
  const f = F.create((over) => { if (mode === "throw") throw new Error("no"); over() })
  f.request(() => n++)
  assert.equal(n, 1)
  mode = "at once"
  f.request(() => n++)
  f.tick()
  assert.equal(n, 2)
})

test("a callback that throws does not silence the others or the next run", (t) => {
  t.mock.method(console, "warn", () => {})
  const { runs, f } = job()
  let n = 0
  f.request(() => { throw new Error("a bug") })
  runs[0]()
  f.request(() => { throw new Error("a bug") })
  f.request(() => n++)
  runs[1]()
  runs[2]()
  assert.equal(n, 1)
  f.tick()
  assert.equal(runs.length, 4)
})
