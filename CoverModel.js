.pragma library

// Book covers. Pure: builds names and argv, runs nothing.
//
// No remote URL ever reaches a QML Image. Qt's pixmap loader reads the whole HTTP reply into memory
// before decoding, and sourceSize does not cap that download, so a hostile or broken cover host could
// grow the shared shell's memory without bound (marketplace review, 2026-10-22). Instead a cover is
// fetched once into a private cache with a hard byte ceiling, checked to be a JPEG or PNG, and the
// Image only ever loads the local file.
//
// The cover saved beside a downloaded book takes the same way: it is copied into the cache under the
// same checks, and Image loads the copy. Nothing under the books folder is handed to Image, because
// what is there (a symlink, a FIFO, a huge file) is not the plugin's own.
//
// The URL and the ASIN name the book, and any local user can read a process's arguments, so both go
// in on stdin (`curl -K -` for the URL), never on a command line. The cache file is named by a hash,
// also passed on stdin; the scripts' arguments hold only directories.

var MAX_BYTES = 2 * 1024 * 1024      // real covers are 30-100 KB
var DEADLINE_SEC = 30                // one fetch, one import or one sweep
var CURL_MAX_TIME_SEC = 20
var MAX_PARALLEL = 4
var CACHE_MAX_FILES = 2000
var CACHE_MAX_BYTES = 128 * 1024 * 1024
var SWEEP_EVERY = 16                 // landed covers between two sweeps of a busy queue
var QUEUE_MAX = 500                  // covers waiting
var SESSION_MAX = 5000               // covers fetched or imported per session

// Which covers may be fetched. Book metadata is data from the network, so it never picks the origin:
// a cover is fetched only from Audible's image host (every cover in a real library is on it), over
// https on the default port, with no userinfo, no query and no redirect. A cover URL that names
// anything else (another host or port, a private service, a file:// path) is not fetched and shows
// the placeholder. Only characters that need no quoting inside a curl config string are allowed.
var COVER_HOST = "m.media-amazon.com"
var COVER_URL_RE = /^https:\/\/m\.media-amazon\.com\/images\/[A-Za-z0-9._~\/%+-]+$/

function isRemote(url) {
  return typeof url === "string" && url.length <= 2048 && COVER_URL_RE.test(url) &&
    url.indexOf("..") < 0
}

// A book's own cover file is <books folder>/<ASIN>/<ASIN>.cover_500.jpg. The ASIN comes from book
// metadata and is joined into that path, so only a plain ASIN is accepted (importArgs checks again).
var ASIN_RE = /^[A-Za-z0-9]{4,24}$/

// 64-bit FNV-1a as 16 hex digits (two 32-bit halves with different offsets). A cache key, not a
// security boundary: a collision shows the wrong cover.
function cacheName(url) {
  var s = String(url)
  var h1 = 0x811c9dc5, h2 = 0xcbf29ce4
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x01000193) >>> 0
    h2 = (h2 ^ (h1 >>> 7)) >>> 0
  }
  return ("0000000" + h1.toString(16)).slice(-8) + ("0000000" + h2.toString(16)).slice(-8)
}

function isCacheName(name) {
  return typeof name === "string" && /^[0-9a-f]{16}$/.test(name)
}

function cachePath(dir, url) {
  return String(dir) + "/" + cacheName(url) + ".img"
}

// stdin for fetchArgs: the cache name, the host, then a curl config naming the URL.
function fetchInput(url) {
  if (!isRemote(url)) return ""
  return cacheName(url) + "\n" + COVER_HOST + "\n" + "url = \"" + url + "\"\n"
}

