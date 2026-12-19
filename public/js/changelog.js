// What's new, newest first. Add an entry with every release that users would notice.
export const CHANGES = [
  { version: '1.10', date: '2026-12-19', items: [
    'Time trials now have a target pace: what your current fitness predicts for the distance. The check marks them on target, close or off, using the fastest laps that cover the distance if your warm-up is in the same activity. Your watch shows the target pace too.',
    'Races with a goal time are checked against it in the same way.',
    'Fixed: rest days in uploaded plans (“Rest”, “Day off”, “Recovery day”) showed as runs with a tick box. They’re rest days now, including in plans you already uploaded.',
  ] },
  { version: '1.9', date: '2026-12-19', items: [
    'Upload plans saved from Excel as CSV: semicolon or tab separators, Excel date formats, paces Excel turned into times, and your own column names (Session, Workout, Type, Notes) all work.',
    'Coach-style week grids work too: a row per week and a column per day (Week | Monday | … | Sunday), even with a title row above. Sheets without a “title” column use the column with the session text.',
    'Several activities in one cell (bullets like •, - or *, numbered lines, or AM:/PM:) become separate sessions on that day.',
  ] },
  { version: '1.8', date: '2026-12-19', items: [
    'Pick your week first: when you build a plan, tick the days you can run and the days you go to the gym. Your long run goes on the day you choose, intervals and tempo go as far from it and from each other as your days allow, and easy runs fill the rest.',
    'Build on from an uploaded plan: add a race after your plan ends and Splits offers to build the weeks up to it, using your plan’s run and gym days, long runs and your current fitness. Your plan stays as it is.',
  ] },
  { version: '1.7', date: '2026-12-18', items: [
    'Current fitness: Splits looks through your last 16 weeks for races, time trials, parkruns and your fastest 3, 5, 10 km and half inside other runs, and turns the best into a fitness score with predicted times. See it in Progress, with how you’re tracking against each race goal.',
    'When a new result shows you’re fitter (or slower), Today offers to update your interval and tempo paces. Race-pace sessions and easy runs stay as they are, and you can go back to the plan’s paces any time.',
    'Race predictions are easier to read on a phone, and you can leave out a run that doesn’t reflect your fitness (Progress → Best recent efforts).',
    'Fixed: the time-trial explainer said results reset your paces automatically. They now do, once you tap Update paces.',
  ] },
  { version: '1.6', date: '2026-12-17', items: [
    '“Why this session?” on Today and in the session editor: what the workout trains, why it’s in the plan now, and how to get it right.',
  ] },
  { version: '1.5', date: '2026-12-16', items: [
    'Race course from one of your runs: on a race, tap “Use one of my runs” and pick a run you did on the course. Splits takes its route and hills from intervals.icu, no file needed.',
    'Search your runs by name, and a warning if the run’s distance doesn’t match the race. You can also remove a course.',
  ] },
  { version: '1.4', date: '2026-12-16', items: [
    'Light mode: Settings → Appearance lets you pick Light, Dark, or Match phone.',
    'Fixed the days in the Time off calendar, where “Today” didn’t fit.',
  ] },
  { version: '1.3', date: '2026-12-16', items: [
    'Race-day pacing: a target for every kilometre, a clock time to check against, and a gel plan. Tap Pacing on a race, or the card on Today in race week.',
    'Add a race’s course as a GPX file and the pacing follows its hills: slower up, quicker down, same finish time. The race goes to your watch as a paced workout.',
    'Fuelling log on long runs and races: what you ate, what you took during, and how your stomach coped. What worked shows on your race plan.',
    'Strength log: sets, reps and kg for each exercise, with “same as last time” and progress in Progress. Logging ticks the session.',
    'Your week: a summary on Sunday evening and Monday, and a week-by-week table in Progress.',
  ] },
  { version: '1.2', date: '2026-12-16', items: [
    'Time off: mark a day, a week or any days as sick, injured or away. Keep the plan as it is, ease back in, or catch up on missed key sessions.',
    'Days off come off your watch automatically, and time off can be undone.',
    'What’s new: this list, in Settings.',
  ] },
  { version: '1.1', date: '2026-12-15', items: [
    'Every run is checked: hill reps by effort, long runs with a faster section, and checks worked out for uploaded plans.',
    'Plan editor: change, add, move or delete any session; add and update races; re-plan around your races.',
    'Your own warm-up and cool-down per session, and plan changes go to your watch automatically.',
    'Ease it: a lighter version of a hard session on low-readiness days.',
    'Body Battery in the morning check-in; separate heart-rate cap for long runs.',
    'Install button, new track-S icon, new address splitsrun.web.app, and a reload prompt when a new version is ready.',
  ] },
  { version: '1.0', date: '2026-12-15', items: [
    'First release: Google sign-in, plans built around your races or uploaded from a coach.',
    'Runs, laps, resting heart rate, HRV and sleep from Garmin through intervals.icu; workouts sent to your watch.',
    'Daily readiness with swap or move, and optional cycle tracking.',
  ] },
];
