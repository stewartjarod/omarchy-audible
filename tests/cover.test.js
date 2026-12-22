"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { spawnSync } = require("node:child_process")

const C = (() => {
  const src = fs.readFileSync(path.join(__dirname, "..", "CoverModel.js"), "utf8")
    .replace(/^\.pragma library\s*$/m, "")
  const mod = { exports: {} }
  new Function("module", src)(mod)
  return mod.exports
})()

const URL = "https://m.media-amazon.com/images/I/51abcDEF+x._SL500_.jpg"

test("only https URLs on the cover host are fetched", () => {
  assert.equal(C.isRemote(URL), true)
  assert.equal(C.isRemote("http://m.media-amazon.com/images/a.jpg"), false)
  assert.equal(C.isRemote("file:///etc/passwd"), false)
  assert.equal(C.isRemote("https://m.media-amazon.com/images/a\".jpg"), false, "a quote would break out of the curl config string")
  assert.equal(C.isRemote("https://m.media-amazon.com/images/a\\b.jpg"), false)
  assert.equal(C.isRemote("https://m.media-amazon.com/images/a b.jpg"), false)
  assert.equal(C.isRemote("https://m.media-amazon.com/images/a\nurl = \"https://evil\""), false)
  assert.equal(C.isRemote("https://m.media-amazon.com/images/" + "a".repeat(3000)), false)
  assert.equal(C.isRemote(undefined), false)
})

test("metadata cannot pick another origin", () => {
  for (const bad of [
    "https://evil.example/images/a.jpg",
    "https://m.media-amazon.com" + String.fromCharCode(64) + "evil.example/images/a.jpg",   // userinfo trick
    "https://m.media-amazon.com:8443/images/a.jpg",
    "https://m.media-amazon.com.evil.example/images/a.jpg",
    "https://evil.example/m.media-amazon.com/images/a.jpg",
    "https://127.0.0.1/images/a.jpg",
    "https://[::1]/images/a.jpg",
    "https://localhost/images/a.jpg",
    "https://169.254.169.254/latest/meta-data",
    "https://M.MEDIA-AMAZON.COM/images/a.jpg",
    "https://m.media-amazon.com/other/a.jpg",
    "https://m.media-amazon.com/images/a.jpg?x=1",
    "https://m.media-amazon.com/images/a.jpg#x",
    "https://m.media-amazon.com/images/../../etc/a.jpg",
    "https://m.media-amazon.com/images/",
    "https://m.media-amazon.com",
    "//m.media-amazon.com/images/a.jpg"
  ]) {
    assert.equal(C.isRemote(bad), false, bad)
    assert.equal(C.fetchInput(bad), "", bad)
  }
})

test("a book's own cover needs a plain ASIN", () => {
  const job = C.localJob("B0ABCDEFGH")
  assert.equal(job.input, job.name + "\nB0ABCDEFGH\n")
  assert.ok(C.isCacheName(job.name))
  for (const bad of ["", "../../x", "a/b", "B0ABC DEFG", "B0ABC\n", "..", "x", undefined, null, 5, "A".repeat(25)]) {
    assert.equal(C.localJob(bad), null, String(bad))
  }
})

test("cache names are 16 hex digits and stable", () => {
  const n = C.cacheName(URL)
  assert.match(n, /^[0-9a-f]{16}$/)
  assert.equal(C.cacheName(URL), n)
  assert.notEqual(C.cacheName(URL + "x"), n)
  assert.equal(C.cachePath("/c", URL), "/c/" + n + ".img")
})

test("the URL and the cache name travel on stdin, never in argv", () => {
  const argv = C.fetchArgs("/cache/jarod-audible/covers")
  assert.ok(!argv.join(" ").includes("/images/"), "no book-specific URL on argv (the fixed host is not a secret)")
  assert.ok(!argv.join(" ").includes(C.cacheName(URL)))
  assert.equal(C.fetchInput(URL), C.cacheName(URL) + "\nm.media-amazon.com\nurl = \"" + URL + "\"\n")
  assert.equal(C.fetchInput("http://insecure/a.jpg"), "")
})

test("parseList keeps only cache names", () => {
  const names = C.parseList("0123456789abcdef.img\n../evil.img\nZZZZ.img\n\nfedcba9876543210.img\n")
  assert.deepEqual(Object.keys(names).sort(), ["0123456789abcdef", "fedcba9876543210"])
})

