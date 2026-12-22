"use strict"
// Service.qml's own functions (see qml-functions.js) with a stand-in for running commands.
const test = require("node:test")
const assert = require("node:assert/strict")
const { loadModel, loadQml } = require("./qml-functions.js")

const Lib = loadModel("LibraryModel.js"), Player = loadModel("PlayerModel.js"), Setup = loadModel("SetupModel.js")
const Flight = loadModel("SingleFlight.js")

const ASIN = "B0SMPL0001"
const asinOf = (i) => "B0" + String(i).padStart(8, "0")

// calls holds every command started: { argv, input, deadline, done }. A test answers one with done(...).
function service(over) {
  const calls = []
  const s = Object.assign({
    Lib, Player, Setup, Flight, calls,
    run: (argv, done, o) => { calls.push(Object.assign({ argv, done }, o || {})); return {} },
    books: [], rawBooks: [], localAsins: {}, localFiles: {}, downloads: {}, resume: {}, plays: {},
    asin: "", hasBook: false, playing: false, loading: false, startingAsin: "", lastAsin: "", pendingPlay: "",
    downloadQueue: [], activeDownload: "", downloadQueueMax: 100, downloadSettingsOk: true, downloadDeadlineSec: 60,
    downloadQuality: "high", libraryOpen: false, booksDir: "/books", setupLog: "", speed: 1, volume: 100,
    prefetched: [], phoneSync: { prefetch: (a) => s.prefetched.push(a) },
    rebuildBooks() {}, saveSoon() {}, mpvSend() {}, whenLinked() {}, rememberPosition() {}, resumePosition: () => 0
  }, over)
  return loadQml("Service.qml", s, ["bookFor", "asinFromPath", "isKnown", "isLocal", "withKey", "play", "startPlayback", "download",
    "pumpDownloads", "ensureDownloadSettings", "runDownload", "failDownload", "markFinished", "unmarkFinished",
    "scanFlight", "scanLocal", "scanBooks", "sizeFlight", "measureDownload"])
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

test("play asks where the phone is only for a book of yours", () => {
  const s = service({ books: [{ asin: ASIN }] })
  s.play(asinOf(1))
  s.play(ASIN)
  assert.deepEqual(s.prefetched, [ASIN])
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

test("a command that could not be started is answered as a failure, so nothing waits for it", () => {
  const Api = loadModel("ApiRequest.js"), Proc = loadModel("ProcessModel.js")
  const none = { createObject: () => null }
  for (const [argv, opts] of [[["true"], {}], [["true"], { line: () => {} }], [Api.request("GET", "/1.0/library", {}), {}], [Api.request("GET", "not a path", {}), {}]]) {
    const s = loadQml("Service.qml", { Api, Proc, cmdComponent: none, cmdLinesComponent: none }, ["run"])
    const codes = []
    assert.equal(s.run(argv, (code) => codes.push(code), opts), null)
    assert.equal(codes.length, 1)
    assert.notEqual(codes[0], 0)
    assert.equal(s.run(argv, null, opts), null)
  }
})

// ---------------------------------------------------------------- one command at a time

const found = (...asins) => asins.map((a) => "/books/" + a + "/" + a + ".aaxc").join("\n")

test("scanning again while a scan hangs starts one more scan, not one per request", () => {
  const s = service(), answers = []
  s.scanLocal()
  for (let i = 0; i < 50; i++) s.scanLocal(() => answers.push(Object.keys(s.localAsins)))
  assert.equal(s.calls.length, 1)
  s.calls[0].done(0, found(asinOf(1)), "")
  assert.equal(s.calls.length, 2)
  assert.deepEqual(answers, [], "that scan started before they asked")
  s.calls[1].done(0, found(asinOf(2)), "")
  assert.equal(answers.length, 50)
  assert.deepEqual(answers[0], [asinOf(2)])
  assert.equal(s.calls.length, 2)
})

test("a scan that fails, or cannot start, still answers and does not block the next one", () => {
  const s = service()
  let answers = 0
  s.scanLocal(() => answers++)
  s.calls[0].done(124, "", "")
  assert.equal(answers, 1)
  const run = s.run
  s.run = (argv, done) => { done(1, "", ""); return null }
  s.scanLocal(() => answers++)
  s.run = () => { throw new Error("no") }
  s.scanLocal(() => answers++)
  assert.equal(answers, 3)
  s.run = run
  s.rebuildBooks = () => { throw new Error("a bug elsewhere") }
  s.scanLocal(() => answers++)
  assert.throws(() => s.calls[1].done(0, "", ""))
  assert.equal(answers, 4)
  s.scanLocal()
  assert.equal(s.calls.length, 3)
})

test("a finished download is looked for by a scan that started after it", () => {
  const s = service({ books: [{ asin: ASIN }] })
  s.scanLocal()                                   // already going when the download ends
  s.download(ASIN)
  s.calls[1].done(0, "", "")
  s.calls[0].done(0, "", "")                      // too early to have seen the file
  assert.equal(s.downloads[ASIN].state, "downloading", "not judged by the old scan")
  s.calls[2].done(0, found(ASIN), "")
  assert.equal(s.downloads[ASIN].state, "done")
  assert.equal(s.calls.length, 3, "no second download")
})

test("the download's progress is measured by one command at a time", () => {
  const s = service({ books: [{ asin: ASIN, runtimeSec: 100 }] })
  s.sizeFlight.tick()
  assert.equal(s.calls.length, 0, "nothing is downloading")
  s.activeDownload = ASIN
  for (let i = 0; i < 10; i++) s.sizeFlight.tick()
  assert.equal(s.calls.length, 1)
  assert.ok(!s.calls[0].argv.join(" ").includes(ASIN))
  s.calls[0].done(0, "800000\n", "")
  assert.equal(s.downloads[ASIN].fraction, 0.5)
  s.sizeFlight.tick()
  s.calls[1].done(124, "", "")
  s.sizeFlight.tick()
  assert.equal(s.calls.length, 3)
})

// SetupController.qml, the same way.
function controller(over) {
  const calls = []
  const c = Object.assign({
    Setup, Flight, calls,
    svc: { pinnedTag: Setup.PINNED_TAG, setupLog: "", hasUwsm: false, refreshLibrary() {}, scanLocal() {}, run: (argv, done, o) => { calls.push({ argv, done }); return {} } },
    setup: {}, setupBusyId: "", loginUrl: "", loginWaiting: false, loginSeen: false, loginProc: null, lastProbe: null,
    loginPoll: { seenTicks: 0 }, get ready() { return this.setup.ready === true }
  }, over)
  return loadQml("SetupController.qml", c, ["emptyProbe", "rerenderSetup", "probeFlight", "recheck", "probeSetup", "busyWith", "doneBusy",
    "accountFlight", "pollAccount"])
}

// Answers the open commands of one check from the fixtures, so that it ends in the "ready" state.
function answerProbe(c, from) {
  const { readFileSync } = require("fs"), fx = (n) => readFileSync(require("path").join(__dirname, "..", "fixtures", n), "utf8")
  c.calls[from].done(0, "audible\nmpv\nsecret-tool\n", "")
  const [version, account, library] = c.calls.slice(from + 1)
  version.done(0, fx("version.txt"), "")
  library.done(0, fx("library-list.json"), "")
  account.done(0, fx("account-list.json"), "")
}

test("setup checks do not pile up: 100 requests during one that hangs start one more", () => {
  const c = controller()
  let answers = 0
  c.recheck(() => answers++)
  for (let i = 0; i < 100; i++) { c.recheck(() => answers++); c.probeFlight.tick() }
  assert.equal(c.calls.length, 1)
  answerProbe(c, 0)
  assert.equal(answers, 1)
  assert.equal(c.calls.length, 5, "four commands for the first check, and the second has started")
  answerProbe(c, 4)
  assert.equal(answers, 101)
  assert.equal(c.calls.length, 8)
  assert.equal(c.setup.state, "ready")
})

test("a setup check answers once on every path, so setup cannot stick", () => {
  let answers = 0
  const each = (prepare, act) => {
    const c = controller()
    if (prepare) prepare(c)
    answers = 0
    c.recheck(() => answers++)
    act(c)
    assert.equal(answers, 1)
    const n = c.calls.length
    c.svc.run = (argv, done) => { c.calls.push({ argv, done }); return {} }
    c.probeFlight.tick()
    assert.equal(c.calls.length, n + 1, "and the next check can run")
  }
  each(null, (c) => c.calls[0].done(0, "mpv\n", ""))                                              // no CLI installed
  each(null, (c) => { c.calls[0].done(0, "audible\n", ""); c.calls.slice(1).forEach((x) => x.done(124, "", "")) })   // all time out
  each((c) => { c.svc.run = (argv, done) => { done(1, "", ""); return null } }, () => {})          // no process could be created
  each(null, (c) => {                                                                            // reading one answer throws
    c.calls[0].done(0, "audible\n", "")
    c.Setup = Object.assign({}, Setup, { parseAccountList() { throw new Error("a bug") } })
    c.calls[1].done(0, "", "")
    assert.throws(() => c.calls[2].done(0, "", ""))
    c.Setup = Setup
    c.calls[3].done(0, "", "")
  })
})

test("the sign-in poll skips its tick while the last one is running", () => {
  const signals = []
  const c = controller({ loginWaiting: true, loginProc: { signal: (n) => signals.push(n) } })
  const accounts = require("fs").readFileSync(require("path").join(__dirname, "..", "fixtures", "account-list.json"), "utf8")
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < 10; i++) c.accountFlight.tick()
    assert.equal(c.calls.length, round + 1)
    c.calls[round].done(0, accounts, "")
  }
  assert.equal(c.loginSeen, true)
  assert.deepEqual(signals, [15], "a sign-in command that lingers is still stopped")
})

test("a sign-in that could not be started leaves nothing waiting or polling", () => {
  for (const starts of [true, false]) {
    let polls = 0
    const timer = { seenTicks: 0, restart: () => polls++ }
    const c = controller({ loginPoll: timer, urlWatch: timer, marketplaceGuess: () => "us", finishLogin() {} })
    c.svc.run = (argv, done) => { if (starts) return {}; if (done) done(1, "", ""); return null }
    loadQml("SetupController.qml", c, ["startLogin"]).startLogin()
    assert.deepEqual([c.loginWaiting, polls], starts ? [true, 2] : [false, 0])
  }
})

test("signing out twice starts one sign-out", () => {
  const c = controller({ accountName: () => "me", argvFor: (a) => a })
  c.svc.hasBook = false
  loadQml("SetupController.qml", c, ["signOut"])
  c.signOut()
  c.signOut()
  assert.equal(c.calls.length, 1)
})

test("Audible is asked for the yearly total once at a time", () => {
  const calls = []
  const s = { Flight, Stats: loadModel("StatsModel.js"), audibleLine: "",
    service: { ready: true, run: (argv, done) => { calls.push(done); return {} } } }
  loadQml("Stats.qml", s, ["refreshAudible", "statsFlight", "askAudible"])
  s.refreshAudible()
  s.refreshAudible()
  assert.equal(calls.length, 1)
  calls[0](1, "", "")
  assert.match(s.audibleLine, /not available/)
  s.refreshAudible()
  assert.equal(calls.length, 2)
})

test("mpv is not started with its socket in a state folder that is not private", () => {
  for (const [sock, code, starts] of [["/state/mpv.sock", 1, 0], ["/state/mpv.sock", 0, 1], ["/run/user/1000/a.sock", 1, 1]]) {
    let started = 0
    const s = service({ mpvSock: sock, stateDir: "/state", hasUwsm: false, Proc: loadModel("ProcessModel.js"),
      Quickshell: { execDetached: () => started++ }, ensureStateDir: (done) => done(code) })
    loadQml("Service.qml", s, ["launchMpv"]).launchMpv()
    assert.equal(started, starts, sock + " " + code)
  }
})

test("after a sign-out the old library does not come back", () => {
  const s = service({ rawBooks: [{ asin: ASIN }], books: [{ asin: ASIN }], libraryError: "", catalogCtl: null })
  loadQml("Service.qml", s, ["clearAccountData"]).clearAccountData()
  assert.deepEqual([s.rawBooks, s.books], [[], []])
})

// ---------------------------------------------------------------- batches, one call after another

// Answers the calls one by one with reply(call); fails when a second one is open at the same time.
function answerAll(calls, reply) {
  for (let i = 0; i < calls.length; i++) {
    assert.equal(calls.length, i + 1, "one call at a time")
    calls[i].done(...reply(calls[i]))
  }
}

function catalog(count) {
  const calls = []
  const c = {
    W: loadModel("WishlistModel.js"), Flight, calls, wishCovers: {}, coverBatches: [],
    wishEntries: Array.from({ length: count }, (_, i) => ({ asin: asinOf(i) })),
    svc: { run: (req, done) => { calls.push({ req, done }); return {} } }
  }
  return loadQml("Catalog.qml", c, ["fetchWishCovers", "coverFlight", "fetchCoverBatch"])
}

const COVER = "https://m.media-amazon.com/images/I/a.jpg"
const coverReply = (asins) => JSON.stringify({ error: null, result: { products: asins.map((asin) => ({ asin, product_images: { 500: COVER } })) } })

test("wishlist covers: every batch is asked for, one after another, also when one fails", () => {
  const c = catalog(1000)
  c.fetchWishCovers()
  let n = 0
  answerAll(c.calls, (call) => n++ === 3 ? [1, "", "no network"] : [0, coverReply(call.req.query.asins.split(",")), ""])
  assert.equal(c.calls.length, 20)
  assert.equal(Object.keys(c.wishCovers).length, 950)
  c.fetchWishCovers()                                  // the next refresh asks only for what is missing
  assert.equal(c.calls.length, 21)
  assert.equal(c.calls[20].req.query.asins.split(",").length, 50)
})

test("wishlist covers: only books that were asked for are kept from a reply", () => {
  const c = catalog(1)
  c.fetchWishCovers()
  c.calls[0].done(0, coverReply([asinOf(0), asinOf(1), asinOf(2)]), "")
  assert.deepEqual(Object.keys(c.wishCovers), [asinOf(0)])
})

function sync() {
  const calls = []
  const s = {
    SyncModel: loadModel("SyncModel.js"), Flight, calls, phone: {}, pullWaiting: [], pullNextMs: 0, pullFailures: 0, status: "", recompute() {},
    service: { run: (req, done) => { calls.push({ req, done }); return {} } }
  }
  return loadQml("Sync.qml", s, ["pullAsins", "pullFlight", "runPull"])
}
const many = (n) => Array.from({ length: n }, (_, i) => asinOf(i))
const positions = JSON.stringify({ error: null, result: { asin_last_position_heard_annots: [] } })

test("phone positions: a full library is asked about in batches, one after another", () => {
  const s = sync()
  s.pullAsins(many(1001))
  s.pullAsins(many(1001))                              // the library list changed meanwhile
  answerAll(s.calls, () => [0, positions, ""])
  assert.equal(s.calls.length, 41)
  assert.equal(Object.keys(s.phone).length, 1001)
})

test("phone positions: the book that is about to play goes before the rest of the library", () => {
  const s = sync()
  s.pullAsins(many(100))
  s.pullAsins([ASIN])
  s.calls[0].done(0, positions, "")
  assert.equal(s.calls[1].req.query.asins.split(",")[0], ASIN)
})

test("phone positions: after a failure nothing more is asked until the wait is over", () => {
  const s = sync()
  s.pullAsins(many(100))
  s.calls[0].done(1, "", "timed out")
  s.pullAsins(many(100))
  assert.equal(s.calls.length, 1)
  assert.equal(s.pullFailures, 1)
  s.pullNextMs = 0
  s.pullAsins(many(100))
  assert.equal(s.calls.length, 2)
})
