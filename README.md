# Splits

A running-plan app (PWA) that each athlete installs on their phone. Every user gets their own plan, built from their goal race or uploaded from a coach. Runs come from Garmin through intervals.icu and are checked against each session's target. Planned workouts go back to the watch.

- **Sign-in:** Google, via Firebase Authentication. A device-only mode also works without an account.
- **Data:** one Firestore document per user (`users/{uid}`) holds the profile, plan, ticks and moved sessions, and syncs across devices.
- **intervals.icu key:** stored only in the browser's storage on each device. It is never sent to Firebase. The Firestore rules refuse a document that tries to hold one.
- **Hosting:** Firebase Hosting, deployed from GitHub Actions, the same as Tafel.
- **No build step:** plain HTML, CSS and JavaScript modules. Firebase loads from Google's CDN.

## Folder layout

```
public/                 everything that's deployed
  index.html, styles.css, manifest.webmanifest, sw.js, icons/
  js/app.js             screens, onboarding and actions
  js/plan.js            plan format, JSON/CSV upload, plan generator
  js/checks.js          checks sessions against recorded runs; builds watch workouts
  js/intervals.js       intervals.icu client (device-only key)
  js/firebase.js        Google sign-in and Firestore
  js/store.js           the user's data, synced or device-only
  plans/                CSV template and JSON example for uploads
  docs/plan-format.html the upload format, for coaches
firebase.json, firestore.rules, .firebaserc
.github/workflows/deploy.yml
```

## Set up (about 15 minutes)

1. **Firebase project.** At console.firebase.google.com, create a project (for example `splits-training`). Then:
   - **Build → Authentication → Sign-in method:** enable **Google**.
   - **Build → Firestore Database:** create a database in production mode. Pick a region close to your users, such as `africa-south1` for Johannesburg.
   - **Build → Hosting:** click *Get started*. You don't need the CLI steps.
   - **Project settings → Your apps:** add a **Web app**. Hosting reads its config automatically, so there's nothing to copy into the code.
2. **Project ID.** Put the project ID in `.firebaserc`.
3. **GitHub.** Push this folder to a new repo, then:
   - **Settings → Secrets and variables → Actions → Variables:** add `FIREBASE_PROJECT_ID`.
   - **Secrets:** add `FIREBASE_SERVICE_ACCOUNT`. To create it, run `npx firebase-tools init hosting:github` once on a computer, or go to Google Cloud console → IAM → Service accounts. Create a key for a service account with the *Firebase Hosting Admin* and *Firebase Rules Admin* roles, and paste the whole JSON.
4. **Deploy.** Push to `main`. The workflow deploys to `https://<project-id>.web.app`, and pull requests get preview links.
5. **Firestore rules.** Paste `firestore.rules` into Firebase console → **Firestore → Rules** and click Publish. To have GitHub deploy them instead, give the service account the Firebase Rules Admin and Service Usage Consumer roles and set the repo variable `DEPLOY_RULES` to `true`. Or: Deploy them once from a computer with `npx firebase-tools deploy --only firestore:rules`. Alternatively, paste `firestore.rules` into the console under **Firestore → Rules**.
6. **Sign-in on installed iPhone apps.** The app signs in through its own domain (`/__/auth/handler`). In Google Cloud console → **APIs & Services → Credentials**, open the *Web client (auto created by Google Service)*. Under **Authorised redirect URIs**, add `https://<project-id>.web.app/__/auth/handler`. If you add a custom domain later, add that domain's handler URL too, and add the domain under **Authentication → Settings → Authorised domains**.

## Try it locally

```
cd public
python3 -m http.server 8080
```

Open http://localhost:8080 and choose **Use on this device only**. To test Google sign-in locally, copy `js/firebase-config.example.js` to `js/firebase-config.js` and fill it in. That file is git-ignored.

## How each user connects Garmin

Garmin's own API only accepts approved businesses, so Splits gets Garmin data through intervals.icu, which is free:

1. The athlete signs up at intervals.icu and connects Garmin Connect, with uploading planned workouts turned on.
2. In intervals.icu, under **Settings → Developer Settings**, they copy their API key and athlete ID into Splits during sign-up.

From then on, Splits reads runs, laps, resting HR, HRV and sleep. "Send the next 14 days to my watch" creates or updates the planned workouts in intervals.icu, which pushes them to Garmin. Each workout has a stable `external_id`, so resending after a move updates the existing workout instead of adding a duplicate.

## Plans

- **Built for you:** from the athlete's recent race time, resting and max HR, runs per week (3–6), strength sessions (0–2), long-run day and one or more races. Each race has a name, a distance (5K to ultra, or an event with no distance such as Hyrox), a date, an optional goal time, and a type: main race or tune-up. The plan builds to the latest race. Earlier races get an easy day before, a short taper, and 1–8 recovery days after, depending on the distance; main races get more than tune-ups. The plan has base, build, peak and taper phases, a lighter week every fourth week, and a long run that grows to the race's cap. Paces move from current fitness toward goal pace.
- **Uploaded:** a CSV or JSON file from a coach. See `public/docs/plan-format.html`, `public/plans/template.csv` and `public/plans/example-10k.json`. Any plan can be downloaded from Settings in the same format, edited and uploaded again.
- **Adaptive pacing:** if an interval or tempo session misses its target, the next session of that kind holds the pace instead of getting faster.

## Readiness and adapting

Each morning Splits combines these into one rating: Ready, Go easy-ish, or Swap to easy.

- From the watch (through intervals.icu): resting HR against the athlete's 14-day median, HRV against their 28-day median, sleep hours and sleep score, and the device's readiness score where it has one.
- From a 10-second check-in: how they feel, how sore their legs are, and period symptoms if they track their cycle.

On a low day with a hard session, the athlete can swap it to a 30-minute easy run (and undo the swap) or move it to tomorrow. If readiness has been low on three of the last five days, Splits suggests an easier rest of the week.

## Female athletes (optional)

- Sex is used for the max HR estimate: 206 − 0.88 × age for women (Gulati), 208 − 0.7 × age otherwise (Tanaka).
- Cycle tracking is optional and covers last period start, cycle length, hormonal contraception, and stage: regular, irregular, pregnant, postpartum, or peri/post-menopause.
- The phase comes from intervals.icu's `menstrualPhase` when the athlete logs it there. Otherwise it's estimated from the last period start and cycle length. With hormonal contraception, no phase is estimated.
- The effects are modest, because responses vary a lot between people:
  - Easy runs get 3 bpm of leeway in the luteal phase.
  - The resting-HR flag allows for the luteal rise.
  - Strong period symptoms count as a readiness flag.
  - Each phase has a short note.
  - Pregnancy and postpartum show clearance-first guidance.
- **Privacy:** cycle details and symptoms stay on the device unless the athlete ticks "sync to my account".

## Ideas for later

- Garmin's official Health and Training APIs, if Garmin approves an application.
- Paystack subscriptions, as in Tafel.
- A coach view that assigns one uploaded plan to several athletes.