// ---- the fetch script itself, against a stand-in curl --------------------------------------
// The stub reads the -K config from stdin like curl, checks it got the URL there, and prints
// $STUB_BODY's file (or fails with $STUB_RC).
const roots = []
test.after(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })))

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cover-test-"))
  roots.push(root)
  const bin = path.join(root, "bin")
  fs.mkdirSync(bin)
  // The stand-in curl records its arguments and config; the stand-in getent answers from $STUB_ADDRS,
  // so no test touches the network or the resolver.
  fs.writeFileSync(path.join(bin, "curl"),
    "#!/bin/sh\ncfg=$(cat)\n[ -n \"$STUB_LOG\" ] && { echo \"ARGS $*\"; echo \"$cfg\"; } >>\"$STUB_LOG\"\n" +
    "case $cfg in *'url = \"https://'*) ;; *) exit 9;; esac\n" +
    "[ -n \"$STUB_RC\" ] && exit \"$STUB_RC\"\ncat \"$STUB_BODY\"\n", { mode: 0o755 })
  fs.writeFileSync(path.join(bin, "getent"),
    "#!/bin/sh\n[ -n \"$STUB_ADDRS\" ] || exit 2\nfor a in $STUB_ADDRS; do echo \"$a STREAM m.media-amazon.com\"; done\n", { mode: 0o755 })
  return { root, bin, dir: path.join(root, "covers") }
}

function fetch(sb, body, extraEnv) {
  const bodyFile = path.join(sb.root, "body")
  fs.writeFileSync(bodyFile, body)
  const argv = C.fetchArgs(sb.dir)
  return spawnSync(argv[0], argv.slice(1), {
    timeout: 10000,
    input: C.fetchInput(URL),
    env: Object.assign({ PATH: sb.bin + ":/usr/bin:/bin", STUB_BODY: bodyFile, STUB_ADDRS: "52.84.1.1 2600:9000:1::1" }, extraEnv || {})
  })
}

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1000, 1)])
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(1000, 1)])

function leftovers(sb) {
  return fs.readdirSync(sb.dir).filter((f) => f.startsWith(".part."))
}

