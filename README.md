# Stretch for Hevy: Resistance Band Add-on

Hevy records one weight per set, but bands come in colors. With Stretch you train in Hevy as usual and write the bands you used in the exercise's note. Stretch adds them up and puts the real weight on each set.

Live at https://stretch-for-hevy.fly.dev. Independent, not made or endorsed by Hevy.

## Writing notes

Weights change after you **finish** the workout in Hevy, not while you log it. If you edit a workout later, they change again after you **save** it.

Bands first, then a comma, then any comment. One line covers every set, or write one line per set:

```
red + yellow
red + yellow, felt easy
red
```

| Line | Result |
|---|---|
| `red blue`, `red, blue`, `r+b` | Red and Blue |
| `2 red`, `red x2` | Two Reds |
| `same` / `-` | Same as the line above / no bands |
| `red, felt easy` | Red. Comments go after a comma |
| `red 12 reps`, `🔴 red` | Red. Reps and emoji don't count as other words |
| `red felt easy` | Flagged as `! red felt easy`, and Stretch asks "Did you mean Red?", unless another line is clear |
| `back felt tight` | A comment |
| `red yelow` | Flagged as `! red yelow`, and not updated until it's fixed |
| `red, 10kg db` | Flagged, because the band isn't the whole weight |
| `yellow,` | Flagged, because it looks cut off |

Names, shorthand and weights can be changed under Bands. For bands sold as a range like 10–15 lb, pick Range: each band gets the weight from a formula you can change, `(max-min)/2 + min` (the midpoint) by default. Only exercises with Resistance Band as their equipment in Hevy are read. Notes are read by fixed rules, not AI.

## What else it does

- **Automatic updates:** on by default, for workouts finished after setup. Flagged notes can be fixed in Hevy or in Stretch.
- **Routines:** put band combos on a routine's sets. Hevy gets the weight and a note with the bands.
- **Moving up:** after you hit every target, suggests the closest heavier combo from the bands you own, or lighter for assisted exercises.
- **Exercises:** adds ready-made band exercises to Hevy.

## Run it

Needs Node 22.13 or newer. There is nothing to install.

- `npm run demo`: sample data, nothing is sent to Hevy
- `npm start`: real Hevy login
- `npm test`

For a real login, create an OAuth app at https://developers.hevy.com/apps (needs Hevy Pro), copy `.env.example` to `.env`, fill it in, and open http://localhost:3000.

- Redirect URI: `http://localhost:3000/oauth/callback`
- Scopes: `modify-workout`, `modify-routine`, `modify-exercise`, `read-profile`

## Put it online

`Dockerfile` and `fly.toml` are set up for Fly.io. The database is on a volume, so run exactly one machine.

1. `fly apps create <name>`, and put the name in `fly.toml`
2. In the Hevy app, add the redirect URI `https://<name>.fly.dev/oauth/callback` and the webhook `https://<name>.fly.dev/hevy-webhook`
3. `fly secrets set HEVY_CLIENT_ID=... HEVY_CLIENT_SECRET=... CONTACT_EMAIL=...`
4. `fly deploy --ha=false`

After that, pushing to `main` runs the tests and updates the site if they pass (`.github/workflows/deploy.yml`). It needs a Fly deploy token saved as the GitHub secret `FLY_API_TOKEN`.

## Good to know

- **Visibility:** every workout update must say whether it's private. Leaving it out turned a private workout into "Followers" on a real account, and the API doesn't say what it was. So Stretch uses the person's own choice, private by default.
- **Nothing else changes:** photos, videos, reps, effort ratings and other notes are sent back as they were. If a workout or routine changed in Hevy in the meantime, Stretch stops instead of overwriting it.
- **Changing a band's weight** applies to new workouts. Past ones keep their weights unless they're edited again.
- **Checking for workouts:** Hevy's webhook reports new ones. It doesn't report edits, so Stretch checks every 30 seconds for 2 hours after a note is flagged, and every 15 minutes otherwise. Without HTTPS there is no webhook, so it checks every 5 seconds.
- **Data:** workouts and notes aren't stored. Hevy tokens are encrypted with a key made from the client secret, so changing the secret means everyone logs in again. Data is deleted 3 days after someone disconnects in Hevy.
- **Exercises** are listed in `lib/starter-exercises.js`. Hevy's API can't edit or delete them once added.

## AI disclosure

Much of Stretch's code was written with Claude, an AI model by Anthropic, using Claude Code. The app itself uses no AI: notes are read by fixed rules, and nothing you write is sent to an AI service.

## License

[AGPL-3.0](LICENSE). If you run a changed version as a website, you have to offer its users the source code. Some exercise names come from [free-exercise-db](https://github.com/yuhonas/free-exercise-db), which is in the public domain. Hevy's name and logo belong to Hevy.
