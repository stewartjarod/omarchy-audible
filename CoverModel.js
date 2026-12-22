.pragma library

// Book covers. Pure: builds names and argv, runs nothing.
//
// No remote URL ever reaches a QML Image. Qt's pixmap loader reads the whole HTTP reply into memory
// before decoding, and sourceSize does not cap that download, so a hostile or broken cover host could
// grow the shared shell's memory without bound (marketplace review, 2026-10-22). Instead a cover is
// fetched once into a private cache with a hard byte ceiling, checked to be a JPEG or PNG, and the
// Image only ever loads the local file.
//
// The URL names the book, and any local user can read a process's arguments, so it goes to curl on
// stdin (`curl -K -`), never on a command line. The cache file is named by a hash of the URL, also
// passed on stdin; the command line holds only the cache directory.

var MAX_BYTES = 2 * 1024 * 1024      // real covers are 30-100 KB
var DEADLINE_SEC = 30
var CURL_MAX_TIME_SEC = 20
var MAX_PARALLEL = 4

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

// A book's own cover file, saved next to its audio. The ASIN comes from book metadata and is joined
// into a path, so only a plain ASIN is accepted; anything else gets no cover.
var ASIN_RE = /^[A-Za-z0-9]{4,24}$/
function localCoverUrl(booksDir, asin) {
  if (typeof asin !== "string" || !ASIN_RE.test(asin)) return ""
  return "file://" + String(booksDir) + "/" + asin + "/" + asin + ".cover_500.jpg"
}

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

// Fetch one cover into dir. Exit 0 when the file is in place (already cached or fetched), non-zero
// otherwise. The directory is made owner-only and must not be a symlink; the download lands in a
// mktemp file in the same directory and is renamed into place only when curl succeeded, the reply
// fits the ceiling (head cuts it at MAX+1 bytes, so an endless reply ends there) and it starts with
// a JPEG or PNG signature.
//
// Where the request goes: the host on stdin must be COVER_HOST. It is resolved here, every address
// it resolves to must be a public one (a hostile resolver or a rebinding answer that points at
// loopback or a private network is refused), and curl is pinned to the first address checked
// (`resolve =` in the config on stdin) so it cannot resolve again to something else. Redirects are
// not followed (no -L), proxies and ~/.curlrc are ignored (either would route around the pinning).
function fetchArgs(dir) {
  var max = MAX_BYTES
  return ["sh", "-c",
    "umask 077; d=$1; " + PUBLIC_ADDR_FN +
    "[ -L \"$d\" ] && exit 1; mkdir -p -m 700 -- \"$d\" && [ -O \"$d\" ] && [ ! -L \"$d\" ] && chmod 700 -- \"$d\" || exit 1; " +
    "IFS= read -r name || exit 1; " +
    "case $name in ''|*[!0-9a-f]*) exit 1;; esac; [ ${#name} -eq 16 ] || exit 1; " +
    "IFS= read -r host || exit 1; [ \"$host\" = " + COVER_HOST + " ] || exit 1; " +
    "dest=\"$d/$name.img\"; " +
    "[ -f \"$dest\" ] && [ ! -L \"$dest\" ] && exit 0; " +
    "addrs=$(getent ahosts \"$host\" | while read -r a rest; do echo \"$a\"; done | sort -u) || exit 1; " +
    "[ -n \"$addrs\" ] || exit 1; ip=; " +
    "for a in $addrs; do public_addr \"$a\" || exit 1; [ -n \"$ip\" ] || ip=$a; done; " +
    "tmp=$(mktemp \"$d/.part.XXXXXX\") || exit 1; trap 'rm -f -- \"$tmp\"' EXIT; " +
    "rc=$( { { { printf 'resolve = \"%s:443:%s\"\\n' \"$host\" \"$ip\"; cat; } | curl -q -fsS --proto '=https' --noproxy '*' --max-time " + CURL_MAX_TIME_SEC +
    " --max-filesize " + max + " -K - -o - 3>&-; echo $? >&3; } | head -c " + (max + 1) + " >\"$tmp\"; } 3>&1 ); " +
    "[ \"$rc\" = 0 ] || exit 1; " +
    "size=$(wc -c <\"$tmp\"); [ \"$size\" -gt 0 ] && [ \"$size\" -le " + max + " ] || exit 1; " +
    "sig=$(head -c 4 \"$tmp\" | od -An -tx1 | tr -d ' \\n'); " +
    "case $sig in ffd8ff*|89504e47) ;; *) exit 1;; esac; " +
    "mv -f -- \"$tmp\" \"$dest\"",
    "sh", String(dir)]
}

// Lists the cache names already on disk (one per line), so a restart does not fetch them again.
function listArgs(dir) {
  return ["sh", "-c",
    "[ -d \"$1\" ] && [ ! -L \"$1\" ] || exit 0; find \"$1\" -maxdepth 1 -type f -name '*.img' -printf '%f\\n'",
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

if (typeof module !== "undefined") module.exports = {
  MAX_BYTES, DEADLINE_SEC, MAX_PARALLEL, COVER_HOST, isRemote, localCoverUrl, cacheName, isCacheName, cachePath,
  fetchInput, fetchArgs, listArgs, parseList
}