test("a JPEG lands in a private cache under its hash name", () => {
  const sb = sandbox()
  const r = fetch(sb, JPEG)
  assert.equal(r.status, 0, String(r.stderr))
  const dest = C.cachePath(sb.dir, URL)
  assert.deepEqual(fs.readFileSync(dest), JPEG)
  assert.equal(fs.statSync(sb.dir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(dest).mode & 0o777, 0o600)
  assert.deepEqual(leftovers(sb), [])
})

test("a PNG is accepted too", () => {
  const sb = sandbox()
  assert.equal(fetch(sb, PNG).status, 0)
})

test("a reply over the ceiling is dropped", () => {
  const sb = sandbox()
  const big = Buffer.concat([JPEG, Buffer.alloc(C.MAX_BYTES, 1)])
  assert.notEqual(fetch(sb, big).status, 0)
  assert.equal(fs.existsSync(C.cachePath(sb.dir, URL)), false)
  assert.deepEqual(leftovers(sb), [])
})

test("something that is not an image is dropped", () => {
  const sb = sandbox()
  assert.notEqual(fetch(sb, Buffer.from("<html>not a cover</html>")).status, 0)
  assert.equal(fs.existsSync(C.cachePath(sb.dir, URL)), false)
  assert.deepEqual(leftovers(sb), [])
})

test("a failed download leaves nothing behind", () => {
  const sb = sandbox()
  assert.notEqual(fetch(sb, JPEG, { STUB_RC: "22" }).status, 0)
  assert.equal(fs.existsSync(C.cachePath(sb.dir, URL)), false)
  assert.deepEqual(leftovers(sb), [])
})

test("a cached cover is not fetched again", () => {
  const sb = sandbox()
  assert.equal(fetch(sb, JPEG).status, 0)
  assert.equal(fetch(sb, JPEG, { STUB_RC: "22" }).status, 0, "cache hit must not run curl")
})

test("a symlinked cache directory is refused", () => {
  const sb = sandbox()
  const elsewhere = path.join(sb.root, "elsewhere")
  fs.mkdirSync(elsewhere)
  fs.symlinkSync(elsewhere, sb.dir)
  assert.notEqual(fetch(sb, JPEG).status, 0)
  assert.deepEqual(fs.readdirSync(elsewhere), [])
})

test("a bad cache name on stdin is refused", () => {
  const sb = sandbox()
  const argv = C.fetchArgs(sb.dir)
  const r = spawnSync(argv[0], argv.slice(1), { input: "../../x\nm.media-amazon.com\nurl = \"" + URL + "\"\n", env: { PATH: sb.bin + ":/usr/bin:/bin", STUB_ADDRS: "52.84.1.1" } })
  assert.notEqual(r.status, 0)
})

test("a host other than the cover host on stdin is refused before anything resolves or runs", () => {
  const sb = sandbox()
  const argv = C.fetchArgs(sb.dir)
  const log = path.join(sb.root, "log")
  for (const host of ["evil.example", "m.media-amazon.com.evil.example", "127.0.0.1", ""]) {
    const r = spawnSync(argv[0], argv.slice(1), {
      input: C.cacheName(URL) + "\n" + host + "\nurl = \"" + URL + "\"\n",
      env: { PATH: sb.bin + ":/usr/bin:/bin", STUB_ADDRS: "52.84.1.1", STUB_LOG: log, STUB_BODY: "/dev/null" }
    })
    assert.notEqual(r.status, 0, host)
  }
  assert.equal(fs.existsSync(log), false, "curl must not run")
})

test("a host that resolves to anything but a public address is refused", () => {
  const bad = [
    "127.0.0.1", "127.1.2.3", "10.0.0.5", "172.16.0.1", "172.31.255.1", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "100.127.1.1", "0.0.0.0", "192.0.2.1", "198.18.0.1", "198.51.100.7", "203.0.113.9",
    "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "2001:db8::1", "2002:7f00:1::1",
    "2001:0:4136:e378::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:52.84.1.1", "64:ff9b::7f00:1", "garbage", "1.2.3"
  ]
  for (const addr of bad) {
    const sb = sandbox()
    const log = path.join(sb.root, "log")
    const r = fetch(sb, JPEG, { STUB_ADDRS: addr, STUB_LOG: log })
    assert.notEqual(r.status, 0, addr)
    assert.equal(fs.existsSync(log), false, addr + ": curl must not run")
    assert.equal(fs.existsSync(C.cachePath(sb.dir, URL)), false, addr)
  }
})

// Both sides of every edge of the IANA special-purpose registries: [refused, accepted].
const EDGES = {
  "0.0.0.0/8": ["0.255.255.255", "1.0.0.1"],
  "10.0.0.0/8": ["10.255.255.255", "9.255.255.255 11.0.0.1"],
  "100.64.0.0/10": ["100.64.0.0 100.99.1.1 100.127.255.255", "100.63.255.255 100.128.0.1"],
  "127.0.0.0/8": ["127.255.255.255", "126.255.255.255 128.0.0.1"],
  "169.254.0.0/16": ["169.254.0.1", "169.253.255.255 169.255.0.1"],
  "172.16.0.0/12": ["172.16.0.0 172.20.1.1 172.31.255.255", "172.15.255.255 172.32.0.1"],
  "192.0.0.0/24": ["192.0.0.9", "192.0.1.1"],
  "192.0.2.0/24": ["192.0.2.255", "192.0.3.1"],
  "192.31.196.0/24": ["192.31.196.1", "192.31.195.255 192.31.197.1"],
  "192.52.193.0/24": ["192.52.193.1", "192.52.192.255 192.52.194.1"],
  "192.88.99.0/24": ["192.88.99.1", "192.88.98.255 192.88.100.1"],
  "192.168.0.0/16": ["192.168.255.255", "192.167.255.255 192.169.0.1"],
  "192.175.48.0/24": ["192.175.48.1", "192.175.47.255 192.175.49.1"],
  "198.18.0.0/15": ["198.18.0.1 198.19.255.255", "198.17.255.255 198.20.0.1"],
  "198.51.100.0/24": ["198.51.100.1", "198.51.99.255 198.51.101.1"],
  "203.0.113.0/24": ["203.0.113.1", "203.0.112.255 203.0.114.1"],
  "224.0.0.0/3": ["224.0.0.0 255.255.255.255", "223.255.255.255"],
  "outside 2000::/3": ["1fff:ffff::1 4000::1 5f00::1 2::1 20::1 200::1 300::1 3::1 100::1 64:ff9b:1::1", "2000::1 3ffe::1"],
  "2001::/23": ["2001::1 2001:0:4136:e378::1 2001:1::1 2001:2::1 2001:3::1 2001:4:112::1 2001:10::1 2001:20::1 2001:30::1 2001:1ff::1 2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff", "2001:200::1 2001:4860:4860::8888"],
  "2001:db8::/32": ["2001:db8::1 2001:0db8::1 2001:db8:ffff:1:1:1:1:1", "2001:db7:ffff::1 2001:db9::1"],
  "2002::/16": ["2002::1 2002:ffff::1", "2003::1"],
  "2620:4f:8000::/48": ["2620:4f:8000::1 2620:4f:8000:1:2:3:4:5", "2620:4f:7fff::1 2620:4f:8001::1 2620:4f::1 2620:4e:8000::1"],
  "3fff::/20": ["3fff::1 3fff:fff::1 3fff:0:1::1", "3fff:1000::1"]
}

for (const [block, [refused, accepted]] of Object.entries(EDGES)) {
  test("address filter: " + block, () => {
    for (const addr of refused.split(" ")) assert.notEqual(fetch(sandbox(), JPEG, { STUB_ADDRS: addr }).status, 0, addr + " must be refused")
    for (const addr of accepted.split(" ")) assert.equal(fetch(sandbox(), JPEG, { STUB_ADDRS: addr }).status, 0, addr + " is public")
  })
}

test("address filter: anything malformed is refused", () => {
  for (const addr of [
    "1.2.3.4x", "1.2.3.4.5", "1.2.3", "1.2.3.", ".1.2.3", "1..2.3", "1.2.3.256", "1.2.3.0004", "01.2.3.4", "0x1.2.3.4",
    "2600:9000::1%eth0", "2600:9000::1x", "2600:9000::g", "2600:9000:::1", "2600::1::2", "2600:9000:1:2:3:4:5", "2600:9000:1:2:3:4:5:6:7",
    "2600:9000:1:2:3:4:5:6::", "2600:9000:1:2:3:4:5:", "26000::1", "2600:90000::1", "2600:9000::52.84.1.1", "2600"
  ]) assert.notEqual(fetch(sandbox(), JPEG, { STUB_ADDRS: addr }).status, 0, addr)
  for (const addr of ["2600:9000:21ff:1c00:1:2:3:4", "2600:9000::", "2600::1:2:3:4:5:6"]) {
    assert.equal(fetch(sandbox(), JPEG, { STUB_ADDRS: addr }).status, 0, addr)
  }
})

test("one private address among public ones refuses the lot", () => {
  const sb = sandbox()
  assert.notEqual(fetch(sb, JPEG, { STUB_ADDRS: "52.84.1.1 10.0.0.1" }).status, 0)
  assert.notEqual(fetch(sandbox(), JPEG, { STUB_ADDRS: "52.84.1.1 ::1" }).status, 0)
})

test("a host that does not resolve is refused", () => {
  assert.notEqual(fetch(sandbox(), JPEG, { STUB_ADDRS: "" }).status, 0)
})

test("curl is pinned to the address that was checked, with no redirects, proxies or curlrc", () => {
  const sb = sandbox()
  const log = path.join(sb.root, "log")
  const r = fetch(sb, JPEG, { STUB_ADDRS: "52.84.1.1 2600:9000:1::1", STUB_LOG: log })
  assert.equal(r.status, 0, String(r.stderr))
  const seen = fs.readFileSync(log, "utf8")
  assert.match(seen, /^resolve = "m\.media-amazon\.com:443:(2600:9000:1::1|52\.84\.1\.1)"$/m)
  assert.match(seen, /^url = "https:\/\/m\.media-amazon\.com\/images\//m)
  const args = seen.split("\n")[0]
  assert.doesNotMatch(args, /(^| )-[a-zA-Z]*L|--location|--max-redirs|--proto-redir/, "no redirect is followed")
  assert.match(args, /--noproxy \*/)
  assert.match(args, / -q /, "~/.curlrc is ignored")
  assert.match(args, /--proto =https/)
  assert.ok(!args.includes("52.84.1.1") && !args.includes("media-amazon"), "address and URL stay off argv")
})

// ---- cache entries ----------------------------------------------------------------------------

const OVERSIZED = Buffer.concat([JPEG, Buffer.alloc(C.MAX_BYTES, 1)])

function exec(sb, argv, input, env) {
  return spawnSync(argv[0], argv.slice(1), {
    timeout: 10000, input: input || "", encoding: "utf8",
    env: Object.assign({ PATH: sb.bin + ":/usr/bin:/bin" }, env || {})
  })
}

// What can be wrong with a cache entry: put(path) creates it.
const BAD_ENTRIES = {
  "an empty file": (p) => fs.writeFileSync(p, ""),
  "not an image": (p) => fs.writeFileSync(p, "<html>"),
  "an oversized file": (p) => fs.writeFileSync(p, OVERSIZED),
  "a symlink to a good image": (p) => { fs.writeFileSync(p + ".target", JPEG); fs.symlinkSync(p + ".target", p) },
  "a FIFO": (p) => assert.equal(spawnSync("mkfifo", [p]).status, 0),
  "an empty directory": (p) => fs.mkdirSync(p)
}

for (const [what, put] of Object.entries(BAD_ENTRIES)) {
  test("a cache hit on " + what + " is removed and fetched again", () => {
    const sb = sandbox()
    fs.mkdirSync(sb.dir, { mode: 0o700 })
    const dest = C.cachePath(sb.dir, URL)
    put(dest)
    assert.equal(fetch(sb, PNG).status, 0)
    assert.ok(fs.lstatSync(dest).isFile())
    assert.deepEqual(fs.readFileSync(dest), PNG)
  })

  test("a sweep drops " + what, () => {
    const sb = sandbox()
    fs.mkdirSync(sb.dir, { mode: 0o700 })
    put(path.join(sb.dir, "00000000000000aa.img"))
    fs.writeFileSync(path.join(sb.dir, "00000000000000bb.img"), JPEG)
    const r = exec(sb, C.sweepArgs(sb.dir))
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, "00000000000000bb.img\n")
    assert.equal(fs.readdirSync(sb.dir).includes("00000000000000aa.img"), false)
  })
}

// ---- the sweep --------------------------------------------------------------------------------

const imgName = (i) => i.toString(16).padStart(16, "0") + ".img"

// count entries of `size` bytes, entry i last written i seconds after the first.
function fill(sb, count, size) {
  fs.mkdirSync(sb.dir, { mode: 0o700 })
  for (let i = 0; i < count; i++) {
    const p = path.join(sb.dir, imgName(i))
    fs.writeFileSync(p, Buffer.from([0xff, 0xd8, 0xff, 0x0a]))
    fs.truncateSync(p, size)   // sparse
    fs.utimesSync(p, 1e9 + i, 1e9 + i)
  }
}

function sweep(sb) {
  const r = exec(sb, C.sweepArgs(sb.dir))
  assert.equal(r.status, 0, r.stderr)
  const names = r.stdout.split("\n").filter(Boolean).sort()
  assert.deepEqual(fs.readdirSync(sb.dir).sort(), names, "what is printed is what is left")
  return names
}

test("a sweep keeps at most CACHE_MAX_FILES entries, deleting the oldest", () => {
  const sb = sandbox()
  fill(sb, C.CACHE_MAX_FILES + 3, 100)
  const left = sweep(sb)
  assert.equal(left.length, C.CACHE_MAX_FILES)
  assert.equal(left[0], imgName(3))
})

test("a sweep keeps at most CACHE_MAX_BYTES, deleting the oldest", () => {
  const sb = sandbox()
  const fit = C.CACHE_MAX_BYTES / C.MAX_BYTES
  fill(sb, fit + 2, C.MAX_BYTES)
  const left = sweep(sb)
  assert.equal(left.length, fit)
  assert.equal(left[0], imgName(2))
})

test("a sweep under both limits deletes nothing", () => {
  const sb = sandbox()
  fill(sb, 5, 100)
  assert.equal(sweep(sb).length, 5)
})

test("a sweep deletes unfinished downloads and leaves files that are not the plugin's alone", () => {
  const sb = sandbox()
  fill(sb, 1, 100)
  const foreign = ["notes.txt", "cover.img", "00000000000000AA.img", "000000000000000001.img", ".part.keep-me", "x.part.abcdef"]
  for (const f of foreign) fs.writeFileSync(path.join(sb.dir, f), "mine")
  fs.mkdirSync(path.join(sb.dir, "sub"))
  fs.writeFileSync(path.join(sb.dir, "sub", imgName(7)), "mine")
  fs.writeFileSync(path.join(sb.dir, ".part.aB3xYz"), JPEG)
  assert.equal(exec(sb, C.sweepArgs(sb.dir)).stdout, imgName(0) + "\n")
  assert.deepEqual(fs.readdirSync(sb.dir).sort(), foreign.concat(["sub", imgName(0)]).sort())
  assert.deepEqual(fs.readdirSync(path.join(sb.dir, "sub")), [imgName(7)])
})

test("a sweep refuses a symlinked cache directory and touches nothing behind it", () => {
  const sb = sandbox()
  const elsewhere = path.join(sb.root, "elsewhere")
  fs.mkdirSync(elsewhere)
  fs.writeFileSync(path.join(elsewhere, imgName(1)), "not an image")
  fs.symlinkSync(elsewhere, sb.dir)
  const r = exec(sb, C.sweepArgs(sb.dir))
  assert.notEqual(r.status, 0)
  assert.equal(r.stdout, "")
  assert.deepEqual(fs.readdirSync(elsewhere), [imgName(1)])
})

test("a cache directory that does not exist yet is an empty cache", () => {
  const r = exec(sandbox(), C.sweepArgs("/nonexistent/covers"))
  assert.equal(r.status, 0)
  assert.equal(r.stdout, "")
})

// ---- importing a downloaded book's own cover ----------------------------------------------------

const ASIN = "B0ABCDEFGH"

function library() {
  const sb = sandbox()
  sb.books = path.join(sb.root, "books")
  sb.book = path.join(sb.books, ASIN)
  sb.cover = path.join(sb.book, ASIN + ".cover_500.jpg")
  fs.mkdirSync(sb.book, { recursive: true })
  return sb
}

function importCover(sb, input) {
  return exec(sb, C.importArgs(sb.dir, sb.books), input === undefined ? C.localJob(ASIN).input : input)
}

const importedPath = (sb) => path.join(sb.dir, C.localJob(ASIN).name + ".img")

function assertRefused(sb, r) {
  assert.notEqual(r.status, 0)
  assert.equal(r.error, undefined, "it must not hang")
  assert.deepEqual(fs.existsSync(sb.dir) ? fs.readdirSync(sb.dir) : [], [])
}

test("a book's own cover is copied into the cache", () => {
  const sb = library()
  fs.writeFileSync(sb.cover, JPEG)
  const r = importCover(sb)
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(fs.readFileSync(importedPath(sb)), JPEG)
  assert.equal(fs.statSync(importedPath(sb)).mode & 0o777, 0o600)
  assert.deepEqual(leftovers(sb), [])
})

test("the books folder itself may be a symlink", () => {
  const sb = library()
  fs.writeFileSync(sb.cover, JPEG)
  fs.renameSync(sb.books, path.join(sb.root, "other-disk"))
  fs.symlinkSync(path.join(sb.root, "other-disk"), sb.books)
  assert.equal(importCover(sb).status, 0)
  assert.deepEqual(fs.readFileSync(importedPath(sb)), JPEG)
})

test("import: a symlinked cover file is refused", () => {
  const sb = library()
  fs.writeFileSync(path.join(sb.root, "private.jpg"), JPEG)
  fs.symlinkSync(path.join(sb.root, "private.jpg"), sb.cover)
  assertRefused(sb, importCover(sb))
})

test("import: a symlinked book folder is refused", () => {
  const sb = library()
  const elsewhere = path.join(sb.root, "elsewhere")
  fs.writeFileSync(sb.cover, JPEG)
  fs.renameSync(sb.book, elsewhere)
  fs.symlinkSync(elsewhere, sb.book)
  assertRefused(sb, importCover(sb))
})

test("import: a FIFO is refused without waiting for a writer", () => {
  const sb = library()
  assert.equal(spawnSync("mkfifo", [sb.cover]).status, 0)
  assertRefused(sb, importCover(sb))
})

test("import: a directory is refused", () => {
  const sb = library()
  fs.mkdirSync(sb.cover)
  assertRefused(sb, importCover(sb))
})

test("import: an oversized cover is refused", () => {
  const sb = library()
  fs.writeFileSync(sb.cover, OVERSIZED)
  assertRefused(sb, importCover(sb))
})

test("import: a file that is not an image is refused", () => {
  const sb = library()
  fs.writeFileSync(sb.cover, "<html>")
  assertRefused(sb, importCover(sb))
})

test("import: a missing cover, book or books folder fails", () => {
  const sb = library()
  assertRefused(sb, importCover(sb))
  fs.rmdirSync(sb.book)
  assertRefused(sb, importCover(sb))
  fs.rmdirSync(sb.books)
  assertRefused(sb, importCover(sb))
})

test("import: anything but a plain ASIN on stdin is refused, even where it names a real file", () => {
  const sb = library()
  const put = (asin) => {
    fs.mkdirSync(path.join(sb.books, asin), { recursive: true })
    fs.writeFileSync(sb.books + "/" + asin + "/" + asin + ".cover_500.jpg", JPEG)
  }
  fs.mkdirSync(path.join(sb.root, "outside"))
  const long = "A".repeat(25)
  for (const asin of ["../outside", "..", "abc", long, "B0ABC-DEFG", "B0ABC DEFG"]) put(asin)
  for (const asin of ["../outside", "..", ".", "", "*", "abc", long, "B0ABC-DEFG", "B0ABC DEFG"]) {
    assertRefused(sb, importCover(sb, C.localJob(ASIN).name + "\n" + asin + "\n"))
  }
})

test("import: neither the ASIN nor the cache name is in the arguments", () => {
  const args = C.importArgs("/c", "/books").join(" ")
  assert.ok(!args.includes(ASIN) && !args.includes(C.localJob(ASIN).name))
})

// The commands the script starts are public too (/proc/<pid>/cmdline), so each is logged by a shim.
test("import: no command it starts is given the ASIN", () => {
  const sb = library()
  const log = path.join(sb.root, "argv")
  fs.writeFileSync(sb.cover, JPEG)
  for (const tool of ["readlink", "head", "wc", "od", "tr", "mktemp", "mv", "rm", "mkdir", "chmod"]) {
    fs.writeFileSync(path.join(sb.bin, tool), `#!/bin/sh\necho "${tool} $*" >>"${log}"\nexec /usr/bin/${tool} "$@"\n`, { mode: 0o755 })
  }
  assert.equal(importCover(sb).status, 0)
  const seen = fs.readFileSync(log, "utf8")
  assert.match(seen, /^head /m)
  assert.ok(!seen.includes(ASIN), seen)
})

// ---- the queue ----------------------------------------------------------------------------------

const coverUrl = (i) => "https://m.media-amazon.com/images/I/" + i + ".jpg"

// A queue whose first sweep is done and found `names` in the cache.
function sweptJobs(names) {
  const s = C.newJobs()
  assert.equal(C.next(s).sweep, true)
  C.swept(s, 0, (names || []).map((n) => n + ".img\n").join(""))
  return s
}

const ask = (s, i) => C.coverFor(s, s.ready, "", coverUrl(i))

// Runs the queue until it has nothing to do, with a cache of `room` entries (oldest evicted first).
// Returns the names fetched, in order.
function drain(s, disk, room) {
  const log = []
  for (let guard = 0; guard < 100000; guard++) {
    const todo = C.next(s)
    if (todo.sweep) {
      disk.splice(0, Math.max(0, disk.length - room))
      C.swept(s, 0, disk.map((n) => n + ".img").join("\n"))
    } else if (todo.start.length > 0) {
      for (const job of todo.start) { disk.push(job.name); log.push(job.name); C.finished(s, job, 0) }
    } else return log
  }
  throw new Error("the queue never comes to rest")
}

test("nothing is fetched before the first sweep, or after one that failed", () => {
  const s = C.newJobs()
  assert.equal(ask(s, 1), "")
  assert.deepEqual(C.next(s), { sweep: true, start: [] })
  assert.deepEqual(C.next(s), { sweep: false, start: [] })
  C.swept(s, 1, "")
  assert.deepEqual(C.next(s), { sweep: false, start: [] })
  C.wantSweep(s)
  assert.equal(C.next(s).sweep, true)
  C.swept(s, 0, "")
  assert.equal(C.next(s).start.length, 1)
})

test("a sweep waits for running fetches, and no fetch starts until it is over", () => {
  const s = sweptJobs()
  for (let i = 0; i < 10; i++) ask(s, i)
  const running = C.next(s).start
  assert.equal(running.length, C.MAX_PARALLEL)
  C.wantSweep(s)
  for (const job of running) {
    assert.deepEqual(C.next(s), { sweep: false, start: [] })
    C.finished(s, job, 0)
  }
  assert.deepEqual(C.next(s), { sweep: true, start: [] })
  assert.deepEqual(C.next(s), { sweep: false, start: [] }, "during the sweep")
  C.swept(s, 0, "")
  assert.equal(C.next(s).start.length, C.MAX_PARALLEL)
})

test("a busy queue is swept so often that the overshoot stays small", () => {
  const s = sweptJobs()
  for (let i = 0; i < 100; i++) ask(s, i)
  let since = 0, worst = 0, sweeps = 0
  for (;;) {
    const todo = C.next(s)
    if (todo.sweep) { since = 0; sweeps++; C.swept(s, 0, "") }
    else if (todo.start.length > 0) for (const job of todo.start) { C.finished(s, job, 0); worst = Math.max(worst, ++since) }
    else break
  }
  assert.ok(sweeps >= 6)
  assert.ok(worst < C.SWEEP_EVERY + C.MAX_PARALLEL, "landed between sweeps: " + worst)
})

test("the queue is swept once more when it drains, and then only the survivors show", () => {
  const s = sweptJobs()
  ask(s, 1); ask(s, 2)
  const jobs = C.next(s).start
  jobs.forEach((job) => C.finished(s, job, 0))
  assert.equal(ask(s, 1), jobs[0].name, "shown as soon as it landed")
  assert.equal(C.next(s).sweep, true)
  C.swept(s, 0, jobs[1].name + ".img\n")
  assert.equal(ask(s, 1), "")
  assert.equal(ask(s, 2), jobs[1].name)
})

test("a full queue turns a cover away without recording it, so asking again later works", () => {
  const s = sweptJobs()
  for (let i = 0; i < C.QUEUE_MAX + 50; i++) assert.equal(ask(s, i), "")
  assert.equal(s.waiting.length, C.QUEUE_MAX)
  assert.equal(Object.keys(s.pending).length, C.QUEUE_MAX)
  const late = C.cacheName(coverUrl(C.QUEUE_MAX + 1))
  assert.equal(drain(s, [], 1e6).includes(late), false)
  ask(s, C.QUEUE_MAX + 1)
  assert.deepEqual(drain(s, [], 1e6), [late])
})

test("a session fetches at most SESSION_MAX covers, and what it remembers stays bounded", () => {
  const s = sweptJobs()
  let fetched = 0
  for (let i = 0; i < C.SESSION_MAX + 300; i++) {
    ask(s, i)
    if (i % 100 === 0) fetched += drain(s, [], 1e6).length
  }
  fetched += drain(s, [], 1e6).length
  assert.equal(fetched, C.SESSION_MAX)
  for (const map of [s.pending, s.failed, s.fetched]) assert.ok(Object.keys(map).length <= C.SESSION_MAX)
})

test("a cover evicted after this session fetched it is not fetched again", () => {
  // Five covers on screen, room for three: every sweep evicts some, and the bindings ask for all again.
  const s = sweptJobs(), disk = []
  let fetches = 0
  for (let round = 0; round < 20; round++) {
    for (let i = 0; i < 5; i++) ask(s, i)
    fetches += drain(s, disk, 3).length
  }
  assert.equal(fetches, 5)
})

test("a failed cover is not tried again this session", () => {
  const s = sweptJobs()
  ask(s, 1)
  C.finished(s, C.next(s).start[0], 1)
  ask(s, 1)
  assert.deepEqual(C.next(s).start, [])
})

test("a downloaded book shows its own cover, and the placeholder while that is copied", () => {
  const s = sweptJobs()
  assert.equal(C.coverFor(s, s.ready, ASIN, URL), "")
  assert.equal(C.coverFor(s, s.ready, ASIN, URL), "")
  const jobs = C.next(s).start
  assert.deepEqual(jobs.map((j) => j.local), [true], "the remote cover is not fetched meanwhile")
  C.finished(s, jobs[0], 0)
  assert.equal(C.coverFor(s, s.ready, ASIN, URL), C.localJob(ASIN).name)
})

test("a downloaded book without a usable cover of its own falls back to the remote one", () => {
  const s = sweptJobs()
  C.coverFor(s, s.ready, ASIN, URL)
  const before = s.ready
  C.finished(s, C.next(s).start[0], 1)
  assert.notEqual(s.ready, before, "a new map, or the binding that asked would not run again")
  assert.equal(C.coverFor(s, s.ready, ASIN, URL), "")
  const jobs = C.next(s).start
  assert.deepEqual(jobs, [C.remoteJob(URL)])
  C.finished(s, jobs[0], 0)
  assert.equal(C.coverFor(s, s.ready, ASIN, URL), C.cacheName(URL))
})
