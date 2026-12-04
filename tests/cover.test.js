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

test("a book's own cover path needs a plain ASIN", () => {
  assert.equal(C.localCoverUrl("/b", "B0ABCDEFGH"), "file:///b/B0ABCDEFGH/B0ABCDEFGH.cover_500.jpg")
  for (const bad of ["", "../../x", "a/b", "B0ABC DEFG", "B0ABC\n", "..", "x", undefined, null, 5, "A".repeat(25)]) {
    assert.equal(C.localCoverUrl("/b", bad), "", String(bad))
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
function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cover-test-"))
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
