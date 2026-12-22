"use strict"
// Service.qml's own functions (see qml-functions.js) with a stand-in for running commands.
const test = require("node:test")
const assert = require("node:assert/strict")
const { loadModel, loadQml } = require("./qml-functions.js")

const Lib = loadModel("LibraryModel.js"), Player = loadModel("PlayerModel.js"), Setup = loadModel("SetupModel.js")

const ASIN = "B0SMPL0001"
const asinOf = (i) => "B0" + String(i).padStart(8, "0")

// calls holds every command started: { argv, input, deadline, done }. A test answers one with done(...).
function service(over) {
  const calls = []
  const s = Object.assign({
    Lib, Player, Setup, calls,
    run: (argv, done, o) => { calls.push(Object.assign({ argv, done }, o || {})); return {} },
    books: [], rawBooks: [], localAsins: {}, localFiles: {}, downloads: {}, resume: {}, plays: {},
    asin: "", hasBook: false, playing: false, loading: false, startingAsin: "", lastAsin: "", pendingPlay: "",
    downloadQueue: [], activeDownload: "", downloadQueueMax: 100, downloadSettingsOk: true, downloadDeadlineSec: 60,
    downloadQuality: "high", booksDir: "/books", setupLog: "", speed: 1, volume: 100,
    prefetched: [], phoneSync: { prefetch: (a) => s.prefetched.push(a) },
    rebuildBooks() {}, saveSoon() {}, mpvSend() {}, whenLinked() {}, rememberPosition() {}, resumePosition: () => 0
  }, over)
  return loadQml("Service.qml", s, ["bookFor", "asinFromPath", "isKnown", "isLocal", "withKey", "play", "startPlayback", "download",
    "pumpDownloads", "ensureDownloadSettings", "runDownload", "failDownload", "markFinished", "unmarkFinished"])
}

// ---------------------------------------------------------------- what other programs can send over IPC

const NOT_BOOKS = ["x", "", "../..", "b0smpl0001", "B0SMPL00011", "B0SMPL0001\n", " B0SMPL0001", "constructor", "__proto__", "x".repeat(1e6)]

test("isAsin: ten capitals and digits, nothing else", () => {
  assert.equal(Lib.isAsin(ASIN), true)
  assert.equal(Lib.isAsin("1977300472"), true)
  for (const bad of NOT_BOOKS.concat([undefined, null, 1977300472, [ASIN]])) assert.equal(Lib.isAsin(bad), false, String(bad).slice(0, 20))
})

test("play and download refuse anything that is not a book ID, and leave no trace of it", () => {
  for (const f of ["play", "download"]) {
    for (const bad of NOT_BOOKS) {
      const s = service({ books: [{ asin: bad }] })   // even when Audible's own reply names it
      s[f](bad)
      assert.deepEqual([s.calls, s.prefetched, s.downloadQueue, s.pendingPlay, s.activeDownload, Object.keys(s.downloads)],
        [[], [], [], "", "", []], f + " " + bad.slice(0, 20))
      assert.notEqual(s.setupLog, "")
    }
  }
})

test("a download that cannot be built fails like any other, and the next one runs", () => {
  const s = service({ downloadQueue: ["not a book", ASIN], pendingPlay: "not a book" })
  s.pumpDownloads()
  assert.equal(s.activeDownload, ASIN)
  assert.equal(s.pendingPlay, "")
  assert.deepEqual(s.calls.map((c) => c.argv[3]), [ASIN])
})

test("at most 100 books wait to download; one more is refused with a message", () => {
  const s = service()
  for (let i = 0; i < 101; i++) assert.equal(s.download(asinOf(i)), true)   // one runs, 100 wait
  assert.equal(s.setupLog, "")
  s.pendingPlay = asinOf(5)
  s.play(asinOf(500))
  assert.equal(s.downloadQueue.length, 100)
  assert.match(s.setupLog, /Too many/)
  assert.equal(s.downloads[asinOf(500)], undefined)
  assert.equal(s.pendingPlay, asinOf(5), "the book that was waiting to play still is")
  assert.equal(s.download(asinOf(5)), true, "one that is already waiting is not refused")
})

test("a failed download is remembered for a book of yours, not for a made-up one", () => {
  const s = service({ books: [{ asin: ASIN }] })
  s.download(ASIN)
  s.calls.pop().done(1, "", "no network")
  assert.equal(s.downloads[ASIN].state, "failed")
  s.download(asinOf(1))
  s.calls.pop().done(1, "", "no such book")
  assert.deepEqual(Object.keys(s.downloads), [ASIN])
  assert.equal(s.activeDownload, "")
})

test("markFinished counts only a book that is in the library, downloaded or loaded now", () => {
  const known = [{ books: [{ asin: ASIN }] }, { localAsins: { [ASIN]: true } }, { asin: ASIN }]
  for (const where of known) {
    const s = service(where)
    assert.match(s.markFinished(ASIN), /^Marked finished/)
    assert.equal(s.plays[ASIN].count, 1)
  }
  for (const bad of NOT_BOOKS.concat([ASIN])) {
    const s = service({ books: [{ asin: "x" }, { asin: "" }] })
    s.markFinished(bad)
    assert.deepEqual([Object.keys(s.plays), Object.keys(s.resume)], [[], []], bad.slice(0, 20))
    s.unmarkFinished(bad)
    assert.deepEqual([Object.keys(s.plays), Object.keys(s.resume)], [[], []], bad.slice(0, 20))
  }
})

// ---------------------------------------------------------------- starting a book

const FILE = "/books/" + ASIN + "/" + ASIN + ".AAX_22_64.aaxc"

function starting() {
  const sent = []
  const s = service({ localAsins: { [ASIN]: true }, localFiles: { [ASIN]: FILE }, whenLinked: (f) => f(), mpvSend: (c) => sent.push(c) })
  s.play(ASIN)
  assert.equal(s.loading, true)
  assert.equal(s.calls.length, 1)
  return { s, sent, voucher: s.calls[0] }
}

test("play reads the book's voucher from the books folder and hands mpv the file with its key", () => {
  const { sent, voucher } = starting()
  assert.deepEqual(voucher.argv, Player.readVoucherArgs("/books"))
  assert.equal(voucher.input, FILE.replace(".aaxc", ".voucher") + "\n")
  voucher.done(0, '{"key":"0a","iv":"0b"}', "")
  assert.deepEqual(sent, Player.loadCommands(FILE, { key: "0a", iv: "0b" }, { start: 0, speed: 1, volume: 100 }))
})

test("a voucher that is refused, or that takes over 10 seconds, ends the wait and says so", () => {
  const { s, sent, voucher } = starting()
  assert.equal(voucher.deadline, 10)
  voucher.done(124, "", "")
  assert.equal(s.loading, false)
  assert.match(s.setupLog, /^Could not read this book's license file/)
  assert.deepEqual(sent, [])
})