// Shell function: is $1 (as getent prints it) a globally reachable unicast address? It refuses every
// block in IANA's IPv4 and IPv6 special-purpose address registries (checked 2026-12-22), including the
// few the registry marks reachable (AS112, AMT, anycast services: none of them serves covers), plus
// multicast and all IPv6 outside 2000::/3. The shape is checked first and the ranges are compared as
// numbers, so another spelling of a refused address (2001:0db8::1) or trailing text (1.2.3.4x, a zone
// id) does not get through. Subshell bodies keep IFS and the positional parameters local.
var PUBLIC_ADDR_FN =
  "public4() ( " +
    "case $1 in ''|*[!0-9.]*|.*|*.|*..*) exit 1;; esac; " +
    "IFS=.; set -- $1; [ $# -eq 4 ] || exit 1; " +
    "for o do case $o in 0?*|????*) exit 1;; esac; [ \"$o\" -le 255 ] || exit 1; done; " +
    "[ \"$1\" -lt 224 ] || exit 1; " +                                          // multicast, reserved, broadcast
    "case $1.$2.$3 in 0.*|10.*|127.*|169.254.*|192.168.*|198.1[89].*|" +
      "192.0.0|192.0.2|192.31.196|192.52.193|192.88.99|192.175.48|198.51.100|203.0.113) exit 1;; esac; " +
    "[ \"$1\" -eq 172 ] && [ \"$2\" -ge 16 ] && [ \"$2\" -le 31 ] && exit 1; " +
    "[ \"$1\" -eq 100 ] && [ \"$2\" -ge 64 ] && [ \"$2\" -le 127 ] && exit 1; " +
    "exit 0 ); " +
  "public6() ( " +
    "case $1 in ''|*[!0-9a-f:]*|:*|*:::*|*::*::*|*[!:]:) exit 1;; *::*) gap=1;; *) gap=0;; esac; " +
    "IFS=:; set -- $1; n=0; " +
    "for g do case $g in '') ;; ?????*) exit 1;; *) n=$((n + 1));; esac; done; " +
    "if [ $gap = 1 ]; then [ $n -le 7 ]; else [ $n -eq 8 ]; fi || exit 1; " +
    // an empty field is where `::` stands, so that group is zero
    "a=$((0x$1)); b=$((0x${2:-0})); c=$((0x${3:-0})); " +
    "[ $a -ge $((0x2000)) ] && [ $a -le $((0x3fff)) ] || exit 1; " +             // global unicast 2000::/3
    "[ $a -eq $((0x2001)) ] && [ $b -lt $((0x200)) ] && exit 1; " +              // 2001::/23 (Teredo, ORCHID, ...)
    "[ $a -eq $((0x2001)) ] && [ $b -eq $((0xdb8)) ] && exit 1; " +              // documentation
    "[ $a -eq $((0x2002)) ] && exit 1; " +                                       // 6to4
    "[ $a -eq $((0x2620)) ] && [ $b -eq $((0x4f)) ] && [ $c -eq $((0x8000)) ] && exit 1; " +   // AS112
    "[ $a -eq $((0x3fff)) ] && [ $b -lt $((0x1000)) ] && exit 1; " +             // documentation 3fff::/20
    "exit 0 ); " +
  "public_addr() { case $1 in *:*) public6 \"$1\";; *) public4 \"$1\";; esac; }; "

// ---- the scripts ------------------------------------------------------------------------------------
// $1 is always the cache directory. It is made owner-only and must not be a symlink or someone else's.
var OPEN_CACHE = "umask 077; LC_ALL=C; export LC_ALL; d=$1; " +
  "[ -L \"$d\" ] && exit 1; mkdir -p -m 700 -- \"$d\" && [ -O \"$d\" ] && [ ! -L \"$d\" ] && chmod 700 -- \"$d\" || exit 1; "

// good FILE: a regular file of ours, 1 to MAX_BYTES long, that starts like a JPEG or a PNG.
var GOOD_FN = "good() { [ -f \"$1\" ] && [ ! -L \"$1\" ] && [ -O \"$1\" ] || return 1; " +
  "size=$(wc -c <\"$1\"); [ \"$size\" -gt 0 ] && [ \"$size\" -le " + MAX_BYTES + " ] || return 1; " +
  "sig=$(head -c 4 <\"$1\" | od -An -tx1 | tr -d ' \\n'); " +
  "case $sig in ffd8ff*|89504e47) return 0;; esac; return 1; }; "

