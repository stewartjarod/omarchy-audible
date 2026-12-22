# Changelog

All notable changes to this plugin are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the plugin follows
[Semantic Versioning](https://semver.org/). `manifest.json` holds the current version.

## [Unreleased]

## [0.2.6] - 2026-12-22

### Security
- The check on the image server's address is stricter. It now refuses every address set aside for
  special use, including a few it used to miss, and anything that is not written exactly like an
  address.
- The cover saved with a downloaded book is no longer opened from the books folder. It is copied
  into the private cover cache first, and only when it is an ordinary file of yours, at most 2 MB,
  and really a JPEG or PNG. Links and other special files are refused, and the book then shows
  Audible's cover instead.
- Covers already in the cache are checked again before they are used. A bad one is deleted and
  downloaded again.
- Another program on your computer can ask the plugin to play, download or mark a book. Anything
  that is not a book ID is now refused. Before, one bad request could stop all downloads until the
  shell was restarted. At most 100 books can wait to download.
- The file that holds a book's key is read only from the books folder, and only when it is an ordinary
  file of yours. If it cannot be read within 10 seconds, the plugin stops waiting. A link
  in place of a book's audio file is no longer listed as a downloaded book.
- The checks the plugin repeats (setup, sign-in, download progress, downloaded books) now run one at
  a time. Before, a check that got stuck was started again every few seconds. Asking Audible for your
  yearly total and signing out also run one at a time.
- If the plugin's own state folder is not private to you, the player's control socket is not made there.
- After you sign out, the old library no longer comes back in the list.
- Wishlist covers and phone positions are asked for in one request at a time, not all at once, and at
  most 1,000 wishlist entries are read.
- The player's control socket is only ever in `/run/user/<your user number>` or the plugin's own state
  folder. Before, only `/tmp` was refused, not other shared folders.
- Installing the Audible CLI downloads no more than the size of the release the plugin expects, so a
  wrong or endless download cannot fill your disk. The checksum is still checked before anything is
  unpacked.

### Changed
- The cover cache has a limit: 2,000 covers or 128 MB, whichever comes first. The oldest covers are
  deleted first. The number of covers waiting to download is limited too.

## [0.2.5] - 2026-12-04

### Security
- A book's cover can no longer point the plugin at a file on your computer. The details Audible
  sends about a book are treated as untrusted: a cover address that is not a web address is
  ignored, and the cover file shown for a downloaded book is only used when the book's ID is a
  plain ID (letters and digits), so it cannot lead outside the plugin's own folder.
- Covers are fetched only from Audible's image server (`m.media-amazon.com`, over https on the
  usual port, no login part, no query). Any other address, port or host in a book's details is
  not fetched and the book shows the placeholder cover.
- Before each download the plugin looks up the image server itself and refuses it unless every
  address it gets back is a public internet address (not this computer, a home or office network,
  a link-local address or another reserved range). The download is then tied to the address that
  was checked, so it cannot be redirected to a different one. Redirects are not followed, and
  proxy settings and `~/.curlrc` are ignored for this one download.

### Fixed
- Works with Omarchy 4.5 and Qt 6.12: `Color` is now qualified as `Commons.Color`, because
  QtQuick's own `Color` type hid the shell's.

## [0.2.4] - 2026-11-22

### Security
- Book covers are no longer loaded straight from the internet by the shell. Qt reads a whole
  image download into memory before it looks at it, so a broken or hostile cover server could have
  used up the shell's memory. Each cover is now downloaded once into a private cache
  (`~/.cache/jarod-audible/covers`, readable by you only), stopped at 2 MB, kept only when it is a
  real JPEG or PNG, and shown from there. Other people on the computer cannot see which covers are
  being fetched: the address goes to the downloader on its standard input.

## [0.2.3] - 2026-11-22

### Fixed
- While nothing is playing, the plugin no longer tries to reach the audiobook player every two
  seconds. Each failed try wrote a warning to the system log (about 30 a minute). It now waits
  longer after each try, up to five minutes, and starts over at two seconds when the player
  stops. Pressing play still starts the player straight away.

### Changed
- The marketplace preview is a 1600x800 desktop scene; the old player screenshot moved to
  `docs/screenshots/player-popup.png`.

## [0.2.2] - 2026-10-15

### Security
- Other people on the same computer can no longer see which books you listen to, or where you are
  in them, in the list of running programs. Requests to Audible go to audible-rs on its standard
  input instead of its command line; download progress, deleting a book and reading a book's
  license do the same. Notifications no longer name the book. The one exception is a download in
  progress, because audible-rs only takes the book's ID on its command line.
- The sign-in address (it carries the local sign-in server's secret) opens through a page only you
  can read, instead of being passed to the browser on its command line.
- The audiobook player's control socket no longer falls back to `/tmp`.
- audible-rs's data folder (its library database) and the books folder are now readable by you
  only, and files in them that other users could read are tightened.
- Every command the plugin runs uses a fixed PATH, has a deadline, and has a size limit on its
  output.
- The audible-rs download is checked against a SHA-256 pinned in the plugin, instead of the
  release's own checksum file.
- All text from Audible is shown as plain text.

### Changed
- Wishlist changes use the same requests as `audible collections wishlist add|remove`, sent the
  same private way.

## [0.2.1] - 2026-10-14

### Fixed
- The shell no longer has any text input, so it never reads the clipboard. Unlocking a saved login
  now opens a terminal window that asks for the password (not shown as you type) and puts it
  straight into your keyring; the popup notices the unlock by itself. The sign-in link is plain
  text that copies when clicked.

## [0.2.0] - 2026-10-12

### Added
- Your listening position is saved to Audible, so the Audible app on your phone opens where you
  stopped. On by default; the setting `savePositionToAudible` turns it off. It never overwrites a
  newer position written from another device, and it is the only write the plugin makes to your
  Audible account.

### Changed
- The settings `syncPositionToAudible` and `syncDryRun` are retired. `savePositionToAudible`
  replaces them (a saved value of the old keys has no effect).
- Test fixtures use sample data, and the README screenshots show a sample library.

### Fixed
- Signing out now removes this computer from your Amazon account (`audible account logout`). It
  used to leave the device registered. If Amazon cannot be reached, or the login cannot be opened
  (a forgotten password), the login is still removed here and the plugin says the computer stays
  listed until you remove it on Amazon's Manage Your Content and Devices page.
- The first download on a new install could finish without the player ever finding the book. The
  plugin now makes the audible CLI's download settings match the layout the player reads.
- The sign-in password field no longer exists while the popup is closed (a text input in the shell
  reacts to every clipboard change).

## [0.1.1] - 2026-10-11

First public release, listed on the Omarchy plugin marketplace.

### Added
- Audible player in the bar with a popup, a library window (grid and list), book details, a queue,
  listening stats, sleep timer, speed and chapter controls, and "Resume from phone".
- Guided setup: install check, sign-in, saved login, library sync.

### Changed
- The plugin id is `stewartjarod.audible`.
- The state directory is private (mode 0700, files 0600).

[Unreleased]: https://github.com/stewartjarod/omarchy-audible/compare/v0.2.6...HEAD
[0.2.6]: https://github.com/stewartjarod/omarchy-audible/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/stewartjarod/omarchy-audible/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/stewartjarod/omarchy-audible/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/stewartjarod/omarchy-audible/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/stewartjarod/omarchy-audible/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/stewartjarod/omarchy-audible/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/stewartjarod/omarchy-audible/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/stewartjarod/omarchy-audible/releases/tag/v0.1.1
