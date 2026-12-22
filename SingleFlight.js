.pragma library

// One run at a time for a job that may be asked for again before it has finished (a setup check, a scan
// of the books folder, a poll). Without this, a command that hangs until its deadline collects a new
// copy of itself at every tick, and a late old answer can overwrite a newer one. Starts nothing itself.
//
//   var scan = create(function(over) { ...start the commands...; over() when the answer is in })
//   scan.request(then)   run now, or once more after the run that is going: however often it is asked
//                        for meanwhile, ONE more run follows. `then` is called once, after a run that
//                        started after the request, so it never sees an answer that is too old.
//   scan.tick()          for timers: run now, or skip this tick when a run is going
//
// `over` counts once per run. A `start` that throws ends its run, and a `then` that throws does not keep
// the others from being called: whatever happens, the next request can run.
function create(start) {
  var running = false
  var again = false
  var waiting = []

  function go() {
    var mine = waiting
    var ended = false
    waiting = []
    again = false
    running = true
    function over() {
      if (ended) return
      ended = true
      running = false
      for (var i = 0; i < mine.length; i++) {
        try { mine[i]() } catch (e) { console.warn("SingleFlight: a callback failed: " + e) }
      }
      if (again && !running) go()   // a callback may have started the next run already
    }
    try { start(over) } catch (e) { console.warn("SingleFlight: a run failed to start: " + e); over() }
  }

  return {
    request: function (then) {
      if (typeof then === "function") waiting.push(then)
      if (running) again = true
      else go()
    },
    tick: function () { if (!running) go() }
  }
}

if (typeof module !== "undefined") module.exports = { create }
