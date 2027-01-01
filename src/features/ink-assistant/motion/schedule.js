// The legacy 'whale' slot is animated separately for each skin. In particular
// Qivi orbits Earth, dragons guide/protect a cloud and cats chase a star.
const signatures = {
  ink: ['snack', 'peek', 'bubble', 'sparkle'],
  qivi: ['whale', 'letter', 'wave', 'sparkle'],
  fish: ['whale', 'shy', 'present', 'dance'],
  whale: ['whale', 'letter', 'spin', 'salute'],
  dragonGirl: ['whale', 'dance', 'wish', 'peek'],
  dragonBoy: ['whale', 'salute', 'stretch', 'sparkle'],
  catGirl: ['whale', 'sparkle', 'shy', 'present'],
  catBoy: ['whale', 'spin', 'peek', 'snack'],
}

const families = [
  ['wave', 'salute'], ['pat', 'shy', 'peek'], ['whale', 'bubble'],
  ['spin', 'dance'], ['wish', 'sparkle'], ['letter', 'present', 'snack'],
  ['stretch'], ['write', 'think'],
]
const family = new Map(families.flatMap((actions, i) => actions.map(action => [action, i])))
const menu = [...family.keys()]
const ambient = menu.filter(action => !['pat', 'write', 'think'].includes(action))
const conversation = ['wave', 'salute', 'peek', 'shy', 'stretch', 'dance']
const gestures = [...conversation, 'spin']
const responses = {
  think: ['wave', 'salute', 'shy'],
  write: ['stretch', 'peek', 'shy'],
  pat: ['wave', 'salute', 'stretch'],
}

// Each player owns its history. No page-wide listeners, saved activity, or
// timeout callbacks. Only completed, visible idle loops advance the schedule.
export function motionSchedule(driver, random = Math.random, now = () => performance.now()) {
  const favorites = signatures[driver] ?? signatures.ink
  const counts = new Map()
  const recent = []
  let elapsed = 0, due = 0, surface = '', cue = '', started, lastAccent = -Infinity
  let sinceProp = 2
  const pick = set => set[Math.floor(random() * set.length)]

  function choose(pool, response) {
    // Two turns between close poses. Shorter pools need a smaller exact
    // window to leave multiple choices instead of cycling the same gestures.
    const last = recent.slice(0, 2).map(action => family.get(action))
    const distinct = pool.filter(action => !last.includes(family.get(action)))
    const history = recent.slice(0, Math.min(6, pool.length - 2))
    let eligible = distinct.filter(action => !history.includes(action))
    if (response) {
      eligible = eligible.filter(action => responses[response].includes(action))
      if (!eligible.length) return
    } else if (pool !== conversation) {
      // Introduce two different signature gestures early. Their order and
      // companion gesture vary, but the main character beat gets a turn.
      const seen = favorites.filter(action => counts.has(action))
      if (seen.length < 2) {
        const fresh = favorites.filter(action => eligible.includes(action) && !counts.has(action)
          && (pool === menu || action === favorites[0] || gestures.includes(action)))
        if (seen.length && fresh.includes(favorites[0])) return favorites[0]
        if (fresh.length) return pick(fresh)
      }
    }
    if (!eligible.length) return recent.slice().reverse().find(action => distinct.includes(action))
    // Balance exposure without locking into a cycle, including for repeated
    // context-menu requests. Keep the character bias when choices are tied.
    const uses = action => counts.get(action) ?? 0
    const fewest = Math.min(...eligible.map(uses))
    const leastPlayed = eligible.filter(action => uses(action) === fewest)
    return pick([...leastPlayed, ...leastPlayed.filter(action => favorites.includes(action))])
  }

  function rest() {
    elapsed = due = 0
    cue = ''
  }
  return {
    reset() { rest(); started = undefined },
    // Respect named clips, including a real pat, when choosing the next
    // optional gesture. Never turn a random menu choice into a queued action.
    playing(action) {
      if (action === 'idle') return
      if (action === 'walk') { cue = ''; return }
      rest()
      if (!family.has(action)) return
      if (ambient.includes(action)) {
        lastAccent = now()
        sinceProp = gestures.includes(action) ? sinceProp + 1 : 0
      }
      counts.set(action, (counts.get(action) ?? 0) + 1)
      recent.unshift(action)
      if (recent.length > 6) recent.pop()
    },
    perform: () => choose(menu),
    base(previous, next) {
      if (previous === next) return
      rest()
      if (next !== 'idle') started = now()
      else {
        if (started !== undefined && now() - started >= (previous === 'write' ? 8000 : 750)) cue = previous
        started = undefined
      }
    },
    patted() { cue = 'pat' },
    idle(scene, seconds) {
      if (scene !== surface) {
        surface = scene
        elapsed = due = 0
      }
      const chat = scene === 'chat'
      // Keep the small chat header quiet. Out on the desk, separate large
      // prop effects by at least two gestures. The editor can show all poses.
      const pool = chat ? conversation : scene === 'pet' && sinceProp < 2 ? gestures : ambient
      const response = cue
      cue = ''
      // Let the user finish a full idle loop before reacting. Rapid exchanges
      // do not each get a flourish and the response never delays real work.
      if (response && now() - lastAccent >= 30000) return choose(conversation, response)
      if (!due) {
        if (scene === 'preview') due = counts.size ? 12 + 12 * random() : 8
        else if (chat) due = 45 + 30 * random()
        else due = lastAccent === -Infinity ? 8 + 10 * random() : 27 + 23 * random()
      }
      elapsed += Number.isFinite(seconds) && seconds > 0 ? seconds : 0
      if (elapsed >= due) return choose(pool)
    },
  }
}
