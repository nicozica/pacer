# Automatic activity naming

The matcher checks the exact workout title after the location separator. A confirmed pair also allows the first 32 characters. The null-pair route requires the full title and still checks uniqueness, duration, date, competing pairs and Strava linkage.

When available, explicit activity city fields must agree with the prefix. Otherwise a Garmin Connect activity needs a start point from the same activity. Pacer checks the exact place name, optionally followed by “ City”, within 5 km of the start. This conservative radius can miss runs far from a town centre. Missing GPS, unsupported spellings and uncertain titles are safe skips. A hand-written title identical to the generated format at the same location is indistinguishable.

The offline [cities.json](https://www.npmjs.com/package/cities.json) dataset uses [GeoNames](https://www.geonames.org/) data under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). No coordinates leave Pacer for geocoding. Install from the updated lockfile before running the new build.

## December 2026 rollout

Before enabling automatic refresh, preserve the [December 27 route](https://run.nico.ar/sessions/2026-12-27-salto-long-run-10k/). The site derives the slug from the source display name unless the session has a fixed publication slug. The stored title is already correct.

After backing up the deployment database, verify the live URL and run this scoped check against the deployment database from the Pacer directory.

```sh
node dist/session/maintenance-cli.js session-title --dry-run \
  --session-id 221 --source-activity-id 228362302 --session-date 2026-12-27 \
  --lap-count 11 --expected-title 'Long Run - 10K' --next-title 'Long Run - 10K' \
  --publication-slug 2026-12-27-salto-long-run-10k
```

During the approved rollout, replace `--dry-run` with `--apply --confirm APPLY_MAINTENANCE` only if the slug is still unset and the identity checks pass. If December 29 has since been published, check its actual route and preserve it before renaming too. Avoid inferring an existing URL from the title.

Check only the selected activities 228362302 and 229306132. Verify the final titles “Long Run - 10K” and “Easy Run - 45 min”, unchanged event and Strava IDs, and unchanged published paths. No AI refresh is needed.