// The first line of stdin is the cache name.
var READ_NAME = "IFS= read -r name || exit 1; " +
  "case $name in ''|*[!0-9a-f]*) exit 1;; esac; [ ${#name} -eq 16 ] || exit 1; dest=\"$d/$name.img\"; "

// Already cached: done, if the entry still passes every check. A bad one is removed and got again.
var CACHE_HIT = "good \"$dest\" && exit 0; rm -df -- \"$dest\" 2>/dev/null || exit 1; "

// The bytes land in a mktemp file in the cache directory, renamed into place only when they pass.
var OPEN_PART = "tmp=$(mktemp \"$d/.part.XXXXXX\") || exit 1; trap 'rm -f -- \"$tmp\"' EXIT; "
var LAND_PART = "good \"$tmp\" && mv -fT -- \"$tmp\" \"$dest\""

// Fetch one cover into dir. Exit 0 when the file is in place (already cached or fetched), non-zero
// otherwise. The download is kept only when curl succeeded and the reply passes `good` (head cuts it
// at MAX_BYTES+1, so an endless reply ends there).
//
// Where the request goes: the host on stdin must be COVER_HOST. It is resolved here, every address
// it resolves to must be a public one (a hostile resolver or a rebinding answer that points at
// loopback or a private network is refused), and curl is pinned to the first address checked
// (`resolve =` in the config on stdin) so it cannot resolve again to something else. Redirects are
// not followed (no -L), proxies and ~/.curlrc are ignored (either would route around the pinning).
function fetchArgs(dir) {
  return ["sh", "-c",
    OPEN_CACHE + PUBLIC_ADDR_FN + GOOD_FN + READ_NAME +
    "IFS= read -r host || exit 1; [ \"$host\" = " + COVER_HOST + " ] || exit 1; " +
    CACHE_HIT +
    "addrs=$(getent ahosts \"$host\" | while read -r a rest; do echo \"$a\"; done | sort -u) || exit 1; " +
    "[ -n \"$addrs\" ] || exit 1; ip=; " +
    "for a in $addrs; do public_addr \"$a\" || exit 1; [ -n \"$ip\" ] || ip=$a; done; " +
    OPEN_PART +
    "rc=$( { { { printf 'resolve = \"%s:443:%s\"\\n' \"$host\" \"$ip\"; cat; } | curl -q -fsS --proto '=https' --noproxy '*' --max-time " + CURL_MAX_TIME_SEC +
    " --max-filesize " + MAX_BYTES + " -K - -o - 3>&-; echo $? >&3; } | head -c " + (MAX_BYTES + 1) + " >\"$tmp\"; } 3>&1 ); " +
    "[ \"$rc\" = 0 ] || exit 1; " +
    LAND_PART,
    "sh", String(dir)]
}

// Copy a downloaded book's own cover into dir. $2 is the books folder; stdin is the cache name, then
// the ASIN. The books folder may be a symlink (a library moved to another disk), so it is resolved
// first; below it nothing may be: the directory entered and the file opened must be exactly
// <resolved folder>/<ASIN>/<ASIN>.cover_500.jpg, a regular file of ours.
//
// The shell opens the file itself (a command given the path would show the ASIN in its arguments)
// and then checks what it opened, so swapping the file after the first test gains nothing. A FIFO
// swapped in at that moment can hold the open; the command's deadline ends it.
function importArgs(dir, booksDir) {
  return ["sh", "-c",
    OPEN_CACHE + GOOD_FN + READ_NAME +
    "IFS= read -r asin || exit 1; case $asin in ''|*[!A-Za-z0-9]*) exit 1;; esac; " +
    "[ ${#asin} -ge 4 ] && [ ${#asin} -le 24 ] || exit 1; " +
    CACHE_HIT +
    "cd -P -- \"$2\" 2>/dev/null || exit 1; root=$(pwd -P); " +
    "cd -P -- \"./$asin\" 2>/dev/null && [ \"$(pwd -P)\" = \"$root/$asin\" ] || exit 1; " +
    "f=$asin.cover_500.jpg; [ -f \"$f\" ] && [ ! -L \"$f\" ] || exit 1; exec 3<\"$f\" || exit 1; " +
    "[ \"$(readlink /proc/self/fd/3)\" = \"$root/$asin/$f\" ] && [ -f /proc/self/fd/3 ] && [ -O /proc/self/fd/3 ] || exit 1; " +
    OPEN_PART +
    "head -c " + (MAX_BYTES + 1) + " <&3 >\"$tmp\" || exit 1; exec 3<&-; " +
    LAND_PART,
    "sh", String(dir), String(booksDir)]
}

// Check every entry in the cache, bring it under CACHE_MAX_FILES and CACHE_MAX_BYTES (oldest first),
// and print the names that are left, one per line. Entries that fail the checks and unfinished
// downloads are deleted. Only files named like the plugin's own are looked at. A directory that is a
// symlink or someone else's is refused; one that does not exist yet is an empty cache.
//
// Nothing may be fetching while this runs (`next` sees to that): it would lose its .part file.
// The first bytes are read with the shell's own `read`, and names go to find on stdin: one process
// per file would take seconds on a full cache, and the names would be in its arguments.
function sweepArgs(dir) {
  var ours = "-regextype posix-extended -regex '\\./[0-9a-f]{16}\\.img'"
  var sound = "-type f -user \"$me\" -size +0c -size -" + (MAX_BYTES + 1) + "c"
  return ["sh", "-c",
    "umask 077; LC_ALL=C; export LC_ALL; d=$1; [ -L \"$d\" ] && exit 1; [ -e \"$d\" ] || exit 0; " +
    "cd -P -- \"$d\" 2>/dev/null && [ -O . ] || exit 1; me=$(id -u) || exit 1; " +
    "find . -mindepth 1 -maxdepth 1 " + ours + " ! \\( " + sound + " \\) -delete 2>/dev/null; " +
    "find . -mindepth 1 -maxdepth 1 -regextype posix-extended -regex '\\./\\.part\\.[A-Za-z0-9]{6}' -delete 2>/dev/null; " +
    "jpg=$(printf '\\377\\330\\377'); png=$(printf '\\211PNG'); " +
    "{ find . -mindepth 1 -maxdepth 1 " + ours + " " + sound + " -printf '%T@ %s %f\\n' | sort -rn | { " +
      "n=0; bytes=0; full=0; while read -r t size f; do " +
        "line=; IFS= read -r line <\"$f\"; " +
        "case $line in \"$jpg\"*|\"$png\"*) ;; *) printf './%s\\0' \"$f\"; continue;; esac; " +
        "[ $((n + 1)) -le " + CACHE_MAX_FILES + " ] && [ $((bytes + size)) -le " + CACHE_MAX_BYTES + " ] || full=1; " +
        "if [ $full = 1 ]; then printf './%s\\0' \"$f\"; else n=$((n + 1)); bytes=$((bytes + size)); echo \"$f\" >&3; fi; " +
      "done; } | find -files0-from - -maxdepth 0 -delete; } 3>&1",
    "sh", String(dir)]
}

function parseList(out) {
  var names = {}
  var lines = String(out || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var n = lines[i].replace(/\.img$/, "")
    if (isCacheName(n)) names[n] = true
  }
  return names
}

// ---- the queue --------------------------------------------------------------------------------------
// Which covers to get, and when to sweep. The state is one object the caller keeps and never replaces
// (these functions change it in place), so a QML binding that asks for a cover does not depend on it:
//   ready     cache name -> true, the entries that can be shown; replaced, not mutated, when it changes
//   waiting   jobs not started yet, at most QUEUE_MAX
//   pending   cache name -> true while waiting or running
//   failed    cache name -> true: not tried again this session
//   fetched   cache name -> true: landed this session. When a sweep evicts one it is not got again, or
//             it would push out another cover that is on screen, which would be got again, forever
//   accepted  jobs taken this session, at most SESSION_MAX, which bounds the maps above
// A sweep runs only while no job does, and no job starts during one or before the first one succeeded,
// so the cache can pass its limits only by the covers landed since the last sweep.
function newJobs() {
  return { ready: {}, waiting: [], pending: {}, failed: {}, fetched: {}, accepted: 0, active: 0, landed: 0,
    sweepWanted: true, sweeping: false, swept: false }
}

function remoteJob(url) {
  return isRemote(url) ? { name: cacheName(url), local: false, input: fetchInput(url) } : null
}

function localJob(asin) {
  if (typeof asin !== "string" || !ASIN_RE.test(asin)) return null
  var name = cacheName("local:" + asin)
  return { name: name, local: true, input: name + "\n" + asin + "\n" }
}

// Queue a job unless it is known, or there is no room (then nothing is recorded, so asking again later
// can succeed). True when it failed this session.
function _ask(s, job) {
  var n = job.name
  if (s.failed[n]) return true
  if (s.ready[n] || s.pending[n] || s.fetched[n]) return false
  if (s.waiting.length >= QUEUE_MAX || s.accepted >= SESSION_MAX) return false
  s.pending[n] = true
  s.accepted++
  s.waiting.push(job)
  return false
}

// The cache name to show for a book, or "" for the placeholder. `shown` is the ready map the caller has
// published. `asin` is "" unless the book is downloaded: its own cover comes first, and the remote one is
// asked for only when that is refused or missing, not while it is being copied.
function coverFor(s, shown, asin, url) {
  var own = localJob(asin)
  if (own) {
    if (shown[own.name]) return own.name
    if (!_ask(s, own)) return ""
  }
  var job = remoteJob(url)
  if (!job) return ""
  if (shown[job.name]) return job.name
  _ask(s, job)
  return ""
}

function wantSweep(s) { s.sweepWanted = true }

// What to do now: { sweep: true } or { start: [jobs] }. The caller does it and reports back with
// swept() or finished(), then asks again.
function next(s) {
  var out = { sweep: false, start: [] }
  if (s.sweeping) return out
  if (s.sweepWanted || s.landed >= SWEEP_EVERY || (s.landed > 0 && s.waiting.length === 0)) {
    if (s.active === 0) {
      s.sweeping = true
      s.sweepWanted = false
      s.landed = 0
      out.sweep = true
    }
    return out
  }
  if (!s.swept) return out
  while (s.active < MAX_PARALLEL && s.waiting.length > 0) {
    s.active++
    out.start.push(s.waiting.shift())
  }
  return out
}

function finished(s, job, code) {
  s.active--
  delete s.pending[job.name]
  if (code === 0) {
    s.landed++
    s.fetched[job.name] = true
    s.ready = Object.assign({}, s.ready)
    s.ready[job.name] = true
  } else {
    s.failed[job.name] = true
    if (job.local) s.ready = Object.assign({}, s.ready)   // whoever asked has to ask again, for the remote cover
  }
}

// After a sweep exactly the survivors can be shown. After a failed one nothing can be, and nothing is
// fetched until one succeeds (the next is when the library opens).
function swept(s, code, out) {
  s.sweeping = false
  s.swept = code === 0
  s.ready = s.swept ? parseList(out) : {}
}

if (typeof module !== "undefined") module.exports = {
  MAX_BYTES, DEADLINE_SEC, MAX_PARALLEL, CACHE_MAX_FILES, CACHE_MAX_BYTES, SWEEP_EVERY, QUEUE_MAX, SESSION_MAX, COVER_HOST,
  isRemote, cacheName, isCacheName, cachePath, fetchInput, fetchArgs, importArgs, sweepArgs, parseList,
  newJobs, remoteJob, localJob, coverFor, wantSweep, next, finished, swept
}
